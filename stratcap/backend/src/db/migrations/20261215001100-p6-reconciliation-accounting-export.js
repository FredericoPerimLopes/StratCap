'use strict';

/**
 * P6 bank reconciliation and accounting-system export.
 *
 * Adds:
 * 1. "BankStatementMappings": fund bank accounts as reconciliation sees them (last 4 + keyed hash of
 *    the account identifier, saved CSV column mapping).
 * 2. "BankStatements" (one row per statement in an imported file; unique per account + file hash +
 *    statement id) and "BankStatementLines" (unique per account + line fingerprint, so re-imports
 *    and overlapping statements add nothing).
 * 3. "BankLineApplications": what each confirmed match wrote, so an unmatch can reverse it.
 * 4. "ExternalAccountMappings": StratCap GL account -> QuickBooks / Xero / NetSuite account per fund.
 * 5. "AccountingExportRuns" + "AccountingExportRunEntries" with a partial unique index that makes
 *    a journal entry exportable once per target unless re-exported explicitly.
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

const ref = (Sequelize, model, onDelete = 'CASCADE', allowNull = false) => ({
  type: Sequelize.INTEGER,
  allowNull,
  references: { model, key: 'id' },
  onUpdate: 'CASCADE',
  onDelete,
});

const timestamps = (Sequelize) => ({
  created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
});

const money = (Sequelize, allowNull = true) =>
  allowNull ? { type: Sequelize.DECIMAL(20, 2), allowNull: true } : { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' };

function tableDefs(Sequelize) {
  return [
    {
      name: 'BankStatementMappings',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        fund_id: ref(Sequelize, 'Funds'),
        name: { type: Sequelize.STRING(120), allowNull: false },
        currency: { type: Sequelize.STRING(3), allowNull: false },
        bank_name: { type: Sequelize.STRING(120), allowNull: true },
        account_last4: { type: Sequelize.STRING(4), allowNull: true },
        account_hash: { type: Sequelize.STRING(128), allowNull: true },
        csv_mapping: { type: Sequelize.JSONB, allowNull: true },
        is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        created_by: ref(Sequelize, 'Users', 'SET NULL', true),
        ...timestamps(Sequelize),
      },
      indexes: [{ name: 'bank_statement_mappings_fund_name_uidx', fields: ['fund_id', 'name'], unique: true }],
    },
    {
      name: 'BankStatements',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        fund_id: ref(Sequelize, 'Funds'),
        bank_account_mapping_id: ref(Sequelize, 'BankStatementMappings'),
        format: { type: Sequelize.STRING(16), allowNull: false },
        statement_identifier: { type: Sequelize.STRING(140), allowNull: false },
        file_hash: { type: Sequelize.STRING(64), allowNull: false },
        file_name: { type: Sequelize.STRING(255), allowNull: false },
        storage_driver: { type: Sequelize.STRING(16), allowNull: true },
        storage_key: { type: Sequelize.STRING(512), allowNull: true },
        currency: { type: Sequelize.STRING(3), allowNull: false },
        from_date: { type: Sequelize.DATEONLY, allowNull: true },
        to_date: { type: Sequelize.DATEONLY, allowNull: true },
        opening_balance: money(Sequelize),
        closing_balance: money(Sequelize),
        computed_closing_balance: money(Sequelize),
        balance_status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'not_provided' },
        balance_difference: money(Sequelize),
        line_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        duplicate_line_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        imported_by: ref(Sequelize, 'Users', 'SET NULL', true),
        ...timestamps(Sequelize),
      },
      indexes: [
        { name: 'bank_statements_account_file_stmt_uidx', fields: ['bank_account_mapping_id', 'file_hash', 'statement_identifier'], unique: true },
        { name: 'bank_statements_fund_idx', fields: ['fund_id'] },
      ],
    },
    {
      name: 'BankStatementLines',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        statement_id: ref(Sequelize, 'BankStatements'),
        bank_account_mapping_id: ref(Sequelize, 'BankStatementMappings'),
        fund_id: ref(Sequelize, 'Funds'),
        line_fingerprint: { type: Sequelize.STRING(64), allowNull: false },
        sequence: { type: Sequelize.INTEGER, allowNull: false },
        booking_date: { type: Sequelize.DATEONLY, allowNull: false },
        value_date: { type: Sequelize.DATEONLY, allowNull: true },
        amount: money(Sequelize, false),
        direction: { type: Sequelize.STRING(6), allowNull: false },
        currency: { type: Sequelize.STRING(3), allowNull: false },
        end_to_end_id: { type: Sequelize.STRING(35), allowNull: true },
        bank_reference: { type: Sequelize.STRING(140), allowNull: true },
        reference: { type: Sequelize.STRING(140), allowNull: true },
        remittance_info: { type: Sequelize.TEXT, allowNull: true },
        counterparty_name: { type: Sequelize.STRING(140), allowNull: true },
        counterparty_account_last4: { type: Sequelize.STRING(4), allowNull: true },
        is_reversal: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        match_status: { type: Sequelize.STRING(12), allowNull: false, defaultValue: 'unmatched' },
        matched_target_type: { type: Sequelize.STRING(32), allowNull: true },
        matched_target_id: { type: Sequelize.INTEGER, allowNull: true },
        matched_amount: money(Sequelize, false),
        match_confidence: { type: Sequelize.INTEGER, allowNull: true },
        match_reasons: { type: Sequelize.JSONB, allowNull: true },
        suggestions: { type: Sequelize.JSONB, allowNull: true },
        ignored_reason: { type: Sequelize.TEXT, allowNull: true },
        matched_by: ref(Sequelize, 'Users', 'SET NULL', true),
        matched_at: { type: Sequelize.DATE, allowNull: true },
        raw_data: { type: Sequelize.JSONB, allowNull: true },
        ...timestamps(Sequelize),
      },
      indexes: [
        { name: 'bank_statement_lines_account_fingerprint_uidx', fields: ['bank_account_mapping_id', 'line_fingerprint'], unique: true },
        { name: 'bank_statement_lines_statement_idx', fields: ['statement_id'] },
        { name: 'bank_statement_lines_fund_status_idx', fields: ['fund_id', 'match_status'] },
        { name: 'bank_statement_lines_end_to_end_idx', fields: ['end_to_end_id'] },
      ],
    },
    {
      name: 'BankLineApplications',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        statement_line_id: ref(Sequelize, 'BankStatementLines'),
        fund_id: ref(Sequelize, 'Funds'),
        target_type: { type: Sequelize.STRING(32), allowNull: false },
        target_id: { type: Sequelize.INTEGER, allowNull: false },
        action: { type: Sequelize.STRING(16), allowNull: false },
        amount: { type: Sequelize.DECIMAL(20, 2), allowNull: false },
        status: { type: Sequelize.STRING(12), allowNull: false, defaultValue: 'active' },
        previous_paid_amount: money(Sequelize),
        cumulative_paid_after: money(Sequelize),
        previous_paid_date: { type: Sequelize.DATE, allowNull: true },
        previous_status: { type: Sequelize.STRING(32), allowNull: true },
        cash_transaction_id: { type: Sequelize.INTEGER, allowNull: true },
        journal_entry_id: { type: Sequelize.INTEGER, allowNull: true },
        reversal_cash_transaction_id: { type: Sequelize.INTEGER, allowNull: true },
        reversal_journal_entry_id: { type: Sequelize.INTEGER, allowNull: true },
        applied_by: ref(Sequelize, 'Users', 'SET NULL', true),
        applied_at: { type: Sequelize.DATE, allowNull: false },
        reversed_by: ref(Sequelize, 'Users', 'SET NULL', true),
        reversed_at: { type: Sequelize.DATE, allowNull: true },
        reversal_reason: { type: Sequelize.TEXT, allowNull: true },
        ...timestamps(Sequelize),
      },
      indexes: [
        { name: 'bank_line_applications_line_idx', fields: ['statement_line_id'] },
        { name: 'bank_line_applications_target_idx', fields: ['target_type', 'target_id', 'status'] },
      ],
    },
    {
      name: 'ExternalAccountMappings',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        fund_id: ref(Sequelize, 'Funds'),
        target: { type: Sequelize.STRING(32), allowNull: false },
        gl_account_id: ref(Sequelize, 'GLAccounts'),
        external_account_code: { type: Sequelize.STRING(100), allowNull: true },
        external_account_name: { type: Sequelize.STRING(255), allowNull: true },
        tax_code: { type: Sequelize.STRING(100), allowNull: true },
        updated_by: ref(Sequelize, 'Users', 'SET NULL', true),
        ...timestamps(Sequelize),
      },
      indexes: [{ name: 'external_account_mappings_fund_target_gl_uidx', fields: ['fund_id', 'target', 'gl_account_id'], unique: true }],
    },
    {
      name: 'AccountingExportRuns',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        fund_id: ref(Sequelize, 'Funds'),
        target: { type: Sequelize.STRING(32), allowNull: false },
        period_start: { type: Sequelize.DATEONLY, allowNull: false },
        period_end: { type: Sequelize.DATEONLY, allowNull: false },
        entry_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        line_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        total_debit: money(Sequelize, false),
        total_credit: money(Sequelize, false),
        file_name: { type: Sequelize.STRING(255), allowNull: false },
        file_hash: { type: Sequelize.STRING(64), allowNull: false },
        storage_driver: { type: Sequelize.STRING(16), allowNull: false },
        storage_key: { type: Sequelize.STRING(512), allowNull: false },
        is_reexport: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        reexport_reason: { type: Sequelize.TEXT, allowNull: true },
        options: { type: Sequelize.JSONB, allowNull: true },
        warnings: { type: Sequelize.JSONB, allowNull: true },
        created_by: ref(Sequelize, 'Users', 'SET NULL', true),
        ...timestamps(Sequelize),
      },
      indexes: [{ name: 'accounting_export_runs_fund_target_idx', fields: ['fund_id', 'target'] }],
    },
    {
      name: 'AccountingExportRunEntries',
      columns: {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        run_id: ref(Sequelize, 'AccountingExportRuns'),
        fund_id: ref(Sequelize, 'Funds'),
        target: { type: Sequelize.STRING(32), allowNull: false },
        journal_entry_id: ref(Sequelize, 'JournalEntries'),
        is_reexport: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        ...timestamps(Sequelize),
      },
      indexes: [
        { name: 'accounting_export_run_entries_target_je_uidx', fields: ['target', 'journal_entry_id'], unique: true, where: { is_reexport: false } },
        { name: 'accounting_export_run_entries_run_idx', fields: ['run_id'] },
      ],
    },
  ];
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const required of ['Funds', 'Users', 'GLAccounts', 'JournalEntries']) {
        if (!tables.has(required)) throw new Error(`Table ${required} missing; run the earlier migrations first.`);
      }
      for (const def of tableDefs(Sequelize)) {
        if (!tables.has(def.name)) {
          await queryInterface.createTable(def.name, def.columns, { transaction });
        }
        for (const index of def.indexes) {
          const { fields, ...options } = index;
          await ensureIndex(queryInterface, Sequelize, def.name, fields, options, transaction);
        }
      }
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      for (const def of tableDefs(Sequelize).reverse()) {
        if (tables.has(def.name)) {
          await queryInterface.dropTable(def.name, { transaction });
        }
      }
    });
  },
};
