'use strict';

/**
 * P6 governance: maker-checker approvals and a tamper-evident audit trail.
 *
 * Adds:
 * 1. "ApprovalPolicies" (one row per action type) seeded with the four existing gated actions
 *    DISABLED (current flows unchanged) and the two upcoming money-movement actions
 *    (wire_instruction_change, payment_batch_release) ENABLED and mandatory.
 * 2. "ApprovalRequests" with a partial unique index allowing one pending request per
 *    action + entity.
 * 3. Hash-chain columns on "AuditLogs" (fund_id, chain_seq, prev_hash, hash) + indexes.
 *    Pre-existing rows are NOT backfilled: they keep NULL chain columns and are reported by
 *    /api/audit/verify as legacy rows; the chain starts at the first row written after this
 *    migration (chain_seq 1, prev_hash = 64 zeros). Hashing old rows now would certify content
 *    that was never protected.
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

const AUDIT_INDEXES = ['audit_logs_fund_id', 'audit_logs_chain_seq_uidx'];

const POLICY_SEED = [
  ['capital_call_approval', 'Capital call approval / issuance', false, false, 72],
  ['distribution_approval', 'Distribution approval', false, false, 72],
  ['waterfall_approval', 'Waterfall calculation approval and marking distributions paid', false, false, 72],
  ['journal_entry_post', 'Manual journal entry posting and reversal', false, false, 72],
  ['wire_instruction_change', 'Change of bank / wire instructions', true, true, 48],
  ['payment_batch_release', 'Release of a payment batch', true, true, 24],
];

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has('Users') || !tables.has('Funds') || !tables.has('AuditLogs')) {
        throw new Error('Core schema tables missing; run baseline migrations first.');
      }

      // 1. ApprovalPolicies
      if (!tables.has('ApprovalPolicies')) {
        await queryInterface.createTable(
          'ApprovalPolicies',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            action_type: { type: Sequelize.STRING(64), allowNull: false },
            description: { type: Sequelize.STRING(255), allowNull: true },
            enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            mandatory: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            threshold_amount: { type: Sequelize.DECIMAL(20, 2), allowNull: true },
            approver_roles: { type: Sequelize.JSONB, allowNull: false, defaultValue: ['admin', 'manager'] },
            required_approvals: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
            expiry_hours: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 72 },
            updated_by: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'Users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'ApprovalPolicies', ['action_type'], {
        name: 'approval_policies_action_type_uidx',
        unique: true,
      }, transaction);

      for (const [actionType, description, enabled, mandatory, expiryHours] of POLICY_SEED) {
        await queryInterface.sequelize.query(
          `INSERT INTO "ApprovalPolicies"
             (action_type, description, enabled, mandatory, threshold_amount, approver_roles, required_approvals, expiry_hours, created_at, updated_at)
           VALUES (:actionType, :description, :enabled, :mandatory, NULL, '["admin","manager"]'::jsonb, 1, :expiryHours, NOW(), NOW())
           ON CONFLICT (action_type) DO NOTHING`,
          { replacements: { actionType, description, enabled, mandatory, expiryHours }, transaction },
        );
      }

      // 2. ApprovalRequests
      if (!tables.has('ApprovalRequests')) {
        await queryInterface.createTable(
          'ApprovalRequests',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            action_type: { type: Sequelize.STRING(64), allowNull: false },
            policy_key: { type: Sequelize.STRING(64), allowNull: false },
            entity_type: { type: Sequelize.STRING(64), allowNull: false },
            entity_id: { type: Sequelize.STRING(64), allowNull: false },
            fund_id: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'Funds', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            amount: { type: Sequelize.DECIMAL(20, 2), allowNull: true },
            summary: { type: Sequelize.STRING(500), allowNull: false },
            payload: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
            payload_hash: { type: Sequelize.STRING(64), allowNull: false },
            maker_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'Users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'NO ACTION',
            },
            status: {
              type: Sequelize.ENUM('pending', 'approved', 'rejected', 'cancelled', 'expired', 'executed', 'failed'),
              allowNull: false,
              defaultValue: 'pending',
            },
            required_approvals: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
            approver_roles: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            decisions: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            execution_result: { type: Sequelize.JSONB, allowNull: true },
            execution_error: { type: Sequelize.TEXT, allowNull: true },
            expires_at: { type: Sequelize.DATE, allowNull: false },
            decided_at: { type: Sequelize.DATE, allowNull: true },
            executed_at: { type: Sequelize.DATE, allowNull: true },
            created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'ApprovalRequests', ['status'], { name: 'approval_requests_status_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'ApprovalRequests', ['maker_id'], { name: 'approval_requests_maker_id_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'ApprovalRequests', ['fund_id'], { name: 'approval_requests_fund_id_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'ApprovalRequests', ['entity_type', 'entity_id'], { name: 'approval_requests_entity_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'ApprovalRequests', ['action_type', 'entity_type', 'entity_id'], {
        name: 'approval_requests_open_uidx',
        unique: true,
        where: { status: 'pending' },
      }, transaction);

      // 3. Audit hash chain
      await addColumnsIfMissing(queryInterface, 'AuditLogs', {
        fund_id: { type: Sequelize.INTEGER, allowNull: true },
        chain_seq: { type: Sequelize.BIGINT, allowNull: true },
        prev_hash: { type: Sequelize.STRING(64), allowNull: true },
        hash: { type: Sequelize.STRING(64), allowNull: true },
      }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'AuditLogs', ['fund_id'], { name: 'audit_logs_fund_id' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'AuditLogs', ['chain_seq'], { name: 'audit_logs_chain_seq_uidx', unique: true }, transaction);
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (tables.has('AuditLogs')) {
        const existing = await listIndexNames(queryInterface, Sequelize, 'AuditLogs', transaction);
        for (const name of AUDIT_INDEXES) {
          if (existing.has(name)) await queryInterface.removeIndex('AuditLogs', name, { transaction });
        }
        await removeColumnsIfPresent(queryInterface, 'AuditLogs', ['hash', 'prev_hash', 'chain_seq', 'fund_id'], transaction);
      }
      if (tables.has('ApprovalRequests')) {
        await queryInterface.dropTable('ApprovalRequests', { transaction });
      }
      await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_ApprovalRequests_status"', { transaction });
      if (tables.has('ApprovalPolicies')) {
        await queryInterface.dropTable('ApprovalPolicies', { transaction });
      }
    });
  },
};
