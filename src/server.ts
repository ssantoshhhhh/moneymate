import { createServer, type Server } from 'node:http';
import { createApp } from './app.js';
import { createContainer } from './container.js';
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

  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    health.markShuttingDown();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    server.closeIdleConnections();
    await c.close();
  });
}

void main();
