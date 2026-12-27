import { createServer } from 'node:http';
import express from 'express';
import { createContainer } from './container.js';
import { startWorkers } from './jobs/workers.js';
import { createHealthRouter } from './modules/health/health.controller.js';
import { HealthService } from './modules/health/health.service.js';
import { APP_VERSION } from './shared/constants/app.js';
import { loadEnvironmentOrExit, onShutdown } from './shared/utils/bootstrap.js';
import { createLogger } from './shared/utils/logger.js';

/** Worker process: consumes the inbound / outbound / status queues. */
async function main(): Promise<void> {
  const env = loadEnvironmentOrExit();
  const logger = createLogger({
    level: env.LOG_LEVEL,
    pretty: env.NODE_ENV === 'development',
    name: 'moneymate-worker',
  });
  const c = createContainer(env, logger);
  const running = startWorkers(c, { concurrency: env.WORKER_CONCURRENCY, scheduler: env.ENABLE_SCHEDULER });

  // Internal-only health endpoint for Docker / orchestrators.
  const health = new HealthService(c.healthChecks, APP_VERSION);
  const healthApp = express();
  healthApp.disable('x-powered-by');
  healthApp.use(createHealthRouter(health));
  const healthServer = createServer(healthApp);
  await new Promise<void>((resolve) => healthServer.listen(env.WORKER_HEALTH_PORT, resolve));

  logger.info(
    {
      concurrency: env.WORKER_CONCURRENCY,
      whatsapp: c.provider.name,
      ai: c.ai.name,
      scheduler: env.ENABLE_SCHEDULER,
      healthPort: env.WORKER_HEALTH_PORT,
    },
    'MoneyMate worker started',
  );

  onShutdown(logger, env.SHUTDOWN_TIMEOUT_MS, async () => {
    health.markShuttingDown();
    await running.close();
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    await c.close();
  });
}

void main();
