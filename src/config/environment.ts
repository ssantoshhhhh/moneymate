import { z } from 'zod';

/**
 * Centralised, validated configuration.
 *
 * - Every environment variable the backend reads is declared here; nothing
 *   else in the codebase should touch `process.env`.
 * - Integration credentials (WhatsApp, OpenAI, reporting service) are optional
 *   in development/test so the app can run with mock adapters, but are
 *   REQUIRED when NODE_ENV=production and the corresponding provider is real.
 */

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());

const isValidTimezone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const booleanFromString = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

export const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(47100),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Number of reverse proxies in front of the app (for req.ip / rate limiting). */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),

    DATABASE_URL: z
      .string()
      .min(1)
      .refine((v) => /^postgres(ql)?:\/\//.test(v), {
        message: 'DATABASE_URL must be a postgresql:// connection string',
      }),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    REDIS_URL: z
      .string()
      .default('redis://localhost:47104')
      .refine((v) => /^rediss?:\/\//.test(v), { message: 'REDIS_URL must be a redis:// or rediss:// URL' }),
    /** Key prefix for BullMQ queues - lets several environments share one Redis. */
    QUEUE_PREFIX: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .default('moneymate'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(47101),
    /** Per-user inbound message budget (messages per minute) - abuse and AI-cost protection. */
    USER_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(30),
    /** Per-IP limit on the public webhook endpoint (before signature verification). */
    WEBHOOK_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).default(1200),

    WHATSAPP_PROVIDER: z.enum(['meta', 'mock']).default('mock'),
    WHATSAPP_ACCESS_TOKEN: optionalString,
    WHATSAPP_PHONE_NUMBER_ID: optionalString,
    WHATSAPP_BUSINESS_ACCOUNT_ID: optionalString,
    WHATSAPP_VERIFY_TOKEN: optionalString,
    WHATSAPP_APP_SECRET: optionalString,
    WHATSAPP_API_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/)
      .default('v23.0'),
    WHATSAPP_GRAPH_BASE_URL: z.url().default('https://graph.facebook.com'),
    /** Outbound send cap, kept below the Meta throughput tier of the number. */
    WHATSAPP_MAX_SENDS_PER_SECOND: z.coerce.number().int().min(1).max(1000).default(20),
    WHATSAPP_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
    /** Mock provider only: append outbound messages as JSON lines to this file (dev inspection). */
    WHATSAPP_MOCK_OUTBOX_FILE: optionalString,

    /**
     * rules  - built-in deterministic engine (default; no external AI).
     * openai - optional: OpenAI for interpretation, voice notes and receipts.
     * mock   - tests only: rules + media fixtures (refused in production).
     */
    AI_PROVIDER: z.enum(['rules', 'openai', 'mock']).default('rules'),
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: optionalString,
    OPENAI_TRANSCRIPTION_MODEL: optionalString,
    OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
    OPENAI_TIMEOUT_MS: z.coerce.number().int().min(1000).default(20000),
    /** Largest voice note / receipt image downloaded from WhatsApp. */
    MAX_MEDIA_BYTES: z.coerce
      .number()
      .int()
      .min(100_000)
      .default(16 * 1024 * 1024),

    APP_TIMEZONE: z.string().default('Asia/Kolkata').refine(isValidTimezone, 'Invalid IANA timezone'),
    DEFAULT_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/, 'DEFAULT_CURRENCY must be an ISO 4217 code')
      .default('INR'),

    REPORTING_SERVICE_URL: optionalUrl,
    REPORTING_SERVICE_API_KEY: optionalString,
    REPORT_STORAGE_DIR: z.string().default('./storage/reports'),
    REPORT_RETENTION_HOURS: z.coerce.number().int().min(1).default(72),
    REPORTING_TIMEOUT_MS: z.coerce.number().int().min(5000).default(120000),

    ENABLE_SCHEDULER: booleanFromString.default(false),

    /**
     * Read-only admin portal, served by the API process on its own port so the
     * public webhook tunnel (which forwards PORT only) never exposes it.
     * Disabled unless ADMIN_PASSWORD is set.
     */
    ADMIN_PASSWORD: z.preprocess(
      emptyToUndefined,
      z.string().min(12, 'ADMIN_PASSWORD must be at least 12 characters').optional(),
    ),
    ADMIN_PORT: z.coerce.number().int().min(1).max(65535).default(47105),
    /** Interface the admin portal binds to. Keep 127.0.0.1 outside Docker. */
    ADMIN_HOST: z.string().min(1).default('127.0.0.1'),
    /** Admin session lifetime in hours. */
    ADMIN_SESSION_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    const requireKeys = (keys: (keyof typeof env)[], reason: string) => {
      for (const key of keys) {
        if (env[key] === undefined) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required ${reason}` });
        }
      }
    };

    if (env.WHATSAPP_PROVIDER === 'meta') {
      requireKeys(
        ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET'],
        'when WHATSAPP_PROVIDER=meta in production',
      );
      for (const key of ['WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'] as const) {
        if (env[key]?.startsWith('dev-only')) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} still has the .env.example development value`,
          });
        }
      }
      if (env.WHATSAPP_APP_SECRET !== undefined && env.WHATSAPP_APP_SECRET.length < 16) {
        ctx.addIssue({
          code: 'custom',
          path: ['WHATSAPP_APP_SECRET'],
          message: 'WHATSAPP_APP_SECRET looks too short',
        });
      }
    } else {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_PROVIDER'],
        message: 'WHATSAPP_PROVIDER=mock is not allowed in production',
      });
    }
    if (env.AI_PROVIDER === 'openai') {
      requireKeys(['OPENAI_API_KEY', 'OPENAI_MODEL'], 'when AI_PROVIDER=openai in production');
    } else if (env.AI_PROVIDER === 'mock') {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message: 'AI_PROVIDER=mock is for tests; use rules or openai in production',
      });
    }

    if (env.ADMIN_PASSWORD?.startsWith('dev-only')) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_PASSWORD'],
        message: 'ADMIN_PASSWORD still has the development value',
      });
    }

    requireKeys(['REPORTING_SERVICE_URL', 'REPORTING_SERVICE_API_KEY'], 'in production');
    if (env.REPORTING_SERVICE_API_KEY?.startsWith('dev-only')) {
      ctx.addIssue({
        code: 'custom',
        path: ['REPORTING_SERVICE_API_KEY'],
        message: 'REPORTING_SERVICE_API_KEY still has the development value',
      });
    }
    if (env.REPORTING_SERVICE_API_KEY !== undefined && env.REPORTING_SERVICE_API_KEY.length < 24) {
      ctx.addIssue({
        code: 'custom',
        path: ['REPORTING_SERVICE_API_KEY'],
        message: 'REPORTING_SERVICE_API_KEY must be at least 24 characters',
      });
    }
  });

export type Environment = z.infer<typeof environmentSchema>;

export class EnvironmentValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvironmentValidationError';
  }
}

/**
 * Parse and validate an environment object. Error messages name the offending
 * variable but never echo its value (values may be secrets).
 */
export function parseEnvironment(source: NodeJS.ProcessEnv): Environment {
  const result = environmentSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new EnvironmentValidationError(issues);
  }
  return result.data;
}

let cached: Environment | undefined;

/** Lazily loaded process-wide configuration. */
export function getEnvironment(): Environment {
  cached ??= parseEnvironment(process.env);
  return cached;
}

/** Test helper - clears the cached configuration. */
export function resetEnvironmentCache(): void {
  cached = undefined;
}
