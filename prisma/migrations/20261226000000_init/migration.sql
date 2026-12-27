-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'BLOCKED', 'DELETION_REQUESTED');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CASH', 'BANK', 'SAVINGS', 'CREDIT_CARD', 'WALLET', 'OTHER');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('INCOME', 'EXPENSE', 'REFUND', 'TRANSFER');

-- CreateEnum
CREATE TYPE "TransferDirection" AS ENUM ('OUT', 'IN');

-- CreateEnum
CREATE TYPE "CategoryKind" AS ENUM ('INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "TransactionSource" AS ENUM ('TEXT', 'VOICE', 'RECEIPT', 'COMMAND', 'RECURRING', 'IMPORT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'UPI', 'DEBIT_CARD', 'CREDIT_CARD', 'NET_BANKING', 'BANK_TRANSFER', 'WALLET', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "BudgetPeriod" AS ENUM ('MONTHLY');

-- CreateEnum
CREATE TYPE "RecurrenceFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "RecurringStatus" AS ENUM ('ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RecurringMode" AS ENUM ('REMIND', 'AUTO');

-- CreateEnum
CREATE TYPE "GoalStatus" AS ENUM ('ACTIVE', 'ACHIEVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "MessageType" AS ENUM ('TEXT', 'INTERACTIVE', 'AUDIO', 'IMAGE', 'DOCUMENT', 'TEMPLATE', 'REACTION', 'UNSUPPORTED');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'PROCESSED', 'IGNORED', 'QUEUED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- CreateEnum
CREATE TYPE "AuditActor" AS ENUM ('USER', 'SYSTEM', 'SCHEDULER');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'RESTORE', 'EXPORT', 'ACCOUNT_DELETION');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ReportScope" AS ENUM ('FULL', 'CATEGORY', 'INCOME_ONLY', 'EXPENSE_ONLY');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('XLSX', 'PDF');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('PENDING', 'GENERATING', 'GENERATED', 'UPLOADED', 'SENT', 'DELIVERED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('DAILY_SUMMARY', 'MONTHLY_SUMMARY', 'BUDGET_ALERT', 'RECURRING_REMINDER', 'GOAL_MILESTONE');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "ConversationStateKind" AS ENUM ('AWAITING_CONFIRMATION', 'AWAITING_CLARIFICATION');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "wa_id" TEXT NOT NULL,
    "phone_number" TEXT NOT NULL,
    "full_name" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "locale" TEXT NOT NULL DEFAULT 'en-IN',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "consent_version" TEXT,
    "consent_accepted_at" TIMESTAMPTZ(6),
    "last_inbound_at" TIMESTAMPTZ(6),
    "deletion_requested_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "opening_balance" DECIMAL(19,4),
    "opening_balance_date" DATE,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "name" TEXT NOT NULL,
    "kind" "CategoryKind" NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "account_id" UUID,
    "category_id" UUID,
    "type" "TransactionType" NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "description" TEXT,
    "merchant" TEXT,
    "payment_method" "PaymentMethod",
    "transaction_date" DATE NOT NULL,
    "transaction_time" TIME(0),
    "timezone" TEXT NOT NULL,
    "source" "TransactionSource" NOT NULL,
    "source_message_id" UUID,
    "source_index" INTEGER,
    "transfer_group_id" UUID,
    "transfer_direction" "TransferDirection",
    "refund_of_id" UUID,
    "recurring_id" UUID,
    "recurrence_date" DATE,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budgets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "category_id" UUID,
    "period" "BudgetPeriod" NOT NULL DEFAULT 'MONTHLY',
    "amount" DECIMAL(19,4) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "account_id" UUID,
    "category_id" UUID,
    "type" "TransactionType" NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "description" TEXT NOT NULL,
    "merchant" TEXT,
    "payment_method" "PaymentMethod",
    "frequency" "RecurrenceFrequency" NOT NULL,
    "interval" INTEGER NOT NULL DEFAULT 1,
    "anchor_day" INTEGER,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "next_run_date" DATE,
    "last_run_date" DATE,
    "mode" "RecurringMode" NOT NULL DEFAULT 'REMIND',
    "remind_days_before" INTEGER NOT NULL DEFAULT 1,
    "status" "RecurringStatus" NOT NULL DEFAULT 'ACTIVE',
    "timezone" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "recurring_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "savings_goals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "target_amount" DECIMAL(19,4) NOT NULL,
    "current_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "target_date" DATE,
    "status" "GoalStatus" NOT NULL DEFAULT 'ACTIVE',
    "last_milestone_pct" INTEGER NOT NULL DEFAULT 0,
    "achieved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "savings_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "savings_goal_contributions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "goal_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "note" TEXT,
    "contributed_on" DATE NOT NULL,
    "source_message_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "savings_goal_contributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "daily_summary_enabled" BOOLEAN NOT NULL DEFAULT false,
    "daily_summary_time" TEXT NOT NULL DEFAULT '21:00',
    "monthly_summary_enabled" BOOLEAN NOT NULL DEFAULT true,
    "budget_alerts_enabled" BOOLEAN NOT NULL DEFAULT true,
    "recurring_reminders_enabled" BOOLEAN NOT NULL DEFAULT true,
    "goal_updates_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "outbound_message_id" UUID,
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "wa_message_id" TEXT,
    "direction" "MessageDirection" NOT NULL,
    "type" "MessageType" NOT NULL,
    "status" "MessageStatus" NOT NULL,
    "text_content" TEXT,
    "media_id" TEXT,
    "media_mime_type" TEXT,
    "media_sha256" TEXT,
    "context_wa_message_id" TEXT,
    "error_code" TEXT,
    "error_message" TEXT,
    "wa_timestamp" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_states" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" "ConversationStateKind" NOT NULL,
    "intent" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "payload_version" INTEGER NOT NULL DEFAULT 1,
    "prompt_message_id" UUID,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "conversation_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "actor" "AuditActor" NOT NULL,
    "action" "AuditAction" NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "source_message_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generated_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "type" "ReportType" NOT NULL,
    "scope" "ReportScope" NOT NULL DEFAULT 'FULL',
    "format" "ReportFormat" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "filters" JSONB,
    "timezone" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "file_name" TEXT NOT NULL,
    "storage_key" TEXT,
    "file_size_bytes" INTEGER,
    "file_sha256" TEXT,
    "data_version" TEXT NOT NULL,
    "summary" JSONB,
    "generator_version" TEXT,
    "status" "ReportStatus" NOT NULL DEFAULT 'PENDING',
    "whatsapp_media_id" TEXT,
    "outbound_message_id" UUID,
    "error_message" TEXT,
    "generated_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "generated_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_wa_id_key" ON "users"("wa_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_number_key" ON "users"("phone_number");

-- CreateIndex
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_user_id_name_key" ON "accounts"("user_id", "name");

-- CreateIndex
CREATE INDEX "categories_user_id_idx" ON "categories"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "categories_user_id_kind_name_key" ON "categories"("user_id", "kind", "name");

-- CreateIndex
CREATE INDEX "transactions_user_id_transaction_date_idx" ON "transactions"("user_id", "transaction_date");

-- CreateIndex
CREATE INDEX "transactions_user_id_type_transaction_date_idx" ON "transactions"("user_id", "type", "transaction_date");

-- CreateIndex
CREATE INDEX "transactions_user_id_category_id_transaction_date_idx" ON "transactions"("user_id", "category_id", "transaction_date");

-- CreateIndex
CREATE INDEX "transactions_user_id_account_id_idx" ON "transactions"("user_id", "account_id");

-- CreateIndex
CREATE INDEX "transactions_user_id_created_at_idx" ON "transactions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "transactions_transfer_group_id_idx" ON "transactions"("transfer_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_source_message_id_source_index_key" ON "transactions"("source_message_id", "source_index");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_recurring_id_recurrence_date_key" ON "transactions"("recurring_id", "recurrence_date");

-- CreateIndex
CREATE INDEX "budgets_user_id_effective_from_idx" ON "budgets"("user_id", "effective_from");

-- CreateIndex
CREATE INDEX "recurring_transactions_user_id_idx" ON "recurring_transactions"("user_id");

-- CreateIndex
CREATE INDEX "recurring_transactions_status_next_run_date_idx" ON "recurring_transactions"("status", "next_run_date");

-- CreateIndex
CREATE UNIQUE INDEX "savings_goals_user_id_name_key" ON "savings_goals"("user_id", "name");

-- CreateIndex
CREATE INDEX "savings_goal_contributions_goal_id_idx" ON "savings_goal_contributions"("goal_id");

-- CreateIndex
CREATE INDEX "savings_goal_contributions_user_id_idx" ON "savings_goal_contributions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_user_id_key" ON "notification_preferences"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_logs_dedupe_key_key" ON "notification_logs"("dedupe_key");

-- CreateIndex
CREATE INDEX "notification_logs_user_id_type_idx" ON "notification_logs"("user_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_messages_wa_message_id_key" ON "whatsapp_messages"("wa_message_id");

-- CreateIndex
CREATE INDEX "whatsapp_messages_user_id_created_at_idx" ON "whatsapp_messages"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "whatsapp_messages_user_id_media_sha256_idx" ON "whatsapp_messages"("user_id", "media_sha256");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_states_user_id_key" ON "conversation_states"("user_id");

-- CreateIndex
CREATE INDEX "conversation_states_expires_at_idx" ON "conversation_states"("expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_user_id_created_at_idx" ON "audit_logs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "generated_reports_user_id_created_at_idx" ON "generated_reports"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "generated_reports_user_id_type_start_date_end_date_idx" ON "generated_reports"("user_id", "type", "start_date", "end_date");

-- CreateIndex
CREATE INDEX "generated_reports_expires_at_idx" ON "generated_reports"("expires_at");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_source_message_id_fkey" FOREIGN KEY ("source_message_id") REFERENCES "whatsapp_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_refund_of_id_fkey" FOREIGN KEY ("refund_of_id") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_id_fkey" FOREIGN KEY ("recurring_id") REFERENCES "recurring_transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_transactions" ADD CONSTRAINT "recurring_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_transactions" ADD CONSTRAINT "recurring_transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_transactions" ADD CONSTRAINT "recurring_transactions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "savings_goal_contributions" ADD CONSTRAINT "savings_goal_contributions_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "savings_goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "savings_goal_contributions" ADD CONSTRAINT "savings_goal_contributions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_states" ADD CONSTRAINT "conversation_states_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_reports" ADD CONSTRAINT "generated_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written constraints (not expressible in Prisma schema language).
-- Keep in sync with docs/DATABASE.md -> "Database-level invariants".
-- =============================================================================

-- ---- Money must be positive / well-formed --------------------------------------
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "transactions_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  -- A TRANSFER always has a group id + direction; nothing else may have them.
  ADD CONSTRAINT "transactions_transfer_shape" CHECK (
    ("type" = 'TRANSFER' AND "transfer_group_id" IS NOT NULL AND "transfer_direction" IS NOT NULL)
    OR ("type" <> 'TRANSFER' AND "transfer_group_id" IS NULL AND "transfer_direction" IS NULL)
  ),
  -- Only refunds may point at the transaction they refund.
  ADD CONSTRAINT "transactions_refund_link" CHECK ("refund_of_id" IS NULL OR "type" = 'REFUND'),
  ADD CONSTRAINT "transactions_source_index_nonneg" CHECK ("source_index" IS NULL OR "source_index" >= 0);

-- At most one OUT leg and one IN leg per transfer group.
CREATE UNIQUE INDEX "transactions_transfer_leg_key"
  ON "transactions"("transfer_group_id", "transfer_direction")
  WHERE "transfer_group_id" IS NOT NULL;

ALTER TABLE "accounts"
  ADD CONSTRAINT "accounts_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "accounts_opening_balance_pair" CHECK (
    ("opening_balance" IS NULL) = ("opening_balance_date" IS NULL)
  );

-- Only one default account per user.
CREATE UNIQUE INDEX "accounts_one_default_per_user"
  ON "accounts"("user_id") WHERE "is_default" = true;

ALTER TABLE "users"
  ADD CONSTRAINT "users_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "users_phone_e164" CHECK ("phone_number" ~ '^\+[1-9][0-9]{6,14}$');

ALTER TABLE "budgets"
  ADD CONSTRAINT "budgets_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "budgets_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "budgets_effective_range" CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from");

-- Only one *open* budget per (user, category-or-overall, period).
CREATE UNIQUE INDEX "budgets_one_open_per_category"
  ON "budgets"("user_id", COALESCE("category_id", '00000000-0000-0000-0000-000000000000'::uuid), "period")
  WHERE "effective_to" IS NULL;

ALTER TABLE "recurring_transactions"
  ADD CONSTRAINT "recurring_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "recurring_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "recurring_interval_positive" CHECK ("interval" >= 1),
  ADD CONSTRAINT "recurring_date_range" CHECK ("end_date" IS NULL OR "end_date" >= "start_date"),
  ADD CONSTRAINT "recurring_remind_nonneg" CHECK ("remind_days_before" >= 0),
  ADD CONSTRAINT "recurring_anchor_day" CHECK (
    "anchor_day" IS NULL
    OR ("frequency" = 'WEEKLY' AND "anchor_day" BETWEEN 0 AND 6)
    OR ("frequency" = 'MONTHLY' AND "anchor_day" BETWEEN 1 AND 31)
  ),
  -- Transfers are not schedulable in v1 (see docs/DECISIONS.md).
  ADD CONSTRAINT "recurring_type_allowed" CHECK ("type" IN ('INCOME', 'EXPENSE'));

ALTER TABLE "savings_goals"
  ADD CONSTRAINT "goals_target_positive" CHECK ("target_amount" > 0),
  ADD CONSTRAINT "goals_currency_iso" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "goals_milestone_range" CHECK ("last_milestone_pct" BETWEEN 0 AND 100);

ALTER TABLE "savings_goal_contributions"
  ADD CONSTRAINT "goal_contribution_nonzero" CHECK ("amount" <> 0);

ALTER TABLE "generated_reports"
  ADD CONSTRAINT "reports_date_range" CHECK ("end_date" >= "start_date");

ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notif_daily_time_format" CHECK ("daily_summary_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- ---- Category uniqueness ---------------------------------------------------------
-- System categories (user_id IS NULL): unique per kind, case-insensitive.
CREATE UNIQUE INDEX "categories_system_kind_name_key"
  ON "categories"("kind", lower("name")) WHERE "user_id" IS NULL;
-- Custom categories: case-insensitive uniqueness per user and kind.
CREATE UNIQUE INDEX "categories_user_kind_lower_name_key"
  ON "categories"("user_id", "kind", lower("name")) WHERE "user_id" IS NOT NULL;
ALTER TABLE "categories"
  ADD CONSTRAINT "categories_system_shape" CHECK ("is_system" = ("user_id" IS NULL));

-- ---- Cross-user isolation (defence in depth) ---------------------------------------
-- The service layer always scopes by user_id; these triggers guarantee that a
-- row can never reference another user's account / category / transaction /
-- schedule / goal even if application code has a bug.

CREATE OR REPLACE FUNCTION mm_assert_transaction_integrity() RETURNS trigger AS $$
DECLARE
  cat_kind "CategoryKind";
BEGIN
  IF NEW.account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = NEW.account_id AND a.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'account % does not belong to user', NEW.account_id USING ERRCODE = '23514';
  END IF;

  IF NEW.category_id IS NOT NULL THEN
    SELECT c.kind INTO cat_kind FROM categories c
      WHERE c.id = NEW.category_id AND (c.user_id = NEW.user_id OR c.user_id IS NULL);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'category % is not visible to user', NEW.category_id USING ERRCODE = '23514';
    END IF;
    IF NEW.type = 'TRANSFER'
       OR (NEW.type = 'INCOME' AND cat_kind <> 'INCOME')
       OR (NEW.type IN ('EXPENSE', 'REFUND') AND cat_kind <> 'EXPENSE') THEN
      RAISE EXCEPTION 'category kind % incompatible with transaction type %', cat_kind, NEW.type
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.refund_of_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM transactions t
      WHERE t.id = NEW.refund_of_id AND t.user_id = NEW.user_id AND t.type = 'EXPENSE'
  ) THEN
    RAISE EXCEPTION 'refund_of % must be an EXPENSE of the same user', NEW.refund_of_id USING ERRCODE = '23514';
  END IF;

  IF NEW.recurring_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM recurring_transactions r WHERE r.id = NEW.recurring_id AND r.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'recurring % does not belong to user', NEW.recurring_id USING ERRCODE = '23514';
  END IF;

  IF NEW.source_message_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM whatsapp_messages m WHERE m.id = NEW.source_message_id AND m.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'source message % does not belong to user', NEW.source_message_id USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "transactions_integrity"
  BEFORE INSERT OR UPDATE OF user_id, account_id, category_id, type, refund_of_id, recurring_id, source_message_id
  ON "transactions" FOR EACH ROW EXECUTE FUNCTION mm_assert_transaction_integrity();

-- One function per table: PL/pgSQL cannot reference NEW.<col> for a column the
-- table does not have, even behind a TG_TABLE_NAME guard.
CREATE OR REPLACE FUNCTION mm_assert_category_visible(p_category_id uuid, p_user_id uuid) RETURNS void AS $$
BEGIN
  IF p_category_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM categories c
      WHERE c.id = p_category_id AND (c.user_id = p_user_id OR c.user_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'category % is not visible to user', p_category_id USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION mm_assert_budget_refs() RETURNS trigger AS $$
BEGIN
  PERFORM mm_assert_category_visible(NEW.category_id, NEW.user_id);
  IF NEW.category_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM categories c WHERE c.id = NEW.category_id AND c.kind <> 'EXPENSE'
  ) THEN
    RAISE EXCEPTION 'budgets can only target expense categories' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION mm_assert_recurring_refs() RETURNS trigger AS $$
BEGIN
  PERFORM mm_assert_category_visible(NEW.category_id, NEW.user_id);
  IF NEW.account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = NEW.account_id AND a.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'account % does not belong to user', NEW.account_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION mm_assert_contribution_refs() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM savings_goals g WHERE g.id = NEW.goal_id AND g.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'goal % does not belong to user', NEW.goal_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "budgets_owned_refs" BEFORE INSERT OR UPDATE ON "budgets"
  FOR EACH ROW EXECUTE FUNCTION mm_assert_budget_refs();
CREATE TRIGGER "recurring_owned_refs" BEFORE INSERT OR UPDATE ON "recurring_transactions"
  FOR EACH ROW EXECUTE FUNCTION mm_assert_recurring_refs();
CREATE TRIGGER "goal_contributions_owned_refs" BEFORE INSERT OR UPDATE ON "savings_goal_contributions"
  FOR EACH ROW EXECUTE FUNCTION mm_assert_contribution_refs();

-- ---- Audit log is append-only -------------------------------------------------------
CREATE OR REPLACE FUNCTION mm_audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

-- UPDATE is blocked. DELETE is only allowed via the user-cascade (account
-- deletion / right to erasure), which runs as a cascaded delete from "users".
CREATE TRIGGER "audit_logs_no_update" BEFORE UPDATE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION mm_audit_log_immutable();
