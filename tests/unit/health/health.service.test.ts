import { describe, expect, it } from 'vitest';
import { HealthService } from '../../../src/modules/health/health.service.js';

const ok = async () => {};
const fail = async () => {
  throw new Error('connect ECONNREFUSED postgresql://user:secret@db:5432');
};

describe('HealthService', () => {
  it('reports liveness with uptime and version', () => {
    let now = 1_000_000;
    const svc = new HealthService([], '1.2.3', () => now);
    now += 5_500;
    expect(svc.liveness()).toEqual({ status: 'ok', uptimeSeconds: 5, version: '1.2.3' });
  });

  it('is ok when all dependencies are up', async () => {
    const svc = new HealthService([{ name: 'database', check: ok }], 'x');
    const report = await svc.readiness();
    expect(report.status).toBe('ok');
    expect(report.dependencies[0]).toMatchObject({ name: 'database', status: 'up', critical: true });
  });

  it('is unavailable when a critical dependency is down', async () => {
    const svc = new HealthService([{ name: 'database', check: fail }], 'x');
    expect((await svc.readiness()).status).toBe('unavailable');
  });

  it('is degraded when only a non-critical dependency is down', async () => {
    const svc = new HealthService(
      [
        { name: 'database', check: ok },
        { name: 'reporting', check: fail, critical: false },
      ],
      'x',
    );
    expect((await svc.readiness()).status).toBe('degraded');
  });

  it('times out slow checks', async () => {
    const svc = new HealthService([{ name: 'slow', check: () => new Promise(() => {}), timeoutMs: 20 }], 'x');
    const report = await svc.readiness();
    expect(report.dependencies[0]).toMatchObject({ status: 'down', error: 'timed out after 20ms' });
  });

  it('never leaks dependency error details (e.g. connection strings)', async () => {
    const svc = new HealthService([{ name: 'database', check: fail }], 'x');
    const report = await svc.readiness();
    expect(JSON.stringify(report)).not.toContain('secret');
    expect(report.dependencies[0]?.error).toBe('check failed');
  });

  it('reports unavailable while shutting down', async () => {
    const svc = new HealthService([{ name: 'database', check: ok }], 'x');
    svc.markShuttingDown();
    expect((await svc.readiness()).status).toBe('unavailable');
  });
});
