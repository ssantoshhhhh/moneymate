import { createRequire } from 'node:module';
import { pino, type Logger, type LoggerOptions } from 'pino';

/** pino-pretty is a dev dependency; it is absent from the production image. */
function isPrettyAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

/**
 * Structured logger.
 *
 * Financial data and credentials must never reach the logs. The redaction list
 * below removes known sensitive fields wherever they appear (up to two levels
 * deep, plus explicit request paths). Code should still avoid logging message
 * bodies or amounts in the first place - redaction is the safety net.
 */
export const REDACTED_PATHS = [
  // HTTP
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-signature-256"]',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  'req.body',
  // Secrets
  '*.accessToken',
  '*.access_token',
  '*.apiKey',
  '*.api_key',
  '*.password',
  '*.secret',
  '*.token',
  // Personal / financial data
  '*.phoneNumber',
  '*.phone_number',
  '*.waId',
  '*.wa_id',
  '*.from',
  '*.text',
  '*.textContent',
  '*.body',
  '*.amount',
  '*.amounts',
  '*.description',
  '*.merchant',
  '*.transcript',
  '*.transactions',
  '*.balance',
];

/**
 * Error serializer: database errors can embed query arguments (amounts,
 * descriptions) in their message, so only their name/code are logged.
 */
export function serializeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { message: String(err) };
  const base: Record<string, unknown> = { type: err.name };
  if (err.name.startsWith('PrismaClient')) {
    const e = err as Error & { code?: string; meta?: { modelName?: string; target?: unknown } };
    return {
      ...base,
      code: e.code,
      model: e.meta?.modelName,
      target: e.meta?.target,
      message: '[database error - message withheld]',
    };
  }
  const e = err as Error & { code?: unknown };
  return { ...base, message: err.message, ...(e.code !== undefined && { code: e.code }), stack: err.stack };
}

export function createLogger(options: { level: string; pretty?: boolean; name?: string }): Logger {
  const config: LoggerOptions = {
    name: options.name ?? 'moneymate',
    level: options.level,
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    base: { service: options.name ?? 'moneymate' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
    },
    serializers: { err: serializeError },
  };

  if (options.pretty && isPrettyAvailable()) {
    return pino({
      ...config,
      transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } },
    });
  }
  return pino(config);
}

export type { Logger };
