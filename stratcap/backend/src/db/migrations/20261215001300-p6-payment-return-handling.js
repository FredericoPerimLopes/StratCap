'use strict';

/**
 * P6 payment return handling.
 *
 * 1. PaymentBatches.status gains 'closed_with_returns': every payment in the batch is finished
 *    but at least one came back (returned / failed), so the batch is not shown as settled.
 * 2. PaymentInstructions.return_reason_code: the bank's return reason (ACH R-code, ISO 20022
 *    return reason) when the statement provides one.
 *
 * Idempotent: checks live metadata before each change. `down` folds the new status back into
 * 'settled' (the only status it could have been shown as before) and removes both additions.
 */

const BATCH_ENUM = 'enum_PaymentBatches_status';
const NEW_STATUS = 'closed_with_returns';
const OLD_STATUSES = ['draft', 'pending_approval', 'released', 'sent', 'partially_settled', 'settled', 'cancelled'];

async function enumHasValue(queryInterface, Sequelize, value) {
  const rows = await queryInterface.sequelize.query(
    `SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = :type AND e.enumlabel = :value`,
    { replacements: { type: BATCH_ENUM, value }, type: Sequelize.QueryTypes.SELECT },
  );
  return rows.length > 0;
}

async function columnExists(queryInterface, table, column) {
  const description = await queryInterface.describeTable(table);
  return Object.prototype.hasOwnProperty.call(description, column);
}

module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await enumHasValue(queryInterface, Sequelize, NEW_STATUS))) {
      // ALTER TYPE ... ADD VALUE cannot be used in the same transaction that adds it; run on its own.
      await queryInterface.sequelize.query(`ALTER TYPE "${BATCH_ENUM}" ADD VALUE IF NOT EXISTS '${NEW_STATUS}'`);
    }
    if (!(await columnExists(queryInterface, 'PaymentInstructions', 'return_reason_code'))) {
      await queryInterface.addColumn('PaymentInstructions', 'return_reason_code', { type: Sequelize.STRING(10), allowNull: true });
    }
  },

  async down(queryInterface, Sequelize) {
    if (await columnExists(queryInterface, 'PaymentInstructions', 'return_reason_code')) {
      await queryInterface.removeColumn('PaymentInstructions', 'return_reason_code');
    }
    if (await enumHasValue(queryInterface, Sequelize, NEW_STATUS)) {
      await queryInterface.sequelize.transaction(async (transaction) => {
        const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
        await q(`UPDATE "PaymentBatches" SET status = 'settled' WHERE status = '${NEW_STATUS}'`);
        await q(`ALTER TABLE "PaymentBatches" ALTER COLUMN status DROP DEFAULT`);
        await q(`ALTER TYPE "${BATCH_ENUM}" RENAME TO "${BATCH_ENUM}_old"`);
        await q(`CREATE TYPE "${BATCH_ENUM}" AS ENUM (${OLD_STATUSES.map((s) => `'${s}'`).join(', ')})`);
        await q(`ALTER TABLE "PaymentBatches" ALTER COLUMN status TYPE "${BATCH_ENUM}" USING status::text::"${BATCH_ENUM}"`);
        await q(`ALTER TABLE "PaymentBatches" ALTER COLUMN status SET DEFAULT 'draft'`);
        await q(`DROP TYPE "${BATCH_ENUM}_old"`);
      });
    }
  },
};
