'use strict';

/**
 * P5 institutional expansion schema, applied on top of 20261212000300-p4-institutional-schema.js.
 *
 * Adds:
 * 1. "FXRates" table for spot/closing/average currency pairs and triangulation/inverse lookups.
 * 2. Multi-currency columns on "JournalEntries" (currency, functional_currency, exchange_rate)
 *    and "JournalEntryLineItems" (functional_debit_amount, functional_credit_amount).
 * 3. "PrivateCreditLoans" table for private credit / direct lending subledger facilities.
 * 4. "InfrastructureAssets" table for real-asset / infrastructure cashflows, concessions & ESG metrics.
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
      if (!tables.has('Funds') || !tables.has('JournalEntries') || !tables.has('JournalEntryLineItems')) {
        throw new Error('Core schema tables missing; run baseline migrations 000100-000300 first.');
      }

      // 1. FXRates table
      if (!tables.has('FXRates')) {
        await queryInterface.createTable(
          'FXRates',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            base_currency: { type: Sequelize.STRING(3), allowNull: false },
            quote_currency: { type: Sequelize.STRING(3), allowNull: false },
            rate: { type: Sequelize.DECIMAL(18, 8), allowNull: false },
            rate_type: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'spot' },
            effective_date: { type: Sequelize.DATEONLY, allowNull: false },
            source: { type: Sequelize.STRING(50), allowNull: false, defaultValue: 'manual' },
            created_by: {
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
      await ensureIndex(
        queryInterface,
        Sequelize,
        'FXRates',
        ['base_currency', 'quote_currency', 'rate_type', 'effective_date'],
        { name: 'fx_rates_pair_type_date_uidx', unique: true },
        transaction,
      );
      await ensureIndex(
        queryInterface,
        Sequelize,
        'FXRates',
        ['base_currency', 'quote_currency', 'effective_date'],
        { name: 'fx_rates_pair_date_idx' },
        transaction,
      );

      // 2. Multi-currency columns on JournalEntries and JournalEntryLineItems
      await addColumnsIfMissing(
        queryInterface,
        'JournalEntries',
        {
          currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'USD' },
          functional_currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'USD' },
          exchange_rate: { type: Sequelize.DECIMAL(18, 8), allowNull: false, defaultValue: '1.00000000' },
        },
        transaction,
      );

      await addColumnsIfMissing(
        queryInterface,
        'JournalEntryLineItems',
        {
          functional_debit_amount: { type: Sequelize.DECIMAL(20, 4), allowNull: true },
          functional_credit_amount: { type: Sequelize.DECIMAL(20, 4), allowNull: true },
        },
        transaction,
      );

      // 3. PrivateCreditLoans table
      if (!tables.has('PrivateCreditLoans')) {
        await queryInterface.createTable(
          'PrivateCreditLoans',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            fund_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'Funds', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            loan_code: { type: Sequelize.STRING(50), allowNull: false },
            borrower_name: { type: Sequelize.STRING(255), allowNull: false },
            facility_type: { type: Sequelize.STRING(40), allowNull: false, defaultValue: 'senior_secured' },
            currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'USD' },
            commitment_amount: { type: Sequelize.DECIMAL(20, 2), allowNull: false },
            funded_principal: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            pik_accrued: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            rate_type: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'floating' },
            base_rate: { type: Sequelize.DECIMAL(7, 4), allowNull: false, defaultValue: '0.0000' },
            spread: { type: Sequelize.DECIMAL(7, 4), allowNull: false, defaultValue: '0.0000' },
            pik_rate: { type: Sequelize.DECIMAL(7, 4), allowNull: false, defaultValue: '0.0000' },
            floor_rate: { type: Sequelize.DECIMAL(7, 4), allowNull: false, defaultValue: '0.0000' },
            day_count_convention: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'ACT/360' },
            origination_date: { type: Sequelize.DATEONLY, allowNull: false },
            maturity_date: { type: Sequelize.DATEONLY, allowNull: false },
            payment_frequency: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'quarterly' },
            ltv_ratio: { type: Sequelize.DECIMAL(7, 4), allowNull: true },
            covenants: { type: Sequelize.JSONB, allowNull: true },
            status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'active' },
            last_accrual_date: { type: Sequelize.DATEONLY, allowNull: true },
            notes: { type: Sequelize.TEXT, allowNull: true },
            created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
      }
      await ensureIndex(
        queryInterface,
        Sequelize,
        'PrivateCreditLoans',
        ['fund_id', 'loan_code'],
        { name: 'private_credit_loans_fund_code_uidx', unique: true },
        transaction,
      );
      await ensureIndex(
        queryInterface,
        Sequelize,
        'PrivateCreditLoans',
        ['fund_id', 'status'],
        { name: 'private_credit_loans_fund_status_idx' },
        transaction,
      );

      // 4. InfrastructureAssets table
      if (!tables.has('InfrastructureAssets')) {
        await queryInterface.createTable(
          'InfrastructureAssets',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
            fund_id: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'Funds', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            asset_code: { type: Sequelize.STRING(50), allowNull: false },
            name: { type: Sequelize.STRING(255), allowNull: false },
            sector: { type: Sequelize.STRING(40), allowNull: false, defaultValue: 'renewable_energy' },
            country: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'US' },
            currency: { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'USD' },
            acquisition_date: { type: Sequelize.DATEONLY, allowNull: false },
            concession_expiry_date: { type: Sequelize.DATEONLY, allowNull: true },
            ownership_percentage: { type: Sequelize.DECIMAL(7, 4), allowNull: false, defaultValue: '1.0000' },
            acquisition_cost: { type: Sequelize.DECIMAL(20, 2), allowNull: false },
            current_valuation: { type: Sequelize.DECIMAL(20, 2), allowNull: false },
            annual_revenue: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            annual_opex: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            annual_capex: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            annual_debt_service: { type: Sequelize.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
            inflation_linked: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
            inflation_index: { type: Sequelize.STRING(30), allowNull: true, defaultValue: 'CPI' },
            capacity_mw: { type: Sequelize.DECIMAL(14, 2), allowNull: true },
            availability_rate: { type: Sequelize.DECIMAL(7, 4), allowNull: true },
            contracted_revenue_pct: { type: Sequelize.DECIMAL(7, 4), allowNull: true },
            esg_metrics: { type: Sequelize.JSONB, allowNull: true },
            status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'operational' },
            notes: { type: Sequelize.TEXT, allowNull: true },
            created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
      }
      await ensureIndex(
        queryInterface,
        Sequelize,
        'InfrastructureAssets',
        ['fund_id', 'asset_code'],
        { name: 'infrastructure_assets_fund_code_uidx', unique: true },
        transaction,
      );
      await ensureIndex(
        queryInterface,
        Sequelize,
        'InfrastructureAssets',
        ['fund_id', 'sector'],
        { name: 'infrastructure_assets_fund_sector_idx' },
        transaction,
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);

      if (tables.has('InfrastructureAssets')) {
        await queryInterface.dropTable('InfrastructureAssets', { transaction });
      }
      if (tables.has('PrivateCreditLoans')) {
        await queryInterface.dropTable('PrivateCreditLoans', { transaction });
      }
      if (tables.has('FXRates')) {
        await queryInterface.dropTable('FXRates', { transaction });
      }
      if (tables.has('JournalEntryLineItems')) {
        await removeColumnsIfPresent(
          queryInterface,
          'JournalEntryLineItems',
          ['functional_credit_amount', 'functional_debit_amount'],
          transaction,
        );
      }
      if (tables.has('JournalEntries')) {
        await removeColumnsIfPresent(
          queryInterface,
          'JournalEntries',
          ['exchange_rate', 'functional_currency', 'currency'],
          transaction,
        );
      }
    });
  },
};
