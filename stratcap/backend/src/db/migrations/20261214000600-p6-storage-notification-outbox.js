'use strict';

/**
 * P6: object storage for documents and a Postgres outbox for notifications.
 *
 * "NotificationQueue":
 *   - enum value 'dead_letter' on "enum_NotificationQueue_status".
 *   - columns next_attempt_at, locked_at, locked_by, dedupe_key, html_message, attachments (JSONB).
 *   - index notification_queue_status_next_attempt_at (worker claim scan) and the partial unique
 *     index notification_queue_dedupe_key_active (one live row per notice per recipient).
 * "Documents":
 *   - columns storage_driver ('local' | 's3') and storage_key. Rows without a key keep using
 *     storage_path (an absolute path on the API host) and are copied into storage on first signed link.
 *
 * Idempotent: every step checks live metadata first. The enum value is added outside the
 * transaction with ADD VALUE IF NOT EXISTS: Postgres cannot use a value added in the same
 * transaction, and older versions refuse ADD VALUE inside a transaction block at all.
 *
 * down: drops the columns and indexes. Postgres cannot drop an enum value, so 'dead_letter' stays
 * in the type; rows in that state are moved back to 'failed' first. down refuses to run while
 * documents have storage keys or undelivered notices reference stored attachments (dropping those
 * columns would orphan the files) unless MIGRATION_FORCE_DOWN=true.
 */

const NQ = 'NotificationQueue';
const DOCS = 'Documents';
const STATUS_ENUM = 'enum_NotificationQueue_status';
const DEDUPE_INDEX = 'notification_queue_dedupe_key_active';
const CLAIM_INDEX = 'notification_queue_status_next_attempt_at';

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

async function enumExists(queryInterface, Sequelize, name, transaction) {
  const rows = await queryInterface.sequelize.query(
    `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typname = :name AND n.nspname = current_schema()`,
    { replacements: { name }, type: Sequelize.QueryTypes.SELECT, transaction },
  );
  return rows.length > 0;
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

async function countRows(queryInterface, Sequelize, sql, transaction) {
  const [row] = await queryInterface.sequelize.query(sql, { type: Sequelize.QueryTypes.SELECT, transaction });
  return Number(row?.n || 0);
}

module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await listTables(queryInterface);
    if (!tables.has(NQ) || !tables.has(DOCS)) {
      throw new Error('Core schema tables missing; run the baseline migrations first.');
    }

    // Outside any transaction (see header).
    if (await enumExists(queryInterface, Sequelize, STATUS_ENUM)) {
      await queryInterface.sequelize.query(`ALTER TYPE "${STATUS_ENUM}" ADD VALUE IF NOT EXISTS 'dead_letter'`);
    }

    await queryInterface.sequelize.transaction(async (transaction) => {
      await addColumnsIfMissing(queryInterface, NQ, {
        next_attempt_at: { type: Sequelize.DATE, allowNull: true },
        locked_at: { type: Sequelize.DATE, allowNull: true },
        locked_by: { type: Sequelize.STRING(128), allowNull: true },
        dedupe_key: { type: Sequelize.STRING(255), allowNull: true },
        html_message: { type: Sequelize.TEXT, allowNull: true },
        attachments: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
      }, transaction);

      await addColumnsIfMissing(queryInterface, DOCS, {
        storage_driver: { type: Sequelize.STRING(16), allowNull: true },
        storage_key: { type: Sequelize.STRING(512), allowNull: true },
      }, transaction);

      const indexes = await listIndexNames(queryInterface, Sequelize, NQ, transaction);
      if (!indexes.has(CLAIM_INDEX)) {
        await queryInterface.addIndex(NQ, ['status', 'next_attempt_at'], { name: CLAIM_INDEX, transaction });
      }
      if (!indexes.has(DEDUPE_INDEX)) {
        // Rows created before this migration have no dedupe_key, so the index cannot conflict.
        await queryInterface.sequelize.query(
          `CREATE UNIQUE INDEX "${DEDUPE_INDEX}" ON "${NQ}" ("dedupe_key")
            WHERE "dedupe_key" IS NOT NULL AND "status" <> 'cancelled'`,
          { transaction },
        );
      }
    });
  },

  async down(queryInterface, Sequelize) {
    const force = process.env.MIGRATION_FORCE_DOWN === 'true';
    await queryInterface.sequelize.transaction(async (transaction) => {
      const tables = await listTables(queryInterface, transaction);
      if (!tables.has(NQ) || !tables.has(DOCS)) return;

      const docCols = await queryInterface.describeTable(DOCS, { transaction });
      const nqCols = await queryInterface.describeTable(NQ, { transaction });
      if (!force) {
        const keyed = docCols.storage_key
          ? await countRows(queryInterface, Sequelize, `SELECT COUNT(*) AS n FROM "${DOCS}" WHERE storage_key IS NOT NULL`, transaction)
          : 0;
        const undelivered = nqCols.attachments
          ? await countRows(
            queryInterface,
            Sequelize,
            `SELECT COUNT(*) AS n FROM "${NQ}"
              WHERE status IN ('pending', 'processing', 'failed') AND jsonb_array_length(attachments) > 0`,
            transaction,
          )
          : 0;
        if (keyed > 0 || undelivered > 0) {
          throw new Error(
            `Refusing to drop storage columns: ${keyed} document(s) live only in object storage and ${undelivered} `
            + 'undelivered notice(s) reference stored attachments. Set MIGRATION_FORCE_DOWN=true to drop anyway.',
          );
        }
      }

      if (await enumExists(queryInterface, Sequelize, STATUS_ENUM, transaction)) {
        await queryInterface.sequelize.query(
          `UPDATE "${NQ}" SET status = 'failed',
             failure_reason = COALESCE(failure_reason, '') || ' [dead_letter before P6 rollback]'
           WHERE status::text = 'dead_letter'`,
          { transaction },
        );
      }

      const indexes = await listIndexNames(queryInterface, Sequelize, NQ, transaction);
      if (indexes.has(DEDUPE_INDEX)) await queryInterface.removeIndex(NQ, DEDUPE_INDEX, { transaction });
      if (indexes.has(CLAIM_INDEX)) await queryInterface.removeIndex(NQ, CLAIM_INDEX, { transaction });

      await removeColumnsIfPresent(queryInterface, NQ,
        ['next_attempt_at', 'locked_at', 'locked_by', 'dedupe_key', 'html_message', 'attachments'], transaction);
      await removeColumnsIfPresent(queryInterface, DOCS, ['storage_driver', 'storage_key'], transaction);
    });
    // The 'dead_letter' enum value is intentionally left in place: Postgres has no DROP VALUE, and
    // rebuilding the type would rewrite the table. It is unused after the UPDATE above.
  },
};
