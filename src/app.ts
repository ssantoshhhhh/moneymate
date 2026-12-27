import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import express, { type Express, type Router } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createHealthRouter } from './modules/health/health.controller.js';
import type { HealthService } from './modules/health/health.service.js';
import type { Logger } from './shared/utils/logger.js';

export interface AppDependencies {
  logger: Logger;
  health: HealthService;
  /** Number of trusted reverse-proxy hops (nginx / ALB) in front of the app. */
  trustProxyHops: number;
  /** WhatsApp Cloud API webhook (GET verify / POST events). */
  webhookRouter?: Router;
}

/** Raw body is kept on the request so the WhatsApp webhook can verify the HMAC signature. */
export interface RawBodyRequest extends IncomingMessage {
  rawBody?: Buffer;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Builds the Express application. Pure factory: no listening, no global state,
 * every dependency injected - which keeps it trivially testable.
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', deps.trustProxyHops);

  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // Health probes are noisy; log them only at debug level.
      customLogLevel: (req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return req.url?.startsWith('/health') ? 'debug' : 'info';
      },
      // Log only method, path and status - never headers or bodies.
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  // This is an API-only service with no browser UI.
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"] } } }));

  // Reject new work while draining so in-flight requests can finish.
  app.use((_req, res, next) => {
    if (deps.health.isShuttingDown) res.setHeader('Connection', 'close');
    next();
  });

  app.use(
    express.json({
      limit: '1mb',
      verify: (req: RawBodyRequest, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    }),
  );

  app.use(createHealthRouter(deps.health));

  if (deps.webhookRouter) app.use('/webhooks/whatsapp', deps.webhookRouter);

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));

  return app;
}
