-- Access controls: account approval, who created a capital activity, the audit trail and user preferences
-- (models/User.ts, CapitalActivity.ts, AuditLog.ts, UserPreference.ts).
-- Development databases get this from sequelize.sync; run it by hand everywhere else. Safe to run twice.

-- Accounts. Existing users keep signing in. One that was already switched off reads as disabled,
-- not as a registration waiting for approval; that is set once, when the columns are added.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'Users' AND column_name = 'disabled_at') THEN
    ALTER TABLE "Users"
      ADD COLUMN "approved_at" TIMESTAMPTZ,
      ADD COLUMN "approved_by" INTEGER REFERENCES "Users" ("id"),
      ADD COLUMN "disabled_at" TIMESTAMPTZ;
    UPDATE "Users" SET "disabled_at" = "updated_at" WHERE "is_active" IS NOT TRUE;
  END IF;
END $$;

-- Who created each capital call or distribution, for four-eyes approval. The services already noted it in metadata.
ALTER TABLE "CapitalActivities" ADD COLUMN IF NOT EXISTS "created_by" INTEGER REFERENCES "Users" ("id");
UPDATE "CapitalActivities" a
   SET "created_by" = (a."metadata"->>'createdBy')::int
 WHERE a."created_by" IS NULL
   AND a."metadata"->>'createdBy' ~ '^[0-9]{1,9}$'
   AND EXISTS (SELECT 1 FROM "Users" u WHERE u."id" = (a."metadata"->>'createdBy')::int);

-- The audit trail records the verb each route names, requests that name no single record, and requests made before sign-in.
ALTER TABLE "AuditLogs" ALTER COLUMN "action" TYPE VARCHAR(60) USING "action"::text;
DROP TYPE IF EXISTS "enum_AuditLogs_action";
ALTER TABLE "AuditLogs" ALTER COLUMN "entity_id" DROP NOT NULL;
ALTER TABLE "AuditLogs" ALTER COLUMN "user_id" DROP NOT NULL;

-- Each user's own preferences.
DO $$ BEGIN
  CREATE TYPE "enum_UserPreferences_category" AS ENUM ('ui', 'notification', 'reporting', 'workflow', 'security', 'display', 'general');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "enum_UserPreferences_data_type" AS ENUM ('string', 'number', 'boolean', 'json', 'array');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "UserPreferences" (
  "id" UUID PRIMARY KEY,
  "user_id" INTEGER NOT NULL REFERENCES "Users" ("id"),
  "category" "enum_UserPreferences_category" NOT NULL,
  "preference_key" VARCHAR(200) NOT NULL,
  "preference_value" TEXT NOT NULL,
  "data_type" "enum_UserPreferences_data_type" NOT NULL DEFAULT 'string',
  "description" TEXT,
  "is_public" BOOLEAN NOT NULL DEFAULT false,
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "user_preferences_user_id_preference_key" ON "UserPreferences" ("user_id", "preference_key");
CREATE INDEX IF NOT EXISTS "user_preferences_user_id" ON "UserPreferences" ("user_id");
CREATE INDEX IF NOT EXISTS "user_preferences_category" ON "UserPreferences" ("category");
CREATE INDEX IF NOT EXISTS "user_preferences_is_public" ON "UserPreferences" ("is_public");
