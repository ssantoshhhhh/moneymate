import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseClient, type DatabaseClient } from '../../src/config/database.js';
import { UserService } from '../../src/modules/users/user.service.js';
import { MessageRepository } from '../../src/modules/whatsapp/message.repository.js';
import type { InboundMessage } from '../../src/modules/whatsapp/whatsapp.types.js';
import { PRIVACY_NOTICE_VERSION } from '../../src/shared/constants/privacy.js';
import { hasDb, TEST_DATABASE_URL } from '../helpers/integration-env.js';
import { randomWaId, wamid } from '../helpers/webhook-fixtures.js';

describe.skipIf(!hasDb)('WhatsApp persistence (PostgreSQL)', () => {
  let db: DatabaseClient;
  let repo: MessageRepository;
  let users: UserService;
  const waIds: string[] = [];

  const newWaId = () => {
    const id = randomWaId();
    waIds.push(id);
    return id;
  };

  const inbound = (from: string, overrides: Partial<InboundMessage> = {}): InboundMessage => ({
    waMessageId: wamid(),
    fromWaId: from,
    profileName: 'Ravi',
    timestamp: new Date(),
    type: 'TEXT',
    text: 'hello',
    reply: undefined,
    media: undefined,
    contextWaMessageId: undefined,
    rawType: 'text',
    ...overrides,
  });

  beforeAll(() => {
    db = createDatabaseClient({ url: TEST_DATABASE_URL!, poolMax: 4 });
    repo = new MessageRepository(db);
    users = new UserService(db, { currency: 'INR', timezone: 'Asia/Kolkata' });
  });

  afterAll(async () => {
    await db.whatsAppMessage.deleteMany({ where: { peerWaId: { in: waIds } } });
    await db.user.deleteMany({ where: { waId: { in: waIds } } });
    await db.$disconnect();
  });

  describe('MessageRepository', () => {
    it('inserts an inbound message once; redelivery returns the existing row', async () => {
      const msg = inbound(newWaId());
      const first = await repo.insertInbound(msg);
      const again = await repo.insertInbound(msg);
      expect(first.created).toBe(true);
      expect(again.created).toBe(false);
      expect(again.row.id).toBe(first.row.id);
      expect(await db.whatsAppMessage.count({ where: { waMessageId: msg.waMessageId } })).toBe(1);
    });

    it('stores reply ids and profile name in metadata (not financial data)', async () => {
      const { row } = await repo.insertInbound(
        inbound(newWaId(), {
          type: 'INTERACTIVE',
          text: undefined,
          reply: { id: 'consent:accept', title: 'I agree' },
          rawType: 'interactive',
        }),
      );
      expect(row.metadata).toEqual({
        rawType: 'interactive',
        replyId: 'consent:accept',
        replyTitle: 'I agree',
        profileName: 'Ravi',
      });
    });

    it('claims RECEIVED and stalled PROCESSING rows, but not finished ones', async () => {
      const { row } = await repo.insertInbound(inbound(newWaId()));
      expect(await repo.claimInbound(row.id)).toBe(true);
      expect(await repo.claimInbound(row.id)).toBe(true); // retry after a crash
      await repo.finishInbound(row.id, 'PROCESSED');
      expect(await repo.claimInbound(row.id)).toBe(false);
    });

    it('detects older unprocessed messages from the same sender (ordering)', async () => {
      const from = newWaId();
      const t = Date.now();
      const older = await repo.insertInbound(inbound(from, { timestamp: new Date(t - 2000) }));
      const newer = await repo.insertInbound(inbound(from, { timestamp: new Date(t) }));
      const other = await repo.insertInbound(inbound(newWaId(), { timestamp: new Date(t - 5000) }));
      expect(await repo.hasEarlierPending(newer.row, 120_000)).toBe(true);
      expect(await repo.hasEarlierPending(older.row, 120_000)).toBe(false);
      await repo.finishInbound(older.row.id, 'PROCESSED');
      expect(await repo.hasEarlierPending(newer.row, 120_000)).toBe(false);
      expect(other.row.peerWaId).not.toBe(from);
    });

    it('moves outbound status forward only, and records failures', async () => {
      const to = newWaId();
      const row = await repo.createOutbound({ userId: null, to, message: { kind: 'text', body: 'hi' } });
      const id = wamid();
      expect(
        await repo.applyStatus({
          waMessageId: id,
          recipientWaId: to,
          status: 'SENT',
          timestamp: new Date(),
          errorCode: undefined,
          errorMessage: undefined,
        }),
      ).toBe('not_found');

      await repo.markOutboundAccepted(row.id, id);
      const st = (status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED', errorCode?: string) =>
        repo.applyStatus({
          waMessageId: id,
          recipientWaId: to,
          status,
          timestamp: new Date(),
          errorCode,
          errorMessage: errorCode && 'oops',
        });

      expect(await st('DELIVERED')).toBe('updated');
      expect(await st('SENT')).toBe('stale'); // out-of-order webhook
      expect((await repo.findById(row.id))!.status).toBe('DELIVERED');
      expect(await st('READ')).toBe('updated');
      expect(await st('FAILED', '131026')).toBe('updated');
      const final = (await repo.findById(row.id))!;
      expect(final).toMatchObject({ status: 'FAILED', errorCode: '131026' });
      expect(await st('DELIVERED')).toBe('stale');
    });

    it('rejects a malformed peer wa_id at the database level', async () => {
      await expect(
        db.whatsAppMessage.create({
          data: { peerWaId: '+91 999', direction: 'INBOUND', type: 'TEXT', status: 'RECEIVED' },
        }),
      ).rejects.toThrow();
    });
  });

  describe('UserService', () => {
    it('registers a new user with defaults, notification preferences and an audit row', async () => {
      const waId = newWaId();
      const { user, created } = await users.findOrRegister(waId, 'Ravi Kumar');
      expect(created).toBe(true);
      expect(user).toMatchObject({
        waId,
        phoneNumber: `+${waId}`,
        fullName: 'Ravi Kumar',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        status: 'ACTIVE',
      });
      expect(await db.notificationPreference.count({ where: { userId: user.id } })).toBe(1);
      expect(
        await db.auditLog.count({ where: { userId: user.id, action: 'CREATE', entityType: 'User' } }),
      ).toBe(1);

      const again = await users.findOrRegister(waId, 'Someone Else');
      expect(again).toMatchObject({ created: false, user: { id: user.id, fullName: 'Ravi Kumar' } });
    });

    it('is race-safe: concurrent first messages create exactly one user', async () => {
      const waId = newWaId();
      const results = await Promise.all(Array.from({ length: 5 }, () => users.findOrRegister(waId, 'R')));
      expect(new Set(results.map((r) => r.user.id)).size).toBe(1);
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(await db.user.count({ where: { waId } })).toBe(1);
    });

    it('rejects an invalid WhatsApp id', async () => {
      await expect(users.findOrRegister('+91abc', undefined)).rejects.toThrow(/invalid WhatsApp id/);
    });

    it('records consent with an audit trail', async () => {
      const { user } = await users.findOrRegister(newWaId(), undefined);
      expect(users.hasConsented(user, PRIVACY_NOTICE_VERSION)).toBe(false);
      const updated = await users.acceptConsent(user, PRIVACY_NOTICE_VERSION, null);
      expect(users.hasConsented(updated, PRIVACY_NOTICE_VERSION)).toBe(true);
      expect(users.hasConsented(updated, 'future-version')).toBe(false);
      expect(await db.auditLog.count({ where: { userId: user.id, actor: 'USER', action: 'UPDATE' } })).toBe(
        1,
      );
    });

    it('only moves last_inbound_at forward', async () => {
      const { user } = await users.findOrRegister(newWaId(), undefined);
      const t1 = new Date('2026-12-27T10:00:00Z');
      await users.touchLastInbound(user.id, t1);
      await users.touchLastInbound(user.id, new Date('2026-12-27T09:00:00Z'));
      expect((await users.findByWaId(user.waId))!.lastInboundAt!.toISOString()).toBe(t1.toISOString());
    });
  });
});
