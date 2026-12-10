-- Valuations, realizations and write-offs of portfolio investments (models/InvestmentEvent.ts).
-- Development databases get this from sequelize.sync; run it by hand everywhere else.
DO $$ BEGIN
  CREATE TYPE "enum_InvestmentEvents_event_type" AS ENUM ('valuation', 'realization', 'write_off');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "InvestmentEvents" (
  "id" SERIAL PRIMARY KEY,
  "investment_id" INTEGER NOT NULL REFERENCES "Investments" ("id"),
  "fund_id" INTEGER NOT NULL REFERENCES "Funds" ("id"),
  "event_type" "enum_InvestmentEvents_event_type" NOT NULL,
  "event_date" DATE NOT NULL,
  "amount" DECIMAL(20, 2) NOT NULL DEFAULT 0,
  "remaining_value" DECIMAL(20, 2),
  "method" VARCHAR(255),
  "notes" TEXT,
  "created_by" INTEGER REFERENCES "Users" ("id"),
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "investment_events_investment_id_event_date" ON "InvestmentEvents" ("investment_id", "event_date");
CREATE INDEX IF NOT EXISTS "investment_events_fund_id_event_date" ON "InvestmentEvents" ("fund_id", "event_date");
