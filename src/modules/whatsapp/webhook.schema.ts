import { z } from 'zod';
import type { DeliveryStatus, InboundMessage, StatusUpdate } from './whatsapp.types.js';

/**
 * Zod schemas for the subset of the Meta webhook payload we consume.
 * Objects are non-strict (unknown keys are ignored) so new Meta fields never
 * break ingestion. Each message/status is validated individually: one
 * malformed item is skipped without dropping its siblings.
 */

const WA_ID = /^[1-9][0-9]{6,14}$/;
const unixSeconds = z.string().regex(/^\d{1,12}$/);

const mediaSchema = z.object({
  id: z.string().min(1),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  caption: z.string().optional(),
});

const messageSchema = z.object({
  from: z.string().regex(WA_ID),
  id: z.string().min(1).max(256),
  timestamp: unixSeconds,
  type: z.string().min(1),
  text: z.object({ body: z.string() }).optional(),
  interactive: z
    .object({
      type: z.string(),
      button_reply: z.object({ id: z.string(), title: z.string() }).optional(),
      list_reply: z.object({ id: z.string(), title: z.string() }).optional(),
    })
    .optional(),
  button: z.object({ payload: z.string().optional(), text: z.string().optional() }).optional(),
  audio: mediaSchema.optional(),
  image: mediaSchema.optional(),
  document: mediaSchema.extend({ filename: z.string().optional() }).optional(),
  context: z.object({ id: z.string().optional() }).optional(),
});

const statusSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  timestamp: unixSeconds,
  recipient_id: z.string(),
  errors: z
    .array(z.object({ code: z.union([z.number(), z.string()]).optional(), title: z.string().optional() }))
    .optional(),
});

const valueSchema = z.object({
  messaging_product: z.string().optional(),
  metadata: z.object({ phone_number_id: z.string() }).optional(),
  contacts: z
    .array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string() }).optional() }))
    .optional(),
  messages: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
});

export const webhookEnvelopeSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});

export interface ParsedWebhook {
  messages: InboundMessage[];
  statuses: StatusUpdate[];
  /** Items skipped because they failed validation or targeted another number. */
  skipped: {
    reason: 'invalid_message' | 'invalid_status' | 'foreign_phone_number' | 'unsupported_field';
    count: number;
  }[];
}

const STATUS_MAP: Record<string, DeliveryStatus> = {
  sent: 'SENT',
  delivered: 'DELIVERED',
  read: 'READ',
  failed: 'FAILED',
};

/**
 * Parse a verified webhook body.
 * @param expectedPhoneNumberId when set, changes for other numbers are skipped.
 * @returns null if the body is not a WhatsApp Business webhook at all.
 */
export function parseWebhook(body: unknown, expectedPhoneNumberId?: string): ParsedWebhook | null {
  const envelope = webhookEnvelopeSchema.safeParse(body);
  if (!envelope.success || envelope.data.object !== 'whatsapp_business_account') return null;

  const result: ParsedWebhook = { messages: [], statuses: [], skipped: [] };
  const skip = (reason: ParsedWebhook['skipped'][number]['reason']) => {
    const existing = result.skipped.find((s) => s.reason === reason);
    if (existing) existing.count += 1;
    else result.skipped.push({ reason, count: 1 });
  };

  for (const entry of envelope.data.entry) {
    for (const change of entry.changes) {
      if (change.field !== 'messages') {
        skip('unsupported_field');
        continue;
      }
      const value = valueSchema.safeParse(change.value);
      if (!value.success) {
        skip('invalid_message');
        continue;
      }
      const v = value.data;
      if (expectedPhoneNumberId && v.metadata?.phone_number_id !== expectedPhoneNumberId) {
        skip('foreign_phone_number');
        continue;
      }

      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));

      for (const raw of v.messages ?? []) {
        const m = messageSchema.safeParse(raw);
        if (!m.success) {
          skip('invalid_message');
          continue;
        }
        result.messages.push(normaliseMessage(m.data, names.get(m.data.from)));
      }

      for (const raw of v.statuses ?? []) {
        const s = statusSchema.safeParse(raw);
        const mapped = s.success ? STATUS_MAP[s.data.status] : undefined;
        if (!s.success || !mapped) {
          skip('invalid_status');
          continue;
        }
        const err = s.data.errors?.[0];
        result.statuses.push({
          waMessageId: s.data.id,
          recipientWaId: s.data.recipient_id,
          status: mapped,
          timestamp: fromUnix(s.data.timestamp),
          errorCode: err?.code !== undefined ? String(err.code) : undefined,
          errorMessage: err?.title,
        });
      }
    }
  }
  return result;
}

function normaliseMessage(m: z.infer<typeof messageSchema>, profileName: string | undefined): InboundMessage {
  const base = {
    waMessageId: m.id,
    fromWaId: m.from,
    profileName: profileName?.trim() ? profileName.trim().slice(0, 100) : undefined,
    timestamp: fromUnix(m.timestamp),
    contextWaMessageId: m.context?.id,
    rawType: m.type,
    text: undefined,
    reply: undefined,
    media: undefined,
  } satisfies Partial<InboundMessage>;

  switch (m.type) {
    case 'text':
      return { ...base, type: 'TEXT', text: m.text?.body };
    case 'interactive': {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      return { ...base, type: 'INTERACTIVE', reply: r ? { id: r.id, title: r.title } : undefined };
    }
    case 'button': // quick-reply button on a template message
      return {
        ...base,
        type: 'INTERACTIVE',
        reply: m.button?.payload ? { id: m.button.payload, title: m.button.text ?? '' } : undefined,
      };
    case 'audio':
      return { ...base, type: 'AUDIO', media: m.audio && toMedia(m.audio) };
    case 'image':
      return { ...base, type: 'IMAGE', media: m.image && toMedia(m.image) };
    case 'document':
      return { ...base, type: 'DOCUMENT', media: m.document && toMedia(m.document) };
    case 'reaction':
      return { ...base, type: 'REACTION' };
    default:
      return { ...base, type: 'UNSUPPORTED' };
  }
}

function toMedia(m: z.infer<typeof mediaSchema>): NonNullable<InboundMessage['media']> {
  return { id: m.id, mimeType: m.mime_type, sha256: m.sha256, caption: m.caption };
}

function fromUnix(seconds: string): Date {
  return new Date(Number(seconds) * 1000);
}
