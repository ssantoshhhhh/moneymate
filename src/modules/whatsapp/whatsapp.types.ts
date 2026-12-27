/**
 * Provider-neutral WhatsApp message types. Business code only ever sees these;
 * Meta's wire format is confined to meta-cloud.provider.ts / webhook.schema.ts.
 */

export interface ReplyButton {
  /** Opaque id returned in the button reply (max 256 chars). */
  id: string;
  /** Visible label (max 20 chars - enforced by the provider). */
  title: string;
}

export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListSection {
  title: string;
  rows: ListRow[];
}

export type OutboundMessage =
  | { kind: 'text'; body: string; previewUrl?: boolean }
  | { kind: 'buttons'; body: string; buttons: ReplyButton[]; header?: string; footer?: string }
  | {
      kind: 'list';
      body: string;
      buttonLabel: string;
      sections: ListSection[];
      header?: string;
      footer?: string;
    }
  | {
      kind: 'template';
      name: string;
      languageCode: string;
      bodyParameters: string[];
      /** Quick-reply payloads, in button order (returned to us as the reply id). */
      buttonPayloads?: string[];
    }
  | { kind: 'document'; mediaId: string; filename: string; caption?: string };

export type OutboundKind = OutboundMessage['kind'];

export interface SendResult {
  /** Meta message id (wamid.*) - proof the API accepted the message. */
  waMessageId: string;
}

export interface MediaInfo {
  id: string;
  mimeType: string;
  sha256: string | undefined;
  fileSize: number | undefined;
}

export interface DownloadedMedia extends MediaInfo {
  data: Buffer;
}

/** Normalised inbound message (output of the webhook parser). */
export interface InboundMessage {
  waMessageId: string;
  fromWaId: string;
  profileName: string | undefined;
  timestamp: Date;
  type: 'TEXT' | 'INTERACTIVE' | 'AUDIO' | 'IMAGE' | 'DOCUMENT' | 'REACTION' | 'UNSUPPORTED';
  text: string | undefined;
  /** Interactive button / list reply, or template quick-reply payload. */
  reply: { id: string; title: string } | undefined;
  media:
    | { id: string; mimeType: string | undefined; sha256: string | undefined; caption: string | undefined }
    | undefined;
  contextWaMessageId: string | undefined;
  /** Original Meta type string, e.g. "sticker" for UNSUPPORTED. */
  rawType: string;
}

export type DeliveryStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

/** Normalised status update for a message we sent. */
export interface StatusUpdate {
  waMessageId: string;
  recipientWaId: string;
  status: DeliveryStatus;
  timestamp: Date;
  errorCode: string | undefined;
  errorMessage: string | undefined;
}
