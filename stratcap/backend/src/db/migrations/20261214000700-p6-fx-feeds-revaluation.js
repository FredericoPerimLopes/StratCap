'use strict';

/**
 * P6 automated FX rate feeds and period-end FX revaluation, applied on top of
 * 20261213000400-p5-institutional-expansion.js.
 *
 * Adds:
 * 1. "FXFeedRuns": one row per feed ingestion run (provider, status, counts, rate date, error).
 * 2. "FXRates".feed_run_id: links a feed-written rate to the run that wrote it.
 * 3. "FXRevaluationRuns": period-end remeasurement runs linked to their GL journal entries, with a
 *    partial unique index so a fund + period end can only have one posted (non-reversed) run.
 *
 * No chart-of-accounts DDL: the unrealized FX gain/loss accounts (4900/5900) are created on demand by
 * GeneralLedgerService.ensureDefaultAccounts, and the monetary/non-monetary classification uses
 * GLAccount.metadata.fxMonetary as an override on top of the account category.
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

const timestamps = (Sequelize) => ({
  created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
});

const userRef = (Sequelize) => ({
  type: Sequelize.INTEGER,
  allowNull: true,
  references: { model: 'Users', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'SET NULL',
});

const journalRef = (Sequelize) => ({
  type: Sequelize.INTEGER,
  allowNull: true,
  references: { model: 'JournalEntries', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'SET NULL',
});

const count = (Sequelize) => ({ type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 });

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const required of ['Users', 'Funds', 'JournalEntries', 'FXRates']) {
        if (!tables.has(required)) {
          throw new Error(`Table "${required}" missing; run baseline and P5 migrations first.`);
        }
      }

      if (!tables.has('FXFeedRuns')) {
        await queryInterface.createTable(
          'FXFeedRuns',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            provider: { type: Sequelize.STRING(30), allowNull: false },
            trigger: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'manual' },
            status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'running' },
            rate_date: { type: Sequelize.DATEONLY, allowNull: true },
            fetched_count: count(Sequelize),
            derived_count: count(Sequelize),
            inserted_count: count(Sequelize),
            updated_count: count(Sequelize),
            unchanged_count: count(Sequelize),
            protected_count: count(Sequelize),
            error: { type: Sequelize.TEXT, allowNull: true },
            details: { type: Sequelize.JSONB, allowNull: true },
            started_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            finished_at: { type: Sequelize.DATE, allowNull: true },
            triggered_by: userRef(Sequelize),
            ...timestamps(Sequelize),
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'FXFeedRuns', ['provider', 'started_at'],
        { name: 'fx_feed_runs_provider_started_idx' }, transaction);
      await ensureIndex(queryInterface, Sequelize, 'FXFeedRuns', ['status'],
        { name: 'fx_feed_runs_status_idx' }, transaction);

      const fxRateColumns = await queryInterface.describeTable('FXRates', { transaction });
      if (!fxRateColumns.feed_run_id) {
        await queryInterface.addColumn(
          'FXRates',
          'feed_run_id',
          {
            type: Sequelize.INTEGER,
            allowNull: true,
            references: { model: 'FXFeedRuns', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          { transaction },
        );
      }

      if (!tables.has('FXRevaluationRuns')) {
        await queryInterface.createTable(
          'FXRevaluationRuns',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            fund_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'Funds', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            period_end_date: { type: Sequelize.DATEONLY, allowNull: false },
            functional_currency: { type: Sequelize.STRING(3), allowNull: false },
            status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'posted' },
            journal_entry_id: journalRef(Sequelize),
            reversal_journal_entry_id: journalRef(Sequelize),
            auto_reverse: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
            reversal_date: { type: Sequelize.DATEONLY, allowNull: true },
            total_gain: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            total_loss: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            net_gain_loss: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            max_rate_age_days: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 5 },
            lines: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
            posted_by: userRef(Sequelize),
            posted_at: { type: Sequelize.DATE, allowNull: true },
            reversed_by: userRef(Sequelize),
            reversed_at: { type: Sequelize.DATE, allowNull: true },
            reversal_reason: { type: Sequelize.TEXT, allowNull: true },
            ...timestamps(Sequelize),
          },
          { transaction },
        );
      }
      await ensureIndex(queryInterface, Sequelize, 'FXRevaluationRuns', ['fund_id', 'period_end_date'],
        { name: 'fx_revaluation_runs_fund_period_posted_uidx', unique: true, where: { status: 'posted' } },
        transaction);
      await ensureIndex(queryInterface, Sequelize, 'FXRevaluationRuns', ['fund_id', 'period_end_date'],
        { name: 'fx_revaluation_runs_fund_period_idx' }, transaction);
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (tables.has('FXRevaluationRuns')) {
        await queryInterface.dropTable('FXRevaluationRuns', { transaction });
      }
      if (tables.has('FXRates')) {
        const fxRateColumns = await queryInterface.describeTable('FXRates', { transaction });
        if (fxRateColumns.feed_run_id) {
          await queryInterface.removeColumn('FXRates', 'feed_run_id', { transaction });
        }
      }
      if (tables.has('FXFeedRuns')) {
        await queryInterface.dropTable('FXFeedRuns', { transaction });
      }
    });
  },
};
