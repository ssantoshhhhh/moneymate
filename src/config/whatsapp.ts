import type { Environment } from './environment.js';

export interface WhatsAppConfig {
  provider: 'meta' | 'mock';
  accessToken: string | undefined;
  phoneNumberId: string | undefined;
  businessAccountId: string | undefined;
  verifyToken: string | undefined;
  appSecret: string | undefined;
  apiVersion: string;
  graphBaseUrl: string;
  maxSendsPerSecond: number;
  httpTimeoutMs: number;
  mockOutboxFile: string | undefined;
}

export function getWhatsAppConfig(env: Environment): WhatsAppConfig {
  return {
    provider: env.WHATSAPP_PROVIDER,
    accessToken: env.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    appSecret: env.WHATSAPP_APP_SECRET,
    apiVersion: env.WHATSAPP_API_VERSION,
    graphBaseUrl: env.WHATSAPP_GRAPH_BASE_URL.replace(/\/+$/, ''),
    maxSendsPerSecond: env.WHATSAPP_MAX_SENDS_PER_SECOND,
    httpTimeoutMs: env.WHATSAPP_HTTP_TIMEOUT_MS,
    mockOutboxFile: env.WHATSAPP_MOCK_OUTBOX_FILE,
  };
}
