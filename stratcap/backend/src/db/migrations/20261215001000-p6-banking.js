'use strict';

/**
 * P6 banking: investor bank accounts, verified wire-instruction changes, fund originator
 * profiles, payment batches and payment instructions (NACHA / pain.001 bank files).
 *
 * Adds tables "InvestorBankAccounts", "WireChangeRequests", "FundBankProfiles", "PaymentBatches",
 * "PaymentInstructions" with their indexes, including three partial unique indexes:
 *   - one active bank account per investor + currency;
 *   - one open wire change per investor + currency;
 *   - one live payment instruction per payable (source_key) across all batches.
 *
 * Idempotent: every DDL operation checks live Postgres metadata first; `down` reverses `up`.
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

async function ensurePartialUniqueIndex(queryInterface, Sequelize, table, name, columns, whereSql, transaction) {
  const existing = await listIndexNames(queryInterface, Sequelize, table, transaction);
  if (!existing.has(name)) {
    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX "${name}" ON "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) WHERE ${whereSql}`,
      { transaction },
    );
  }
}

const ENUM_TYPES = [
  'enum_PaymentInstructions_status',
  'enum_PaymentInstructions_source_type',
  'enum_PaymentBatches_source_type',
  'enum_PaymentBatches_format',
  'enum_PaymentBatches_status',
  'enum_WireChangeRequests_request_source',
  'enum_WireChangeRequests_status',
  'enum_InvestorBankAccounts_account_type',
  'enum_InvestorBankAccounts_payment_rail',
  'enum_InvestorBankAccounts_status',
];

const SOURCE_TYPES = ['capital_activity', 'waterfall_calculation', 'hedge_redemption', 'ad_hoc'];

module.exports = {
  async up(queryInterface, Sequelize) {
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };
    const userRef = (allowNull = true, onDelete = 'SET NULL') => ({
      type: Sequelize.INTEGER,
      allowNull,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });

    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const required of ['Users', 'Funds', 'InvestorEntities']) {
        if (!tables.has(required)) throw new Error(`Core table ${required} missing; run the baseline migrations first.`);
      }

      if (!tables.has('InvestorBankAccounts')) {
        await queryInterface.createTable('InvestorBankAccounts', {
          id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
          investor_entity_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'InvestorEntities', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          currency: { type: Sequelize.CHAR(3), allowNull: false },
          account_holder_name: { type: Sequelize.STRING(140), allowNull: false },
          bank_name: { type: Sequelize.STRING(140), allowNull: false },
          bank_country: { type: Sequelize.CHAR(2), allowNull: false },
          details_encrypted: { type: Sequelize.TEXT, allowNull: false },
          account_last4: { type: Sequelize.STRING(4), allowNull: true },
          routing_last4: { type: Sequelize.STRING(4), allowNull: true },
          iban_last4: { type: Sequelize.STRING(4), allowNull: true },
          swift_bic: { type: Sequelize.STRING(11), allowNull: true },
          account_type: { type: Sequelize.ENUM('checking', 'savings'), allowNull: true },
          intermediary_bank_name: { type: Sequelize.STRING(140), allowNull: true },
          intermediary_bic: { type: Sequelize.STRING(11), allowNull: true },
          payment_rail: { type: Sequelize.ENUM('ach', 'wire', 'sepa', 'swift'), allowNull: false },
          status: {
            type: Sequelize.ENUM('pending_verification', 'active', 'superseded', 'rejected'),
            allowNull: false,
            defaultValue: 'pending_verification',
          },
          effective_from: { type: Sequelize.DATE, allowNull: true },
          activated_at: { type: Sequelize.DATE, allowNull: true },
          superseded_at: { type: Sequelize.DATE, allowNull: true },
          superseded_by_id: { type: Sequelize.INTEGER, allowNull: true },
          verification: { type: Sequelize.JSONB, allowNull: true },
          created_by: userRef(),
          ...timestamps,
        }, { transaction });
      }
      await ensureIndex(queryInterface, Sequelize, 'InvestorBankAccounts', ['investor_entity_id', 'currency'], { name: 'investor_bank_accounts_investor_idx' }, transaction);
      await ensurePartialUniqueIndex(queryInterface, Sequelize, 'InvestorBankAccounts', 'investor_bank_accounts_one_active_uidx',
        ['investor_entity_id', 'currency'], `"status" = 'active'`, transaction);

      if (!tables.has('WireChangeRequests')) {
        await queryInterface.createTable('WireChangeRequests', {
          id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
          investor_entity_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'InvestorEntities', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          currency: { type: Sequelize.CHAR(3), allowNull: false },
          new_bank_account_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'InvestorBankAccounts', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          previous_bank_account_id: {
            type: Sequelize.INTEGER,
            allowNull: true,
            references: { model: 'InvestorBankAccounts', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          requested_by: userRef(false, 'NO ACTION'),
          request_source: { type: Sequelize.ENUM('lp', 'gp'), allowNull: false },
          reason: { type: Sequelize.STRING(1000), allowNull: false },
          status: {
            type: Sequelize.ENUM('pending_callback', 'pending_approval', 'approval_failed', 'activated', 'rejected', 'cancelled'),
            allowNull: false,
            defaultValue: 'pending_callback',
          },
          contacts_on_file: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
          callback_attempts: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
          callback_verified_by: userRef(),
          callback_verified_at: { type: Sequelize.DATE, allowNull: true },
          approval_request_id: { type: Sequelize.INTEGER, allowNull: true },
          approval_error: { type: Sequelize.TEXT, allowNull: true },
          decided_by: userRef(),
          decided_at: { type: Sequelize.DATE, allowNull: true },
          rejection_reason: { type: Sequelize.STRING(1000), allowNull: true },
          activated_at: { type: Sequelize.DATE, allowNull: true },
          ...timestamps,
        }, { transaction });
      }
      await ensureIndex(queryInterface, Sequelize, 'WireChangeRequests', ['investor_entity_id', 'currency'], { name: 'wire_change_requests_investor_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'WireChangeRequests', ['status'], { name: 'wire_change_requests_status_idx' }, transaction);
      await ensurePartialUniqueIndex(queryInterface, Sequelize, 'WireChangeRequests', 'wire_change_requests_one_open_uidx',
        ['investor_entity_id', 'currency'], `"status" IN ('pending_callback', 'pending_approval', 'approval_failed')`, transaction);

      if (!tables.has('FundBankProfiles')) {
        await queryInterface.createTable('FundBankProfiles', {
          id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
          fund_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            unique: true,
            references: { model: 'Funds', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          company_name: { type: Sequelize.STRING(16), allowNull: false },
          originator_name: { type: Sequelize.STRING(70), allowNull: false },
          odfi_bank_name: { type: Sequelize.STRING(23), allowNull: true },
          company_entry_description: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'DISTRIB' },
          nacha_offset_entry: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
          debtor_name: { type: Sequelize.STRING(70), allowNull: true },
          debtor_bic: { type: Sequelize.STRING(11), allowNull: true },
          debtor_country: { type: Sequelize.CHAR(2), allowNull: true },
          secrets_encrypted: { type: Sequelize.TEXT, allowNull: false },
          masks: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
          updated_by: userRef(),
          ...timestamps,
        }, { transaction });
      }

      if (!tables.has('PaymentBatches')) {
        await queryInterface.createTable('PaymentBatches', {
          id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
          fund_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'Funds', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'NO ACTION',
          },
          reference: { type: Sequelize.STRING(35), allowNull: false, unique: true },
          source_type: { type: Sequelize.ENUM(...SOURCE_TYPES), allowNull: false },
          source_id: { type: Sequelize.INTEGER, allowNull: true },
          format: { type: Sequelize.ENUM('nacha', 'pain001'), allowNull: false },
          currency: { type: Sequelize.CHAR(3), allowNull: false },
          status: {
            type: Sequelize.ENUM('draft', 'pending_approval', 'released', 'sent', 'partially_settled', 'settled', 'cancelled'),
            allowNull: false,
            defaultValue: 'draft',
          },
          total_amount: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
          instruction_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
          exceptions: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
          requested_execution_date: { type: Sequelize.DATEONLY, allowNull: false },
          description: { type: Sequelize.STRING(140), allowNull: true },
          approval_request_id: { type: Sequelize.INTEGER, allowNull: true },
          last_approval_error: { type: Sequelize.TEXT, allowNull: true },
          created_by: userRef(false, 'NO ACTION'),
          submitted_by: userRef(),
          submitted_at: { type: Sequelize.DATE, allowNull: true },
          released_at: { type: Sequelize.DATE, allowNull: true },
          released_by: userRef(),
          file_storage_driver: { type: Sequelize.STRING(10), allowNull: true },
          file_storage_key: { type: Sequelize.STRING(512), allowNull: true },
          file_name: { type: Sequelize.STRING(255), allowNull: true },
          file_sha256: { type: Sequelize.STRING(64), allowNull: true },
          file_size: { type: Sequelize.INTEGER, allowNull: true },
          file_content_type: { type: Sequelize.STRING(100), allowNull: true },
          sent_at: { type: Sequelize.DATE, allowNull: true },
          sent_by: userRef(),
          cancelled_at: { type: Sequelize.DATE, allowNull: true },
          cancelled_by: userRef(),
          cancel_reason: { type: Sequelize.STRING(500), allowNull: true },
          metadata: { type: Sequelize.JSONB, allowNull: true, defaultValue: {} },
          ...timestamps,
        }, { transaction });
      }
      await ensureIndex(queryInterface, Sequelize, 'PaymentBatches', ['fund_id', 'status'], { name: 'payment_batches_fund_status_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'PaymentBatches', ['source_type', 'source_id'], { name: 'payment_batches_source_idx' }, transaction);

      if (!tables.has('PaymentInstructions')) {
        await queryInterface.createTable('PaymentInstructions', {
          id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
          batch_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'PaymentBatches', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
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
          amount: { type: Sequelize.DECIMAL(20, 2), allowNull: false },
          currency: { type: Sequelize.CHAR(3), allowNull: false },
          end_to_end_id: { type: Sequelize.STRING(35), allowNull: false, unique: true },
          status: {
            type: Sequelize.ENUM('pending', 'included', 'sent', 'settled', 'returned', 'failed', 'cancelled'),
            allowNull: false,
            defaultValue: 'pending',
          },
          settled_at: { type: Sequelize.DATE, allowNull: true },
          bank_reference: { type: Sequelize.STRING(140), allowNull: true },
          bank_account_id: {
            type: Sequelize.INTEGER,
            allowNull: false,
            references: { model: 'InvestorBankAccounts', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'NO ACTION',
          },
          source_type: { type: Sequelize.ENUM(...SOURCE_TYPES), allowNull: false },
          source_id: { type: Sequelize.INTEGER, allowNull: true },
          source_key: { type: Sequelize.STRING(120), allowNull: false },
          claim_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
          source_refs: { type: Sequelize.JSONB, allowNull: true },
          creditor_name: { type: Sequelize.STRING(140), allowNull: false },
          payment_rail: { type: Sequelize.STRING(10), allowNull: false },
          account_masked: { type: Sequelize.STRING(40), allowNull: true },
          remittance_info: { type: Sequelize.STRING(140), allowNull: true },
          trace_number: { type: Sequelize.STRING(15), allowNull: true },
          snapshot_encrypted: { type: Sequelize.TEXT, allowNull: true },
          snapshot_taken_at: { type: Sequelize.DATE, allowNull: true },
          returned_at: { type: Sequelize.DATE, allowNull: true },
          return_reason: { type: Sequelize.STRING(500), allowNull: true },
          statement_line_id: { type: Sequelize.INTEGER, allowNull: true },
          metadata: { type: Sequelize.JSONB, allowNull: true, defaultValue: {} },
          ...timestamps,
        }, { transaction });
      }
      await ensureIndex(queryInterface, Sequelize, 'PaymentInstructions', ['batch_id'], { name: 'payment_instructions_batch_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'PaymentInstructions', ['investor_entity_id'], { name: 'payment_instructions_investor_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'PaymentInstructions', ['status'], { name: 'payment_instructions_status_idx' }, transaction);
      await ensurePartialUniqueIndex(queryInterface, Sequelize, 'PaymentInstructions', 'payment_instructions_live_source_uidx',
        ['source_key'], '"claim_active" = true', transaction);
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const table of ['PaymentInstructions', 'PaymentBatches', 'FundBankProfiles', 'WireChangeRequests', 'InvestorBankAccounts']) {
        if (tables.has(table)) await queryInterface.dropTable(table, { transaction });
      }
      for (const type of ENUM_TYPES) {
        await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "${type}"`, { transaction });
      }
    });
  },
};
