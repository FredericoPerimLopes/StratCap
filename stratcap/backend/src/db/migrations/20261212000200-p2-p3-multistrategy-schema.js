'use strict';

/**
 * P2/P3 multi-strategy schema, applied on top of 20261212000100-baseline-core-schema.js.
 *
 * 1. Adds the multi-strategy columns: "Funds".asset_class, liquidity_structure, parent_fund_id
 *    (self-reference) and tax_structure, and "GLAccounts".fund_id, with their indexes.
 * 2. Brings databases created from older model definitions in line with the current models:
 *    widens DECIMAL columns, converts empty UUID foreign-key columns to INTEGER (with their foreign
 *    keys), widens "InvestorEntities".tax_id to TEXT for encrypted values, and adds the 'approved'
 *    value to "enum_CreditPaydowns_status". Each change runs only when the column still has the old
 *    shape. A UUID column that already holds values is left as it is, with a warning.
 * 3. Creates the seven P2/P3 tables in foreign-key order.
 *
 * Generated from the Sequelize models in src/models. Idempotent: every step checks the live schema
 * first, so it is safe on a database that `sequelize.sync()` already built.
 *
 * down drops the seven tables, removes the added "Funds" and "GLAccounts" columns and drops the ENUM
 * types they owned. It does not narrow widened columns or remove the added ENUM value: those changes
 * lose no data and the current models depend on them.
 */

// ---------------------------------------------------------------------------------------------
// Idempotency helpers (Postgres). Every DDL statement runs only when its target is missing.
// ---------------------------------------------------------------------------------------------

const PG_IDENTIFIER_MAX = 63;

const tableNameOf = (entry) => {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') return entry.tableName || entry.table_name || entry.name;
  return undefined;
};

async function listTables(queryInterface, transaction) {
  const rows = await queryInterface.showAllTables({ transaction });
  return new Set(rows.map(tableNameOf).filter(Boolean));
}

async function selectRows(queryInterface, Sequelize, sql, replacements, transaction) {
  return queryInterface.sequelize.query(sql, {
    replacements,
    type: Sequelize.QueryTypes.SELECT,
    transaction,
  });
}

async function listIndexNames(queryInterface, Sequelize, table, transaction) {
  const rows = await selectRows(
    queryInterface,
    Sequelize,
    'SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = :table',
    { table },
    transaction,
  );
  return new Set(rows.map((row) => row.indexname));
}

async function columnInfo(queryInterface, Sequelize, table, column, transaction) {
  const [row] = await selectRows(
    queryInterface,
    Sequelize,
    `SELECT data_type, numeric_precision, numeric_scale
       FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = :table AND column_name = :column`,
    { table, column },
    transaction,
  );
  return row;
}

async function hasRows(queryInterface, Sequelize, table, transaction) {
  const rows = await selectRows(
    queryInterface,
    Sequelize,
    `SELECT 1 AS present FROM ${queryInterface.quoteIdentifier(table)} LIMIT 1`,
    {},
    transaction,
  );
  return rows.length > 0;
}

// NOW and UUIDV4 defaults are applied by Sequelize in JS, not by the database.
const hasDatabaseDefault = (Sequelize, definition) => {
  const value = definition.defaultValue;
  if (value === undefined) return false;
  return !(
    value === Sequelize.NOW ||
    value instanceof Sequelize.NOW ||
    value === Sequelize.UUIDV4 ||
    value instanceof Sequelize.UUIDV4
  );
};

async function addMissingColumns(queryInterface, Sequelize, table, columns, transaction) {
  const existing = await queryInterface.describeTable(table, { transaction });
  let populated;
  for (const [column, definition] of Object.entries(columns)) {
    if (existing[column]) continue;
    if (definition.primaryKey) {
      console.warn(`[migration] ${table}.${column} is a missing primary key column; not added.`);
      continue;
    }
    const needsValue =
      definition.allowNull === false && !definition.autoIncrement && !hasDatabaseDefault(Sequelize, definition);
    if (needsValue) {
      if (populated === undefined) populated = await hasRows(queryInterface, Sequelize, table, transaction);
      if (populated) {
        console.warn(
          `[migration] ${table}.${column} is NOT NULL without a database default and ${table} has rows; not added.`,
        );
        continue;
      }
    }
    await queryInterface.addColumn(table, column, definition, { transaction });
  }
}

