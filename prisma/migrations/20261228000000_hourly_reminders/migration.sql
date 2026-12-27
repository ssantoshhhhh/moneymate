-- Hourly "log your expenses" reminders (opt-in, per user, within local waking hours).
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'EXPENSE_REMINDER';

ALTER TABLE "notification_preferences"
  ADD COLUMN "hourly_reminder_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hourly_reminder_start_hour" INTEGER NOT NULL DEFAULT 9,
  ADD COLUMN "hourly_reminder_end_hour" INTEGER NOT NULL DEFAULT 21;

-- Local hours 0-23, inclusive, same day (no overnight ranges).
ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notification_preferences_hourly_hours_check" CHECK (
    "hourly_reminder_start_hour" BETWEEN 0 AND 23
    AND "hourly_reminder_end_hour" BETWEEN 0 AND 23
    AND "hourly_reminder_start_hour" <= "hourly_reminder_end_hour"
  );
