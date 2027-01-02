import { createServer, type Server } from 'node:http';
import { createApp } from './app.js';
import type { Environment } from './config/environment.js';
import { createContainer, type Container } from './container.js';
import { createAdminApp } from './modules/admin/admin.app.js';
import { HealthService } from './modules/health/health.service.js';
import { createWhatsAppWebhookRouter } from './modules/whatsapp/webhook.controller.js';
import { APP_VERSION } from './shared/constants/app.js';
import { loadEnvironmentOrExit, onShutdown } from './shared/utils/bootstrap.js';
import { createLogger } from './shared/utils/logger.js';

/** API process: webhook ingestion + health. No AI or heavy work here. */
async function main(): Promise<void> {
  const env = loadEnvironmentOrExit();
  const logger = createLogger({
    level: env.LOG_LEVEL,
    pretty: env.NODE_ENV === 'development',
    name: 'moneymate-api',
  });
  const c = createContainer(env, logger);

  const health = new HealthService(c.healthChecks, APP_VERSION);
  const webhookRouter = createWhatsAppWebhookRouter(
    c.webhook,
    {
      verifyToken: env.WHATSAPP_VERIFY_TOKEN,
      appSecret: env.WHATSAPP_APP_SECRET,
      rateLimitPerMinute: env.WEBHOOK_RATE_LIMIT_PER_MINUTE,
    },
    logger,
  );

  const app = createApp({ logger, health, trustProxyHops: env.TRUST_PROXY_HOPS, webhookRouter });
  const server: Server = createServer(app);
  // Slightly above typical LB idle timeouts to avoid 502s on keep-alive reuse.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  await new Promise<void>((resolve) => server.listen(env.PORT, resolve));
  logger.info(
    {
      port: env.PORT,
      env: env.NODE_ENV,
      whatsapp: c.provider.name,
      ai: env.AI_PROVIDER,
      version: APP_VERSION,
    },
    'MoneyMate API listening',
  );

  const admin = await startAdmin(env, c, health);

  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    health.markShuttingDown();
    admin?.closeAllConnections();
    await Promise.all([server, admin].filter((s): s is Server => s !== null).map(closeServer));
    server.closeIdleConnections();
    await c.close();
  });
}

function closeServer(s: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => s.close((err) => (err ? reject(err) : resolve())));
}

/**
 * Read-only admin portal on its own port (never the webhook PORT, so the public
 * tunnel cannot reach it). Off unless ADMIN_PASSWORD is set.
 */
async function startAdmin(env: Environment, c: Container, health: HealthService): Promise<Server | null> {
  if (!env.ADMIN_PASSWORD) {
    c.logger.info('Admin portal disabled (set ADMIN_PASSWORD to enable)');
    return null;
  }
  if (env.ADMIN_PORT === env.PORT) {
    c.logger.error({ port: env.PORT }, 'ADMIN_PORT must differ from PORT; admin portal not started');
    return null;
  }
  const app = createAdminApp({
    db: c.db,
    logger: c.logger.child({ component: 'admin' }),
    health,
    queues: c.queues,
    password: env.ADMIN_PASSWORD,
    sessionHours: env.ADMIN_SESSION_HOURS,
    timezone: env.APP_TIMEZONE,
    currency: env.DEFAULT_CURRENCY,
    version: APP_VERSION,
    envName: env.NODE_ENV,
    config: [
      ['NODE_ENV', env.NODE_ENV],
      ['WHATSAPP_PROVIDER', env.WHATSAPP_PROVIDER],
      ['AI_PROVIDER', env.AI_PROVIDER],
      ['APP_TIMEZONE', env.APP_TIMEZONE],
      ['DEFAULT_CURRENCY', env.DEFAULT_CURRENCY],
      ['QUEUE_PREFIX', env.QUEUE_PREFIX],
      ['REPORTING_SERVICE', env.REPORTING_SERVICE_URL ? 'configured' : 'not configured'],
      ['REPORT_RETENTION_HOURS', String(env.REPORT_RETENTION_HOURS)],
      ['USER_RATE_LIMIT_PER_MINUTE', String(env.USER_RATE_LIMIT_PER_MINUTE)],
      ['ADMIN_SESSION_HOURS', String(env.ADMIN_SESSION_HOURS)],
    ],
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(env.ADMIN_PORT, env.ADMIN_HOST, resolve));
  c.logger.info({ host: env.ADMIN_HOST, port: env.ADMIN_PORT }, 'Admin portal listening');
  return server;
}

void main();
