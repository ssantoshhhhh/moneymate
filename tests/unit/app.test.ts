import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createErrorHandler } from '../../src/middleware/error-handler.js';
import { HealthService } from '../../src/modules/health/health.service.js';
import { AppError, ValidationError } from '../../src/shared/errors/app-error.js';
import { silentLogger } from '../helpers/test-logger.js';

function buildApp(dbUp = true) {
  const health = new HealthService(
    [
      {
        name: 'database',
        check: async () => {
          if (!dbUp) throw new Error('down');
        },
      },
    ],
    '0.1.0',
  );
  return { app: createApp({ logger: silentLogger, health, trustProxyHops: 0 }), health };
}

describe('HTTP app', () => {
  it('GET /health/live returns 200 without touching dependencies', async () => {
    const res = await request(buildApp(false).app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', version: '0.1.0' });
  });

  it('GET /health/ready returns 200 when the database is up', async () => {
    const res = await request(buildApp(true).app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /health/ready returns 503 when the database is down', async () => {
    const res = await request(buildApp(false).app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
  });

  it('GET /health/ready returns 503 while draining', async () => {
    const { app, health } = buildApp(true);
    health.markShuttingDown();
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(buildApp().app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBeTypeOf('string');
  });

  it('rejects malformed JSON with 400 without echoing the body', async () => {
    const res = await request(buildApp().app)
      .post('/anything')
      .set('content-type', 'application/json')
      .send('{"amount": 200, oops');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MALFORMED_REQUEST');
    expect(JSON.stringify(res.body)).not.toContain('oops');
  });

  it('rejects oversized bodies with 413', async () => {
    const res = await request(buildApp().app)
      .post('/anything')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(1_100_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('propagates a valid x-request-id and replaces an invalid one', async () => {
    const app = buildApp().app;
    const good = await request(app).get('/health/live').set('x-request-id', 'abcdef12-3456');
    expect(good.headers['x-request-id']).toBe('abcdef12-3456');
    const bad = await request(app).get('/health/live').set('x-request-id', '<script>');
    expect(bad.headers['x-request-id']).not.toBe('<script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sets security headers and hides x-powered-by', async () => {
    const res = await request(buildApp().app).get('/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });
});

describe('error handler', () => {
  function appThrowing(err: unknown) {
    const app = express();
    app.get('/boom', () => {
      throw err;
    });
    app.use(createErrorHandler(silentLogger));
    return app;
  }

  it('exposes client errors with their code and details', async () => {
    const res = await request(appThrowing(new ValidationError('bad date', { field: 'date' }))).get('/boom');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'bad date',
      details: { field: 'date' },
    });
  });

  it('hides internal error messages', async () => {
    const res = await request(appThrowing(new Error('db password is hunter2'))).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
  });

  it('hides messages of non-exposed AppErrors', async () => {
    const res = await request(appThrowing(new AppError('secret detail', 502, 'UPSTREAM', false))).get(
      '/boom',
    );
    expect(res.status).toBe(502);
    expect(res.body.error.message).toBe('Internal server error');
  });
});
