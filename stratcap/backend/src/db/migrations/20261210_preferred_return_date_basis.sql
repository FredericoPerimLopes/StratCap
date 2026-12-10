-- Configurable preferred return accrual start date per fund: payment_date (default) or call_date.
-- Development databases get this from sequelize.sync; run it by hand everywhere else.

ALTER TABLE "Funds"
  ADD COLUMN IF NOT EXISTS "preferred_return_date_basis" VARCHAR(20) NOT NULL DEFAULT 'payment_date';
