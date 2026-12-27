-- Phase 2: counterparty WhatsApp id + non-financial metadata on messages.
-- NOT NULL without default is safe: no production data exists before Phase 2.

-- AlterTable
ALTER TABLE "whatsapp_messages" ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "peer_wa_id" TEXT NOT NULL;

-- CreateIndex
CREATE INDEX "whatsapp_messages_peer_wa_id_direction_status_wa_timestamp_idx" ON "whatsapp_messages"("peer_wa_id", "direction", "status", "wa_timestamp");

-- CreateIndex
CREATE INDEX "whatsapp_messages_direction_status_created_at_idx" ON "whatsapp_messages"("direction", "status", "created_at");


-- wa_id is digits only (country code + number, no '+').
ALTER TABLE "whatsapp_messages"
  ADD CONSTRAINT "whatsapp_messages_peer_wa_id_digits" CHECK ("peer_wa_id" ~ '^[1-9][0-9]{6,14}$');
