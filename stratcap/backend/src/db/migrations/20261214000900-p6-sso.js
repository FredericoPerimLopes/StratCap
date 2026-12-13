'use strict';

/**
 * P6 enterprise single sign-on (OIDC + SAML 2.0).
 *
 * Adds:
 * 1. SSO identity columns on "Users": sso_provider, sso_subject, sso_linked_at, with a unique
 *    index on (sso_provider, sso_subject) so one IdP identity maps to exactly one user.
 * 2. "SsoOneTimeTokens": shared single-use store for SPA exchange codes, outstanding SAML request
 *    IDs and seen SAML assertion IDs (replay protection across API replicas).
 *
 * Idempotent: every DDL operation checks live Postgres metadata before altering anything.
 */

const UNIQUE_INDEX = 'users_sso_provider_subject_uidx';
const EXPIRES_INDEX = 'sso_one_time_tokens_expires_at';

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

async function addColumnsIfMissing(queryInterface, table, columnMap, transaction) {
  const existing = await queryInterface.describeTable(table, { transaction });
  for (const [col, def] of Object.entries(columnMap)) {
    if (!existing[col]) {
      await queryInterface.addColumn(table, col, def, { transaction });
    }
  }
}

async function removeColumnsIfPresent(queryInterface, table, columnNames, transaction) {
  const existing = await queryInterface.describeTable(table, { transaction });
  for (const col of columnNames) {
    if (existing[col]) {
      await queryInterface.removeColumn(table, col, { transaction });
    }
  }
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has('Users')) {
        throw new Error('Core schema tables missing; run baseline migrations first.');
      }

      // 1. SSO identity on Users
      await addColumnsIfMissing(
        queryInterface,
        'Users',
        {
          sso_provider: { type: Sequelize.STRING(512), allowNull: true },
          sso_subject: { type: Sequelize.STRING(255), allowNull: true },
          sso_linked_at: { type: Sequelize.DATE, allowNull: true },
        },
        transaction,
      );
      await ensureIndex(
        queryInterface,
        Sequelize,
        'Users',
        ['sso_provider', 'sso_subject'],
        { name: UNIQUE_INDEX, unique: true },
        transaction,
      );

      // 2. Single-use token store
      if (!tables.has('SsoOneTimeTokens')) {
        await queryInterface.createTable(
          'SsoOneTimeTokens',
          {
            key_hash: { type: Sequelize.STRING(64), primaryKey: true, allowNull: false },
            kind: { type: Sequelize.STRING(32), allowNull: false },
            value: { type: Sequelize.TEXT, allowNull: true },
            user_id: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'Users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            expires_at: { type: Sequelize.DATE, allowNull: false },
            created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'SsoOneTimeTokens', ['expires_at'], { name: EXPIRES_INDEX }, transaction);
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (tables.has('SsoOneTimeTokens')) {
        await queryInterface.dropTable('SsoOneTimeTokens', { transaction });
      }
      if (tables.has('Users')) {
        const indexes = await listIndexNames(queryInterface, Sequelize, 'Users', transaction);
        if (indexes.has(UNIQUE_INDEX)) {
          await queryInterface.removeIndex('Users', UNIQUE_INDEX, { transaction });
        }
        await removeColumnsIfPresent(queryInterface, 'Users', ['sso_provider', 'sso_subject', 'sso_linked_at'], transaction);
      }
    });
  },
};
