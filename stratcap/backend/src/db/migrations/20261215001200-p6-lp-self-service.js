'use strict';

/**
 * P6 LP self-service: digital subscription onboarding, built-in e-signature, notice preferences.
 *
 * Adds:
 * 1. "SubscriptionApplications": one subscription per investor and fund, its state, draft data,
 *    encrypted tax ID, review comments, KYC checklist, status history, prepared and executed
 *    agreement references and the commitment it produced (unique, so a retry cannot link two).
 * 2. "SubscriptionSignatures": LP and GP signature events (signer, server time, IP, user agent,
 *    SHA-256 of the presented document, consent version) with invalidation state.
 * 3. "InvestorNoticeContacts": notice contacts per investor with the notice categories each one
 *    receives; unique on (investor_entity_id, email).
 *
 * Idempotent: every DDL operation checks live Postgres metadata before altering anything.
 */

const tableNameOf = (entry) => {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') return entry.tableName || entry.table_name || entry.name;
  return undefined;
};

async function listTables(queryInterface, transaction) {
  const rows = await queryInterface.showAllTables({ transaction });
  return new Set(rows.map(tableNameOf).filter(Boolean));
}

async function listIndexNames(queryInterface, Sequelize, table, transaction) {
  const rows = await queryInterface.sequelize.query(
    'SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = :table',
    { replacements: { table }, type: Sequelize.QueryTypes.SELECT, transaction },
  );
  return new Set(rows.map((row) => row.indexname));
}

async function ensureIndex(queryInterface, Sequelize, table, fields, options, transaction) {
  const existing = await listIndexNames(queryInterface, Sequelize, table, transaction);
  if (!existing.has(options.name)) {
    await queryInterface.addIndex(table, fields, { ...options, transaction });
  }
}

const userRef = (Sequelize, allowNull = true) => ({
  type: Sequelize.INTEGER,
  allowNull,
  references: { model: 'Users', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: allowNull ? 'SET NULL' : 'NO ACTION',
});

const timestamps = (Sequelize) => ({
  created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
});

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const required of ['Funds', 'InvestorEntities', 'InvestorClasses', 'Commitments', 'Users']) {
        if (!tables.has(required)) {
          throw new Error(`Core schema table "${required}" missing; run baseline migrations first.`);
        }
      }

      // 1. Subscription applications
      if (!tables.has('SubscriptionApplications')) {
        await queryInterface.createTable(
          'SubscriptionApplications',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            fund_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'Funds', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'NO ACTION',
            },
            investor_entity_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'InvestorEntities', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'NO ACTION',
            },
            investor_class_id: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'InvestorClasses', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            status: { type: Sequelize.STRING(32), allowNull: false, defaultValue: 'invited' },
            invited_user_id: userRef(Sequelize),
            invited_email: { type: Sequelize.STRING(255), allowNull: true },
            invite_token_hash: { type: Sequelize.STRING(64), allowNull: true, unique: true },
            invite_expires_at: { type: Sequelize.DATE, allowNull: true },
            data: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
            tax_id_encrypted: { type: Sequelize.TEXT, allowNull: true },
            tax_id_last4: { type: Sequelize.STRING(4), allowNull: true },
            requested_amount: { type: Sequelize.DECIMAL(20, 2), allowNull: true },
            currency: { type: Sequelize.STRING(3), allowNull: true },
            data_hash: { type: Sequelize.STRING(64), allowNull: true },
            section_comments: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            kyc_checklist: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
            status_history: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            documents: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            prepared_document: { type: Sequelize.JSONB, allowNull: true },
            executed_document_id: { type: Sequelize.UUID, allowNull: true },
            executed_document_hash: { type: Sequelize.STRING(64), allowNull: true },
            executed_storage_driver: { type: Sequelize.STRING(16), allowNull: true },
            executed_storage_key: { type: Sequelize.STRING(512), allowNull: true },
            commitment_id: {
              type: Sequelize.INTEGER,
              allowNull: true,
              unique: true,
              references: { model: 'Commitments', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            submitted_at: { type: Sequelize.DATE, allowNull: true },
            approved_at: { type: Sequelize.DATE, allowNull: true },
            approved_by: userRef(Sequelize),
            countersigned_at: { type: Sequelize.DATE, allowNull: true },
            rejection_reason: { type: Sequelize.TEXT, allowNull: true },
            expires_at: { type: Sequelize.DATE, allowNull: true },
            created_by: userRef(Sequelize, false),
            updated_by: userRef(Sequelize),
            ...timestamps(Sequelize),
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'SubscriptionApplications', ['investor_entity_id'], { name: 'subscription_applications_investor_entity_id' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'SubscriptionApplications', ['fund_id'], { name: 'subscription_applications_fund_id' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'SubscriptionApplications', ['status'], { name: 'subscription_applications_status' }, transaction);

      // 2. Signature events
      if (!tables.has('SubscriptionSignatures')) {
        await queryInterface.createTable(
          'SubscriptionSignatures',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            application_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'SubscriptionApplications', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            role: { type: Sequelize.STRING(8), allowNull: false },
            provider: { type: Sequelize.STRING(32), allowNull: false, defaultValue: 'builtin' },
            signer_user_id: userRef(Sequelize, false),
            signer_name: { type: Sequelize.STRING(255), allowNull: false },
            signer_email: { type: Sequelize.STRING(255), allowNull: true },
            signer_title: { type: Sequelize.STRING(255), allowNull: true },
            signed_at: { type: Sequelize.DATE, allowNull: false },
            ip_address: { type: Sequelize.STRING(64), allowNull: true },
            user_agent: { type: Sequelize.TEXT, allowNull: true },
            document_sha256: { type: Sequelize.STRING(64), allowNull: false },
            data_hash: { type: Sequelize.STRING(64), allowNull: false },
            consent_version: { type: Sequelize.STRING(32), allowNull: false },
            consent_text_sha256: { type: Sequelize.STRING(64), allowNull: false },
            intent_confirmed: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            reauthenticated: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'valid' },
            invalidated_at: { type: Sequelize.DATE, allowNull: true },
            invalidated_reason: { type: Sequelize.TEXT, allowNull: true },
            ...timestamps(Sequelize),
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'SubscriptionSignatures', ['application_id'], { name: 'subscription_signatures_application_id' }, transaction);

      // 3. Notice contacts
      if (!tables.has('InvestorNoticeContacts')) {
        await queryInterface.createTable(
          'InvestorNoticeContacts',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            investor_entity_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'InvestorEntities', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            name: { type: Sequelize.STRING(255), allowNull: false },
            email: { type: Sequelize.STRING(255), allowNull: false },
            role: { type: Sequelize.STRING(32), allowNull: false, defaultValue: 'other' },
            categories: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            created_by: userRef(Sequelize),
            updated_by: userRef(Sequelize),
            ...timestamps(Sequelize),
          },
          { transaction },
        );
      }
      await ensureIndex(
        queryInterface,
        Sequelize,
        'InvestorNoticeContacts',
        ['investor_entity_id', 'email'],
        { name: 'investor_notice_contacts_investor_email_uidx', unique: true },
        transaction,
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const table of ['InvestorNoticeContacts', 'SubscriptionSignatures', 'SubscriptionApplications']) {
        if (tables.has(table)) {
          await queryInterface.dropTable(table, { transaction });
        }
      }
    });
  },
};
