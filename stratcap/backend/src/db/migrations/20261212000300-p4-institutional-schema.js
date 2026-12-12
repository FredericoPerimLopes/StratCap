'use strict';

/**
 * P4 institutional schema, applied on top of 20261212000200-p2-p3-multistrategy-schema.js.
 *
 * Adds "Users".investor_entity_id, the link from a login to the investor entity whose LP portal
 * it may read (null for internal staff), with a foreign key to "InvestorEntities"(id)
 * (ON UPDATE CASCADE, ON DELETE SET NULL) and an index.
 *
 * Idempotent: each step checks the live schema first, so it is safe on a database that
 * `sequelize.sync()` already built. down removes the index and the column when present.
 */

const TABLE = 'Users';
const COLUMN = 'investor_entity_id';
const INDEX = 'users_investor_entity_id';
const REFERENCED_TABLE = 'InvestorEntities';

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

/** Names of indexes on TABLE that cover exactly COLUMN, whatever they were called. */
async function indexesOnColumn(queryInterface, Sequelize, transaction) {
  const rows = await queryInterface.sequelize.query(
    `SELECT i.relname AS indexname
       FROM pg_index x
       JOIN pg_class t ON t.oid = x.indrelid
       JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(x.indkey)
      WHERE n.nspname = current_schema() AND t.relname = :table AND a.attname = :column
        AND x.indnatts = 1 AND NOT x.indisprimary`,
    { replacements: { table: TABLE, column: COLUMN }, type: Sequelize.QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => row.indexname);
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has(TABLE)) {
        throw new Error(`Table "${TABLE}" does not exist; run the baseline migration first.`);
      }

      const columns = await queryInterface.describeTable(TABLE, { transaction });
      if (!columns[COLUMN]) {
        const definition = { type: Sequelize.INTEGER, allowNull: true };
        if (tables.has(REFERENCED_TABLE)) {
          Object.assign(definition, {
            references: { model: REFERENCED_TABLE, key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          });
        } else {
          console.warn(`[migration 000300] "${REFERENCED_TABLE}" is missing; adding ${TABLE}.${COLUMN} without a foreign key.`);
        }
        await queryInterface.addColumn(TABLE, COLUMN, definition, { transaction });
      }

      const indexNames = await listIndexNames(queryInterface, Sequelize, TABLE, transaction);
      const existingOnColumn = await indexesOnColumn(queryInterface, Sequelize, transaction);
      if (!indexNames.has(INDEX) && existingOnColumn.length === 0) {
        await queryInterface.addIndex(TABLE, [COLUMN], { name: INDEX, transaction });
      }
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has(TABLE)) return;

      const indexNames = await listIndexNames(queryInterface, Sequelize, TABLE, transaction);
      if (indexNames.has(INDEX)) {
        await queryInterface.removeIndex(TABLE, INDEX, { transaction });
      }

      const columns = await queryInterface.describeTable(TABLE, { transaction });
      if (columns[COLUMN]) {
        // Dropping the column also drops its foreign key constraint and any remaining index on it.
        await queryInterface.removeColumn(TABLE, COLUMN, { transaction });
      }
    });
  },
};
