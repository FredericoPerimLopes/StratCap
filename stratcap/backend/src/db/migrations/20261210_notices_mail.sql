-- Outgoing mail and its attachments (models/MailMessage.ts, models/MailAttachment.ts), and notice
-- templates per fund (models/NotificationTemplate.ts).
-- Development databases get this from sequelize.sync; run it by hand everywhere else.
CREATE TABLE IF NOT EXISTS "MailMessages" (
  "id" SERIAL PRIMARY KEY,
  "kind" VARCHAR(30) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'queued',
  "to_address" VARCHAR(255),
  "to_name" VARCHAR(255),
  "subject" VARCHAR(500) NOT NULL,
  "html" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "transport" VARCHAR(10),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_attempt_at" TIMESTAMPTZ,
  "sent_at" TIMESTAMPTZ,
  "provider_message_id" VARCHAR(255),
  "sensitive" BOOLEAN NOT NULL DEFAULT FALSE,
  "fund_id" INTEGER REFERENCES "Funds" ("id") ON DELETE SET NULL,
  "capital_activity_id" INTEGER REFERENCES "CapitalActivities" ("id") ON DELETE SET NULL,
  "allocation_id" INTEGER,
  "investor_entity_id" INTEGER REFERENCES "InvestorEntities" ("id") ON DELETE SET NULL,
  "user_id" INTEGER REFERENCES "Users" ("id") ON DELETE SET NULL,
  "template_id" INTEGER,
  "resend_of_id" INTEGER,
  "created_by" INTEGER REFERENCES "Users" ("id") ON DELETE SET NULL,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "mail_messages_status_next_attempt_at" ON "MailMessages" ("status", "next_attempt_at");
CREATE INDEX IF NOT EXISTS "mail_messages_capital_activity_id_allocation_id" ON "MailMessages" ("capital_activity_id", "allocation_id");
CREATE INDEX IF NOT EXISTS "mail_messages_created_at" ON "MailMessages" ("created_at");

CREATE TABLE IF NOT EXISTS "MailAttachments" (
  "id" SERIAL PRIMARY KEY,
  "mail_message_id" INTEGER NOT NULL REFERENCES "MailMessages" ("id") ON DELETE CASCADE,
  "filename" VARCHAR(255) NOT NULL,
  "content_type" VARCHAR(255) NOT NULL,
  "size" INTEGER NOT NULL,
  "content" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "mail_attachments_mail_message_id" ON "MailAttachments" ("mail_message_id");

-- A template now belongs to a fund, or to none as the default for every fund. One per fund and
-- type replaces the old rule of one per name and version.
ALTER TABLE "NotificationTemplates"
  ADD COLUMN IF NOT EXISTS "fund_id" INTEGER REFERENCES "Funds" ("id") ON DELETE CASCADE;

DROP INDEX IF EXISTS "notification_templates_name_version";
CREATE UNIQUE INDEX IF NOT EXISTS "notification_templates_fund_type"
  ON "NotificationTemplates" ("fund_id", "type") WHERE "fund_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "notification_templates_default_type"
  ON "NotificationTemplates" ("type") WHERE "fund_id" IS NULL;
