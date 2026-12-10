-- Adopted waterfall terms on a fund (matching scenario TermsInput JSONB).
-- Development databases get this from sequelize.sync; run it by hand everywhere else.

ALTER TABLE "Funds" ADD COLUMN IF NOT EXISTS "waterfall_terms" JSONB;