async function ensureIndexes(queryInterface, Sequelize, table, indexes, transaction) {
  if (!indexes.length) return;
  const names = await listIndexNames(queryInterface, Sequelize, table, transaction);
  const columns = await queryInterface.describeTable(table, { transaction });
  for (const index of indexes) {
    if (names.has(index.name.slice(0, PG_IDENTIFIER_MAX))) continue;
    // Expression indexes carry { literal: '<sql expression>' } fields.
    const missing = index.fields.filter((field) => typeof field === 'string' && !columns[field]);
    if (missing.length) {
      console.warn(`[migration] index ${index.name} skipped: ${table} lacks ${missing.join(', ')}.`);
      continue;
    }
    const fields = index.fields.map((field) =>
      typeof field === 'string' ? field : Sequelize.literal(field.literal),
    );
    await queryInterface.addIndex(table, { ...index, fields, transaction });
  }
}

async function ensureTable(queryInterface, Sequelize, spec, tables, transaction) {
  const columns = spec.columns(Sequelize);
  if (tables.has(spec.name)) {
    await addMissingColumns(queryInterface, Sequelize, spec.name, columns, transaction);
  } else {
    await queryInterface.createTable(spec.name, columns, { transaction });
    tables.add(spec.name);
  }
  await ensureIndexes(queryInterface, Sequelize, spec.name, spec.indexes, transaction);
}

async function dropTables(queryInterface, specs, transaction) {
  for (const spec of [...specs].reverse()) {
    await queryInterface.dropTable(spec.name, { cascade: true, transaction });
  }
}

