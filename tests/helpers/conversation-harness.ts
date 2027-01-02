import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContainer, type Container } from '../../src/container.js';
import type { AiProvider } from '../../src/modules/ai/ai.provider.js';
import { MockAiProvider } from '../../src/modules/ai/mock.provider.js';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { MockWhatsAppProvider } from '../../src/modules/whatsapp/mock.provider.js';
import type { InboundMessage, OutboundMessage } from '../../src/modules/whatsapp/whatsapp.types.js';
import { ReportingClient, type RenderedReport } from '../../src/modules/reports/reporting.client.js';
import type { ReportFormat, ReportPayload } from '../../src/modules/reports/report-payload.js';
import { PRIVACY_NOTICE_VERSION } from '../../src/shared/constants/privacy.js';
import { integrationEnv } from './integration-env.js';
import { silentLogger } from './test-logger.js';
import { randomWaId, wamid } from './webhook-fixtures.js';

/** Captures payloads and returns a minimal, well-formed file (Node-side tests). */
export class StubReportingClient extends ReportingClient {
  readonly payloads: ReportPayload[] = [];
  fail: Error | null = null;

  constructor() {
    super('http://stub', 'stub-key-stub-key-stub-key');
  }

  override async health(): Promise<void> {}

  override async render(payload: ReportPayload, format: ReportFormat): Promise<RenderedReport> {
    if (this.fail) throw this.fail;
    this.payloads.push(payload);
    const data = Buffer.from(
      format === 'PDF' ? `%PDF-1.7 stub ${payload.reportId}` : `PK\u0003\u0004 stub ${payload.reportId}`,
    );
    return {
      data,
      sha256: createHash('sha256').update(data).digest('hex'),
      generatorVersion: 'stub',
      checks: [{ name: 'stub', ok: true }],
    };
  }
}

export interface Harness {
  c: Container;
  wa: MockWhatsAppProvider;
  ai: MockAiProvider;
  reporting: StubReportingClient;
  waIds: string[];
  newUser(opts?: { consent?: boolean; name?: string }): Promise<UserRecord>;
  say(user: UserRecord, text: string, opts?: { at?: Date }): Promise<string[]>;
  tap(user: UserRecord, replyId: string): Promise<string[]>;
  sendMedia(
    user: UserRecord,
    kind: 'AUDIO' | 'IMAGE',
    data: Buffer,
    mimeType: string,
    caption?: string,
  ): Promise<string[]>;
  lastReplies: OutboundMessage[];
  buttonIds(): string[];
  close(): Promise<void>;
}

export function bodiesOf(replies: OutboundMessage[]): string[] {
  return replies.map((m) =>
    'body' in m
      ? m.body
      : m.kind === 'document'
        ? `[document ${m.filename}] ${m.caption ?? ''}`
        : `[${m.kind}]`,
  );
}

export async function createHarness(
  envOverrides: Record<string, string> = {},
  opts: { realReporting?: ReportingClient; ai?: AiProvider } = {},
): Promise<Harness> {
  const env = integrationEnv({
    // Per-harness report store in the OS temp dir (works on macOS and the Linux CI runner).
    REPORT_STORAGE_DIR: join(tmpdir(), `mm-reports-${randomUUID()}`),
    ...envOverrides,
  });
  const wa = new MockWhatsAppProvider(silentLogger);
  const ai = new MockAiProvider();
  const reporting = new StubReportingClient();
  const c = createContainer(env, silentLogger, {
    provider: wa,
    ai: opts.ai ?? ai,
    reportingClient: opts.realReporting ?? reporting,
  });
  const waIds: string[] = [];

  const refresh = async (u: UserRecord) =>
    (await c.db.user.findUniqueOrThrow({ where: { id: u.id } })) as UserRecord;

  const deliver = async (
    user: UserRecord,
    msg: Partial<InboundMessage> & Pick<InboundMessage, 'type'>,
  ): Promise<OutboundMessage[]> => {
    const inbound: InboundMessage = {
      waMessageId: wamid(),
      fromWaId: user.waId,
      profileName: undefined,
      timestamp: new Date(),
      text: undefined,
      reply: undefined,
      media: undefined,
      contextWaMessageId: undefined,
      rawType: msg.type.toLowerCase(),
      ...msg,
    };
    const { row } = await c.messages.insertInbound(inbound);
    await c.messages.attachUser(row.id, user.id);
    const fresh = await refresh(user);
    await c.users.touchLastInbound(user.id, inbound.timestamp);
    const out = await c.conversation.handle({
      user: { ...fresh, lastInboundAt: new Date() },
      message: { ...row, userId: user.id },
      isNewUser: false,
    });
    await c.messages.finishInbound(row.id, 'PROCESSED');
    h.lastReplies = out.replies;
    return out.replies;
  };

  const h: Harness = {
    c,
    wa,
    ai,
    reporting,
    waIds,
    lastReplies: [],
    async newUser(opts = {}) {
      const waId = randomWaId();
      waIds.push(waId);
      const { user } = await c.users.findOrRegister(waId, opts.name ?? 'Test User');
      if (opts.consent === false) return user;
      return c.users.acceptConsent(user, PRIVACY_NOTICE_VERSION, null);
    },
    async say(user, text, opts = {}) {
      return bodiesOf(await deliver(user, { type: 'TEXT', text, timestamp: opts.at ?? new Date() }));
    },
    async tap(user, replyId) {
      return bodiesOf(await deliver(user, { type: 'INTERACTIVE', reply: { id: replyId, title: replyId } }));
    },
    async sendMedia(user, kind, data, mimeType, caption) {
      const mediaId = `media-${randomUUID()}`;
      wa.putMedia({
        id: mediaId,
        mimeType,
        sha256: createHash('sha256').update(data).digest('base64'),
        fileSize: data.length,
        data,
      });
      return bodiesOf(
        await deliver(user, {
          type: kind,
          media: {
            id: mediaId,
            mimeType,
            sha256: createHash('sha256').update(data).digest('base64'),
            caption,
          },
        }),
      );
    },
    buttonIds() {
      return h.lastReplies.flatMap((m) => (m.kind === 'buttons' ? m.buttons.map((b) => b.id) : []));
    },
    async close() {
      await c.queues.inbound.obliterate({ force: true }).catch(() => undefined);
      await c.queues.outbound.obliterate({ force: true }).catch(() => undefined);
      await c.queues.reports.obliterate({ force: true }).catch(() => undefined);
      await c.db.whatsAppMessage.deleteMany({ where: { peerWaId: { in: waIds } } });
      await c.db.user.deleteMany({ where: { waId: { in: waIds } } });
      await c.close();
    },
  };
  return h;
}
