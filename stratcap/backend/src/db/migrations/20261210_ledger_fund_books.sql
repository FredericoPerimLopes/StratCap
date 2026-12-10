-- Fund-level books, automatic postings and period close for the general ledger
-- (models/GLAccount.ts, JournalEntry.ts, GLPeriodClose.ts).
-- Development databases get this from sequelize.sync; run it by hand everywhere else.

-- Accounts belong to a fund's books (fund_id) or are shared by every fund (fund_id NULL).
-- system_key marks the starter accounts that automatic postings use.
ALTER TABLE "GLAccounts" ADD COLUMN IF NOT EXISTS "fund_id" INTEGER REFERENCES "Funds" ("id");
ALTER TABLE "GLAccounts" ADD COLUMN IF NOT EXISTS "system_key" VARCHAR(40);
ALTER TABLE "GLAccounts" DROP CONSTRAINT IF EXISTS "GLAccounts_account_number_key";
DROP INDEX IF EXISTS "g_l_accounts_account_number";
CREATE UNIQUE INDEX IF NOT EXISTS "gl_accounts_fund_number" ON "GLAccounts" ("fund_id", "account_number") WHERE "fund_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "gl_accounts_shared_number" ON "GLAccounts" ("account_number") WHERE "fund_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "gl_accounts_fund_system_key" ON "GLAccounts" ("fund_id", "system_key") WHERE "system_key" IS NOT NULL;

-- source_type now also names the record an automatic posting was made for, and source_event
-- what happened to it. One live entry per source type + id + event.
ALTER TABLE "JournalEntries" ALTER COLUMN "source_type" TYPE VARCHAR(40) USING "source_type"::text;
ALTER TABLE "JournalEntries" ALTER COLUMN "source_type" SET DEFAULT 'manual';
DROP TYPE IF EXISTS "enum_JournalEntries_source_type";
ALTER TABLE "JournalEntries" ADD COLUMN IF NOT EXISTS "source_event" VARCHAR(100);
ALTER TABLE "JournalEntries" ALTER COLUMN "created_by" DROP NOT NULL;
DROP INDEX IF EXISTS "journal_entries_source_type";
CREATE INDEX IF NOT EXISTS "journal_entries_source_type_source_id" ON "JournalEntries" ("source_type", "source_id");
CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_source_event" ON "JournalEntries" ("source_type", "source_id", "source_event")
  WHERE "source_event" IS NOT NULL AND "status" != 'reversed';

CREATE TABLE IF NOT EXISTS "GLPeriodCloses" (
  "id" SERIAL PRIMARY KEY,
  "fund_id" INTEGER NOT NULL REFERENCES "Funds" ("id"),
  "period_end" DATE NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'closed',
  "closed_by" INTEGER REFERENCES "Users" ("id"),
  "closed_at" TIMESTAMPTZ NOT NULL,
  "reopened_by" INTEGER REFERENCES "Users" ("id"),
  "reopened_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "gl_period_closes_fund_period" ON "GLPeriodCloses" ("fund_id", "period_end");