async function dropEnumTypes(queryInterface, enumNames, transaction) {
  for (const name of enumNames) {
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS ${queryInterface.quoteIdentifier(name)};`, {
      transaction,
    });
  }
}


// Foreign-key dependency order.
const TABLES = [
  {
    name: 'InvestmentValuations',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      investment_id: { type: S.INTEGER, allowNull: false, references: { model: 'Investments', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      valuation_date: { type: S.DATEONLY, allowNull: false },
      fair_value: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: 0 },
      cost_basis: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: 0 },
      realized_proceeds: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: 0 },
      unrealized_gain_loss: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: 0 },
      valuation_method: { type: S.ENUM('market_comp', 'dcf', 'recent_transaction', 'cost', 'appraisal', 'nav'), allowNull: false, defaultValue: 'market_comp' },
      notes: { type: S.TEXT, allowNull: true },
      approved_by: { type: S.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
      metadata: { type: S.JSONB, allowNull: true, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'investment_valuations_investment_id', fields: ['investment_id'] },
      { name: 'investment_valuations_fund_id', fields: ['fund_id'] },
      { name: 'investment_valuations_valuation_date', fields: ['valuation_date'] },
    ],
    enums: ['enum_InvestmentValuations_valuation_method'],
  },
  {
    name: 'RealEstateProperties',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      investment_id: { type: S.INTEGER, allowNull: true, references: { model: 'Investments', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      name: { type: S.STRING, allowNull: false },
      code: { type: S.STRING, allowNull: false },
      spv_entity_name: { type: S.STRING, allowNull: true },
      property_type: { type: S.ENUM('multifamily', 'office', 'industrial', 'retail', 'hospitality', 'mixed_use', 'land', 'other'), allowNull: false },
      address: { type: S.STRING, allowNull: true },
      city: { type: S.STRING, allowNull: true },
      state: { type: S.STRING, allowNull: true },
      country: { type: S.STRING, allowNull: false, defaultValue: 'US' },
      acquisition_date: { type: S.DATE, allowNull: true },
      status: { type: S.ENUM('pipeline', 'stabilized', 'value_add', 'development', 'under_contract', 'exited'), allowNull: false, defaultValue: 'stabilized' },
      square_footage: { type: S.DECIMAL(14, 2), allowNull: true },
      unit_count: { type: S.INTEGER, allowNull: true },
      occupancy_rate: { type: S.DECIMAL(6, 4), allowNull: true },
      ownership_percentage: { type: S.DECIMAL(7, 4), allowNull: false, defaultValue: '1.0000' },
      purchase_price: { type: S.DECIMAL(20, 2), allowNull: false },
      capex_budget: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      capex_spent: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      current_valuation: { type: S.DECIMAL(20, 2), allowNull: false },
      gross_potential_rent: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      operating_expenses: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      annual_noi: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      cap_rate: { type: S.DECIMAL(8, 6), allowNull: true },
      ltv: { type: S.DECIMAL(8, 6), allowNull: true },
      dscr: { type: S.DECIMAL(10, 4), allowNull: true },
      debt_yield: { type: S.DECIMAL(8, 6), allowNull: true },
      jv_structure: { type: S.JSONB, allowNull: false, defaultValue: {} },
      promote_terms: { type: S.JSONB, allowNull: false, defaultValue: {} },
      metadata: { type: S.JSONB, allowNull: false, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'real_estate_properties_fund_id_code', fields: ['fund_id', 'code'], unique: true },
      { name: 'real_estate_properties_fund_id', fields: ['fund_id'] },
      { name: 'real_estate_properties_investment_id', fields: ['investment_id'] },
      { name: 'real_estate_properties_status', fields: ['status'] },
    ],
    enums: ['enum_RealEstateProperties_property_type', 'enum_RealEstateProperties_status'],
  },
  {
    name: 'PropertyDebts',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      property_id: { type: S.INTEGER, allowNull: false, references: { model: 'RealEstateProperties', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      lender: { type: S.STRING, allowNull: false },
      loan_number: { type: S.STRING, allowNull: true },
      loan_type: { type: S.ENUM('senior_mortgage', 'construction', 'mezzanine', 'bridge', 'preferred_equity'), allowNull: false },
      rate_type: { type: S.ENUM('fixed', 'floating'), allowNull: false, defaultValue: 'fixed' },
      interest_rate: { type: S.DECIMAL(8, 6), allowNull: false },
      spread: { type: S.DECIMAL(8, 6), allowNull: true },
      origination_date: { type: S.DATE, allowNull: false },
      maturity_date: { type: S.DATE, allowNull: false },
      original_principal: { type: S.DECIMAL(20, 2), allowNull: false },
      current_balance: { type: S.DECIMAL(20, 2), allowNull: false },
      committed_amount: { type: S.DECIMAL(20, 2), allowNull: false },
      amortization_months: { type: S.INTEGER, allowNull: true },
      io_period_months: { type: S.INTEGER, allowNull: false, defaultValue: 0 },
      annual_debt_service: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      min_dscr_covenant: { type: S.DECIMAL(8, 4), allowNull: true },
      max_ltv_covenant: { type: S.DECIMAL(8, 6), allowNull: true },
      status: { type: S.ENUM('active', 'drawn', 'paid_off', 'defaulted'), allowNull: false, defaultValue: 'active' },
      draw_schedule: { type: S.JSONB, allowNull: false, defaultValue: [] },
      metadata: { type: S.JSONB, allowNull: false, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'property_debts_property_id', fields: ['property_id'] },
      { name: 'property_debts_fund_id', fields: ['fund_id'] },
      { name: 'property_debts_status', fields: ['status'] },
    ],
    enums: ['enum_PropertyDebts_loan_type', 'enum_PropertyDebts_rate_type', 'enum_PropertyDebts_status'],
  },
  {
    name: 'HedgeShareClasses',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      name: { type: S.STRING, allowNull: false },
      code: { type: S.STRING, allowNull: false },
      currency: { type: S.STRING(3), allowNull: false, defaultValue: 'USD' },
      management_fee_rate: { type: S.DECIMAL(6, 4), allowNull: false, defaultValue: '0.0200' },
      performance_fee_rate: { type: S.DECIMAL(6, 4), allowNull: false, defaultValue: '0.2000' },
      hurdle_rate: { type: S.DECIMAL(6, 4), allowNull: false, defaultValue: '0.0000' },
      high_water_mark_enabled: { type: S.BOOLEAN, allowNull: false, defaultValue: true },
      lock_up_months: { type: S.INTEGER, allowNull: false, defaultValue: 0 },
      notice_period_days: { type: S.INTEGER, allowNull: false, defaultValue: 30 },
      investor_gate_pct: { type: S.DECIMAL(6, 4), allowNull: true },
      fund_gate_pct: { type: S.DECIMAL(6, 4), allowNull: true },
      side_pocket_eligible: { type: S.BOOLEAN, allowNull: false, defaultValue: true },
      crystallization_frequency: { type: S.ENUM('monthly', 'quarterly', 'annually', 'on_redemption'), allowNull: false, defaultValue: 'annually' },
      initial_nav_per_share: { type: S.DECIMAL(18, 6), allowNull: false, defaultValue: '100.000000' },
      current_nav_per_share: { type: S.DECIMAL(18, 6), allowNull: false, defaultValue: '100.000000' },
      total_shares: { type: S.DECIMAL(20, 6), allowNull: false, defaultValue: '0.000000' },
      total_nav: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      status: { type: S.ENUM('active', 'closed', 'soft_closed'), allowNull: false, defaultValue: 'active' },
      metadata: { type: S.JSONB, allowNull: true, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'hedge_share_classes_fund_id', fields: ['fund_id'] },
    ],
    enums: ['enum_HedgeShareClasses_crystallization_frequency', 'enum_HedgeShareClasses_status'],
  },
  {
    name: 'NavValuations',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      share_class_id: { type: S.INTEGER, allowNull: false, references: { model: 'HedgeShareClasses', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      valuation_date: { type: S.DATE, allowNull: false },
      frequency: { type: S.ENUM('daily', 'weekly', 'monthly', 'quarterly'), allowNull: false, defaultValue: 'monthly' },
      gross_asset_value: { type: S.DECIMAL(20, 2), allowNull: false },
      liabilities: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      management_fee_accrued: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      performance_fee_accrued: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      net_asset_value: { type: S.DECIMAL(20, 2), allowNull: false },
      total_shares: { type: S.DECIMAL(20, 6), allowNull: false },
      nav_per_share: { type: S.DECIMAL(18, 6), allowNull: false },
      gross_return_pct: { type: S.DECIMAL(10, 6), allowNull: false, defaultValue: '0.000000' },
      net_return_pct: { type: S.DECIMAL(10, 6), allowNull: false, defaultValue: '0.000000' },
      long_exposure: { type: S.DECIMAL(20, 2), allowNull: true },
      short_exposure: { type: S.DECIMAL(20, 2), allowNull: true },
      margin_requirement: { type: S.DECIMAL(20, 2), allowNull: true },
      status: { type: S.ENUM('draft', 'struck', 'finalized'), allowNull: false, defaultValue: 'struck' },
      notes: { type: S.TEXT, allowNull: true },
      metadata: { type: S.JSONB, allowNull: true, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'nav_valuations_fund_id', fields: ['fund_id'] },
      { name: 'nav_valuations_share_class_id_valuation_date', fields: ['share_class_id', 'valuation_date'] },
    ],
    enums: ['enum_NavValuations_frequency', 'enum_NavValuations_status'],
  },
  {
    name: 'SubscriptionRedemptions',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      share_class_id: { type: S.INTEGER, allowNull: false, references: { model: 'HedgeShareClasses', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      investor_entity_id: { type: S.INTEGER, allowNull: false, references: { model: 'InvestorEntities', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      order_type: { type: S.ENUM('subscription', 'redemption', 'side_pocket_transfer'), allowNull: false },
      series_code: { type: S.STRING, allowNull: true },
      request_date: { type: S.DATE, allowNull: false },
      settlement_date: { type: S.DATE, allowNull: false },
      requested_amount: { type: S.DECIMAL(20, 2), allowNull: false },
      approved_amount: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      gated_amount: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      nav_per_share: { type: S.DECIMAL(18, 6), allowNull: true },
      shares: { type: S.DECIMAL(20, 6), allowNull: false, defaultValue: '0.000000' },
      status: { type: S.ENUM('pending', 'approved', 'gated', 'settled', 'rejected', 'cancelled'), allowNull: false, defaultValue: 'settled' },
      waive_lock_up: { type: S.BOOLEAN, allowNull: false, defaultValue: false },
      lock_up_expiry_date: { type: S.DATE, allowNull: true },
      notes: { type: S.TEXT, allowNull: true },
      metadata: { type: S.JSONB, allowNull: true, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'subscription_redemptions_fund_id', fields: ['fund_id'] },
      { name: 'subscription_redemptions_share_class_id', fields: ['share_class_id'] },
      { name: 'subscription_redemptions_investor_entity_id', fields: ['investor_entity_id'] },
    ],
    enums: ['enum_SubscriptionRedemptions_order_type', 'enum_SubscriptionRedemptions_status'],
  },
  {
    name: 'InvestorHighWaterMarks',
    columns: (S) => ({
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
      fund_id: { type: S.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      share_class_id: { type: S.INTEGER, allowNull: false, references: { model: 'HedgeShareClasses', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      investor_entity_id: { type: S.INTEGER, allowNull: false, references: { model: 'InvestorEntities', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
      series_code: { type: S.STRING, allowNull: false, defaultValue: 'MAIN' },
      subscription_date: { type: S.DATE, allowNull: false },
      lock_up_expiry_date: { type: S.DATE, allowNull: true },
      current_shares: { type: S.DECIMAL(20, 6), allowNull: false, defaultValue: '0.000000' },
      invested_capital: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      high_water_mark_nav: { type: S.DECIMAL(18, 6), allowNull: false },
      last_crystallized_nav: { type: S.DECIMAL(18, 6), allowNull: true },
      loss_carryforward: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      side_pocket_balance: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      crystallized_performance_fee: { type: S.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
      last_crystallization_date: { type: S.DATE, allowNull: true },
      metadata: { type: S.JSONB, allowNull: true, defaultValue: {} },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    }),
    indexes: [
      { name: 'investor_high_water_marks_fund_id_share_class_id_investor_entity_id_series_code', fields: ['fund_id', 'share_class_id', 'investor_entity_id', 'series_code'], unique: true },
    ],
    enums: [],
  },
];

const ADDED_COLUMNS = [
  { table: 'Funds', column: 'asset_class', definition: (S) => ({ type: S.ENUM('private_equity', 'real_estate', 'hedge_fund', 'credit', 'infrastructure', 'multi_strategy'), allowNull: false, defaultValue: 'private_equity' }) },
  { table: 'Funds', column: 'liquidity_structure', definition: (S) => ({ type: S.ENUM('closed_end', 'open_end', 'evergreen', 'interval'), allowNull: false, defaultValue: 'closed_end' }) },
  { table: 'Funds', column: 'parent_fund_id', definition: (S) => ({ type: S.INTEGER, allowNull: true, references: { model: 'Funds', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }) },
  { table: 'Funds', column: 'tax_structure', definition: (S) => ({ type: S.ENUM('partnership', 'reit', 'corp', 'blocker', 'offshore', 'other'), allowNull: true }) },
  { table: 'GLAccounts', column: 'fund_id', definition: (S) => ({ type: S.INTEGER, allowNull: true, references: { model: 'Funds', key: 'id' } }) },
];

const ADDED_INDEXES = [
  { table: 'Funds', index: { name: 'funds_asset_class', fields: ['asset_class'] } },
  { table: 'Funds', index: { name: 'funds_parent_fund_id', fields: ['parent_fund_id'] } },
  { table: 'GLAccounts', index: { name: 'g_l_accounts_fund_id', fields: ['fund_id'] } },
];

const ADDED_COLUMN_ENUMS = ['enum_Funds_asset_class', 'enum_Funds_liquidity_structure', 'enum_Funds_tax_structure'];

const DECIMAL_WIDENINGS = [
  { table: 'WaterfallTiers', column: 'lp_allocation', precision: 7, scale: 4 },
  { table: 'WaterfallTiers', column: 'gp_allocation', precision: 7, scale: 4 },
  { table: 'DistributionEvents', column: 'percentage_of_total', precision: 10, scale: 6 },
  { table: 'DistributionEvents', column: 'allocation_percentage', precision: 10, scale: 6 },
  { table: 'DistributionAllocations', column: 'percentage_of_total', precision: 10, scale: 6 },
  { table: 'FeeWaivers', column: 'waiver_percentage', precision: 7, scale: 4 },
  { table: 'InvestorTransfers', column: 'transfer_percentage', precision: 7, scale: 4 },
];

const INTEGER_ALIGNMENTS = [
  { table: 'WorkflowConfigurations', column: 'fund_id', references: 'Funds', onDelete: 'SET NULL', onUpdate: 'CASCADE' },
  { table: 'WorkflowConfigurations', column: 'created_by', references: 'Users', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'WorkflowConfigurations', column: 'last_modified_by', references: 'Users', onDelete: 'SET NULL', onUpdate: 'CASCADE' },
  { table: 'UserPreferences', column: 'user_id', references: 'Users', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'CreditFacilities', column: 'fund_id', references: 'Funds', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'CreditDrawdowns', column: 'requested_by', references: 'Users', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'CreditDrawdowns', column: 'approved_by', references: 'Users', onDelete: 'SET NULL', onUpdate: 'CASCADE' },
  { table: 'CreditPaydowns', column: 'initiated_by', references: 'Users', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'CreditPaydowns', column: 'processed_by', references: 'Users', onDelete: 'SET NULL', onUpdate: 'CASCADE' },
  { table: 'BorrowingBases', column: 'calculated_by', references: 'Users', onDelete: 'NO ACTION', onUpdate: 'CASCADE' },
  { table: 'BorrowingBases', column: 'approved_by', references: 'Users', onDelete: 'SET NULL', onUpdate: 'CASCADE' },
];

const CREDIT_PAYDOWN_STATUS_ENUM = 'enum_CreditPaydowns_status';
const CREDIT_PAYDOWN_STATUS_VALUES = ['pending', 'approved', 'processing', 'completed', 'failed', 'cancelled'];

async function addCreditPaydownStatusValues(queryInterface, Sequelize) {
  const rows = await selectRows(
    queryInterface,
    Sequelize,
    `SELECT e.enumlabel
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
       JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname = current_schema() AND t.typname = :name`,
    { name: CREDIT_PAYDOWN_STATUS_ENUM },
  );
  if (!rows.length) return; // The type is created with every value when the table is created.
  const present = new Set(rows.map((row) => row.enumlabel));
  const typeName = queryInterface.quoteIdentifier(CREDIT_PAYDOWN_STATUS_ENUM);
  const escape = (value) => queryInterface.sequelize.escape(value);
  for (let i = 0; i < CREDIT_PAYDOWN_STATUS_VALUES.length; i += 1) {
    const value = CREDIT_PAYDOWN_STATUS_VALUES[i];
    if (present.has(value)) continue;
    const position =
      i === 0
        ? `BEFORE ${escape(CREDIT_PAYDOWN_STATUS_VALUES[1])}`
        : `AFTER ${escape(CREDIT_PAYDOWN_STATUS_VALUES[i - 1])}`;
    await queryInterface.sequelize.query(`ALTER TYPE ${typeName} ADD VALUE IF NOT EXISTS ${escape(value)} ${position};`);
    present.add(value);
  }
}

async function widenDecimals(queryInterface, Sequelize, tables, transaction) {
  for (const { table, column, precision, scale } of DECIMAL_WIDENINGS) {
    if (!tables.has(table)) continue;
    const info = await columnInfo(queryInterface, Sequelize, table, column, transaction);
    if (!info || info.data_type !== 'numeric' || info.numeric_precision === null) continue;
    if (Number(info.numeric_precision) >= precision || Number(info.numeric_scale) !== scale) continue;
    await queryInterface.sequelize.query(
      `ALTER TABLE ${queryInterface.quoteIdentifier(table)} ALTER COLUMN ${queryInterface.quoteIdentifier(column)} TYPE DECIMAL(${precision}, ${scale});`,
      { transaction },
    );
  }
}

async function hasForeignKey(queryInterface, Sequelize, table, column, transaction) {
  const rows = await selectRows(
    queryInterface,
    Sequelize,
    `SELECT 1 AS present
       FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.conrelid = to_regclass(quote_ident(:table)) AND a.attname = :column`,
    { table, column },
    transaction,
  );
  return rows.length > 0;
}

async function alignIntegerColumns(queryInterface, Sequelize, tables, transaction) {
  for (const { table, column, references, onDelete, onUpdate } of INTEGER_ALIGNMENTS) {
    if (!tables.has(table) || !tables.has(references)) continue;
    const info = await columnInfo(queryInterface, Sequelize, table, column, transaction);
    if (!info || info.data_type !== 'uuid') continue;
    const quotedTable = queryInterface.quoteIdentifier(table);
    const quotedColumn = queryInterface.quoteIdentifier(column);
    const [{ filled }] = await selectRows(
      queryInterface,
      Sequelize,
      `SELECT COUNT(${quotedColumn})::int AS filled FROM ${quotedTable}`,
      {},
      transaction,
    );
    if (filled > 0) {
      console.warn(
        `[migration] ${table}.${column} is UUID with ${filled} values; it must reference ${references}.id (INTEGER). Convert it manually.`,
      );
      continue;
    }
    await queryInterface.sequelize.query(
      `ALTER TABLE ${quotedTable} ALTER COLUMN ${quotedColumn} TYPE INTEGER USING NULL;`,
      { transaction },
    );
    if (!(await hasForeignKey(queryInterface, Sequelize, table, column, transaction))) {
      const constraint = queryInterface.quoteIdentifier(`${table}_${column}_fkey`.slice(0, PG_IDENTIFIER_MAX));
      await queryInterface.sequelize.query(
        `ALTER TABLE ${quotedTable} ADD CONSTRAINT ${constraint} FOREIGN KEY (${quotedColumn}) REFERENCES ${queryInterface.quoteIdentifier(references)} ("id") ON DELETE ${onDelete} ON UPDATE ${onUpdate};`,
        { transaction },
      );
    }
  }
}

async function widenTaxId(queryInterface, Sequelize, tables, transaction) {
  if (!tables.has('InvestorEntities')) return;
  const info = await columnInfo(queryInterface, Sequelize, 'InvestorEntities', 'tax_id', transaction);
  if (!info || info.data_type !== 'character varying') return;
  await queryInterface.sequelize.query('ALTER TABLE "InvestorEntities" ALTER COLUMN "tax_id" TYPE TEXT;', {
    transaction,
  });
}

module.exports = {
  async up(queryInterface, Sequelize) {
    // ALTER TYPE ... ADD VALUE cannot run inside a transaction block before Postgres 12, so it runs
    // on its own, before the transaction.
    await addCreditPaydownStatusValues(queryInterface, Sequelize);

    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);

      for (const { table, column, definition } of ADDED_COLUMNS) {
        if (!tables.has(table)) {
          throw new Error(`"${table}" does not exist; run 20261212000100-baseline-core-schema first.`);
        }
        const existing = await queryInterface.describeTable(table, { transaction });
        if (!existing[column]) {
          await queryInterface.addColumn(table, column, definition(Sequelize), { transaction });
        }
      }
      for (const table of new Set(ADDED_INDEXES.map((entry) => entry.table))) {
        const indexes = ADDED_INDEXES.filter((entry) => entry.table === table).map((entry) => entry.index);
        await ensureIndexes(queryInterface, Sequelize, table, indexes, transaction);
      }

      await widenDecimals(queryInterface, Sequelize, tables, transaction);
      await alignIntegerColumns(queryInterface, Sequelize, tables, transaction);
      await widenTaxId(queryInterface, Sequelize, tables, transaction);

      for (const spec of TABLES) {
        await ensureTable(queryInterface, Sequelize, spec, tables, transaction);
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await dropTables(queryInterface, TABLES, transaction);
      await dropEnumTypes(queryInterface, TABLES.flatMap((spec) => spec.enums), transaction);

      const tables = await listTables(queryInterface, transaction);
      for (const { table, column } of [...ADDED_COLUMNS].reverse()) {
        if (!tables.has(table)) continue;
        const existing = await queryInterface.describeTable(table, { transaction });
        if (existing[column]) {
          // Dropping the column also drops its indexes and foreign key.
          await queryInterface.removeColumn(table, column, { transaction });
        }
      }
      await dropEnumTypes(queryInterface, ADDED_COLUMN_ENUMS, transaction);
    });
  },
};
