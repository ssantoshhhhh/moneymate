import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';

/**
 * Per-IP limiter for the public webhook. Only *rejected* requests (4xx/5xx,
 * e.g. bad signatures) count towards the limit: Meta delivers from a small
 * pool of IPs, so counting valid, signed deliveries would throttle real
 * traffic at scale (and Meta disables webhooks that keep failing). Floods of
 * unsigned requests are still cut off. Per-user limits live in the worker.
 */
export function createIpRateLimiter(limitPerMinute: number): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: limitPerMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
    },
  });
}
