'use strict';

/**
 * P6 session revocation, applied on top of 20261213000400-p5-institutional-expansion.js.
 *
 * Adds:
 * 1. "Users".tokens_invalid_before: tokens issued before this instant are rejected
 *    (logout-all, admin revoke, password change/reset, deactivation).
 * 2. "RevokedTokens": per-token (jti) deny-list used when Redis is not available. Rows past
 *    expires_at are purged by the application on every new revocation.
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

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has('Users')) {
        throw new Error('Core schema tables missing; run baseline migrations first.');
      }

      const userColumns = await queryInterface.describeTable('Users', { transaction });
      if (!userColumns.tokens_invalid_before) {
        await queryInterface.addColumn(
          'Users',
          'tokens_invalid_before',
          { type: Sequelize.DATE, allowNull: true },
          { transaction },
        );
      }

      if (!tables.has('RevokedTokens')) {
        await queryInterface.createTable(
          'RevokedTokens',
          {
            jti: { type: Sequelize.STRING(64), primaryKey: true, allowNull: false },
            user_id: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'Users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            token_type: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'access' },
            expires_at: { type: Sequelize.DATE, allowNull: false },
            created_at: { type: Sequelize.DATE, allowNull: false },
            updated_at: { type: Sequelize.DATE, allowNull: false },
          },
          { transaction },
        );
      }

      await ensureIndex(
        queryInterface,
        Sequelize,
        'RevokedTokens',
        ['expires_at'],
        { name: 'revoked_tokens_expires_at' },
        transaction,
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (tables.has('RevokedTokens')) {
        await queryInterface.dropTable('RevokedTokens', { transaction });
      }
      if (tables.has('Users')) {
        const userColumns = await queryInterface.describeTable('Users', { transaction });
        if (userColumns.tokens_invalid_before) {
          await queryInterface.removeColumn('Users', 'tokens_invalid_before', { transaction });
        }
      }
    });
  },
};
