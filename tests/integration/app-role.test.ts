import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAppRole } from '../../prisma/app-role.js';
import { createDatabaseClient, type DatabaseClient } from '../../src/config/database.js';
import { hasDb, TEST_DATABASE_URL } from '../helpers/integration-env.js';
import { randomWaId } from '../helpers/webhook-fixtures.js';

/** The runtime role must be able to run the app but not alter schema or audit history. */
describe.skipIf(!hasDb)('least-privilege application role', () => {
  const user = 'mm_app_test';
  const password = `pw-${randomUUID()}`;
  let app: DatabaseClient;
  let owner: DatabaseClient;
  let userId: string;

  beforeAll(async () => {
    await applyAppRole(TEST_DATABASE_URL!, user, password);
    await applyAppRole(TEST_DATABASE_URL!, user, password); // idempotent
    const url = new URL(TEST_DATABASE_URL!);
    url.username = user;
    url.password = password;
    app = createDatabaseClient({ url: url.toString(), poolMax: 2 });
    owner = createDatabaseClient({ url: TEST_DATABASE_URL!, poolMax: 2 });
    userId = (await app.user.create({ data: { waId: randomWaId(), phoneNumber: `+${randomWaId()}` } })).id;
  });

  afterAll(async () => {
    await owner.user.deleteMany({ where: { id: userId } });
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('can read and write application data', async () => {
    const t = await app.transaction.create({
      data: {
        userId,
        type: 'EXPENSE',
        amount: '10',
        currency: 'INR',
        transactionDate: new Date('2026-12-26'),
        timezone: 'Asia/Kolkata',
        source: 'TEXT',
      },
    });
    await app.transaction.update({ where: { id: t.id }, data: { description: 'tea' } });
    await app.auditLog.create({
      data: { userId, actor: 'USER', action: 'CREATE', entityType: 'Transaction', entityId: t.id },
    });
    expect(await app.auditLog.count({ where: { userId } })).toBe(1);
  });

  it('cannot delete audit history directly', async () => {
    await expect(app.auditLog.deleteMany({ where: { userId } })).rejects.toThrow();
    await expect(app.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow();
  });

  it('cannot change the schema or read migration history', async () => {
    await expect(app.$executeRawUnsafe('CREATE TABLE mm_evil (id int)')).rejects.toThrow();
    await expect(app.$executeRawUnsafe('DROP TABLE transactions')).rejects.toThrow();
    await expect(app.$executeRawUnsafe('ALTER TABLE users DROP COLUMN status')).rejects.toThrow();
    await expect(app.$queryRawUnsafe('SELECT * FROM _prisma_migrations')).rejects.toThrow();
  });

  it('account deletion still cascades to the audit log (right to erasure)', async () => {
    const u = await app.user.create({ data: { waId: randomWaId(), phoneNumber: `+${randomWaId()}` } });
    await app.auditLog.create({
      data: { userId: u.id, actor: 'SYSTEM', action: 'CREATE', entityType: 'User', entityId: u.id },
    });
    await app.user.delete({ where: { id: u.id } });
    expect(await owner.auditLog.count({ where: { userId: u.id } })).toBe(0);
  });
});
