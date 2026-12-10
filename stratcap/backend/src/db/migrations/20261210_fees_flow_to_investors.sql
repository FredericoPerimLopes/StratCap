-- Management fees that reach investors: step-down terms on the fund, the billed status and the
-- capital call a fee is billed in, each investor's fee share on its capital call allocation.
-- Development databases get this from sequelize.sync; run it by hand everywhere else.

ALTER TABLE "Funds" ADD COLUMN IF NOT EXISTS "post_period_fee_rate" DECIMAL(5, 4);
ALTER TABLE "Funds" ADD COLUMN IF NOT EXISTS "post_period_fee_basis" VARCHAR(20);
ALTER TABLE "Funds" ADD COLUMN IF NOT EXISTS "fees_outside_commitment" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TYPE "enum_FeeCalculations_status" ADD VALUE IF NOT EXISTS 'billed' BEFORE 'paid';
ALTER TABLE "FeeCalculations" ADD COLUMN IF NOT EXISTS "capital_activity_id" INTEGER REFERENCES "CapitalActivities" ("id");
ALTER TABLE "FeeCalculations" ADD COLUMN IF NOT EXISTS "billed_at" TIMESTAMPTZ;
ALTER TABLE "FeeCalculations" ADD COLUMN IF NOT EXISTS "paid_at" TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS "fee_calculations_capital_activity_id" ON "FeeCalculations" ("capital_activity_id");

ALTER TABLE "FeeCharges" ADD COLUMN IF NOT EXISTS "capital_allocation_id" INTEGER REFERENCES "CapitalAllocations" ("id");
CREATE INDEX IF NOT EXISTS "fee_charges_capital_allocation_id" ON "FeeCharges" ("capital_allocation_id");

ALTER TABLE "CapitalAllocations" ADD COLUMN IF NOT EXISTS "fee_amount" DECIMAL(20, 2) NOT NULL DEFAULT 0;
ALTER TABLE "CapitalAllocations" ADD COLUMN IF NOT EXISTS "fee_outside_commitment" DECIMAL(20, 2) NOT NULL DEFAULT 0;
