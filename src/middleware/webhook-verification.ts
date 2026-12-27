import type { RequestHandler } from 'express';
import type { RawBodyRequest } from '../app.js';
import { isValidSignature } from '../modules/whatsapp/signature.js';
import { ServiceUnavailableError, UnauthorizedError } from '../shared/errors/app-error.js';
import type { Logger } from '../shared/utils/logger.js';

/**
 * Verifies Meta's X-Hub-Signature-256 over the raw request body.
 * Fails closed: if no app secret is configured, the webhook is unavailable.
 */
export function createWebhookSignatureMiddleware(
  appSecret: string | undefined,
  logger: Logger,
): RequestHandler {
  return (req, _res, next) => {
    if (!appSecret) {
      logger.error('WHATSAPP_APP_SECRET is not configured - rejecting webhook');
      next(new ServiceUnavailableError('Webhook not configured'));
      return;
    }
    const raw = (req as unknown as RawBodyRequest).rawBody;
    const header = req.get('x-hub-signature-256');
    if (!raw || !isValidSignature(raw, header, appSecret)) {
      logger.warn({ hasHeader: Boolean(header), hasBody: Boolean(raw) }, 'webhook signature rejected');
      next(new UnauthorizedError('Invalid signature'));
      return;
    }
    next();
  };
}
