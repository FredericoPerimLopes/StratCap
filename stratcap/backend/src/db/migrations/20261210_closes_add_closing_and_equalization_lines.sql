-- What each close adds to a fund (models/ClosingLine.ts) and the per-call true-up of a later
-- close (models/EqualizationLine.ts). Development databases get these from sequelize.sync;
-- run this by hand everywhere else.
DO $$ BEGIN
  CREATE TYPE "enum_ClosingLines_line_type" AS ENUM ('new', 'increase');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ClosingLines" (
  "id" SERIAL PRIMARY KEY,
  "closing_id" INTEGER NOT NULL REFERENCES "Closings" ("id"),
  "commitment_id" INTEGER NOT NULL REFERENCES "Commitments" ("id"),
  "line_type" "enum_ClosingLines_line_type" NOT NULL,
  "amount" DECIMAL(20, 2) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "closing_lines_closing_id_commitment_id" ON "ClosingLines" ("closing_id", "commitment_id");
CREATE INDEX IF NOT EXISTS "closing_lines_commitment_id" ON "ClosingLines" ("commitment_id");

DO $$ BEGIN
  CREATE TYPE "enum_EqualizationLines_line_type" AS ENUM ('catch_up', 'refund');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "EqualizationLines" (
  "id" SERIAL PRIMARY KEY,
  "closing_id" INTEGER NOT NULL REFERENCES "Closings" ("id"),
  "commitment_id" INTEGER NOT NULL REFERENCES "Commitments" ("id"),
  "source_activity_id" INTEGER NOT NULL REFERENCES "CapitalActivities" ("id"),
  "line_type" "enum_EqualizationLines_line_type" NOT NULL,
  "capital" DECIMAL(20, 2) NOT NULL DEFAULT 0,
  "interest" DECIMAL(20, 2) NOT NULL DEFAULT 0,
  "days" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "equalization_lines_closing_id" ON "EqualizationLines" ("closing_id");
CREATE INDEX IF NOT EXISTS "equalization_lines_commitment_id" ON "EqualizationLines" ("commitment_id");
CREATE INDEX IF NOT EXISTS "equalization_lines_source_activity_id" ON "EqualizationLines" ("source_activity_id");
