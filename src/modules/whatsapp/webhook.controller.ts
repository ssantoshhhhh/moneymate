import { Router } from 'express';
import { createIpRateLimiter } from '../../middleware/rate-limiter.js';
import { createWebhookSignatureMiddleware } from '../../middleware/webhook-verification.js';
import type { Logger } from '../../shared/utils/logger.js';
import { safeEqual } from './signature.js';
import type { WebhookService } from './webhook.service.js';

export interface WebhookRouterOptions {
  verifyToken: string | undefined;
  appSecret: string | undefined;
  rateLimitPerMinute: number;
}

/** Mounted at /webhooks/whatsapp. */
export function createWhatsAppWebhookRouter(
  service: WebhookService,
  options: WebhookRouterOptions,
  logger: Logger,
): Router {
  const router = Router();
  router.use(createIpRateLimiter(options.rateLimitPerMinute));

  /** Meta's one-time subscription handshake. */
  router.get('/', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const ok =
      mode === 'subscribe' &&
      typeof token === 'string' &&
      typeof challenge === 'string' &&
      /^[A-Za-z0-9_-]{1,128}$/.test(challenge) &&
      options.verifyToken !== undefined &&
      safeEqual(token, options.verifyToken);

    if (!ok) {
      logger.warn({ mode: typeof mode === 'string' ? mode : undefined }, 'webhook verification rejected');
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }
    logger.info('webhook verification succeeded');
    res.status(200).type('text/plain').send(challenge);
  });

  router.post('/', createWebhookSignatureMiddleware(options.appSecret, logger), async (req, res) => {
    await service.ingest(req.body);
    res.status(200).json({ received: true });
  });

  return router;
}
