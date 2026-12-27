import type { Redis } from 'ioredis';
import { createDatabaseClient, pingDatabase, type DatabaseClient } from './config/database.js';
import type { Environment } from './config/environment.js';
import { createRedisConnection, pingRedis } from './config/redis.js';
import { getWhatsAppConfig, type WhatsAppConfig } from './config/whatsapp.js';
import { InboundProcessor } from './jobs/processors/inbound.processor.js';
import { OutboundProcessor } from './jobs/processors/outbound.processor.js';
import { StatusProcessor } from './jobs/processors/status.processor.js';
import { createQueues, type Queues } from './jobs/queues.js';
import { InboundRecovery } from './jobs/recovery.js';
import { AccountService } from './modules/accounts/account.service.js';
import type { AiProvider } from './modules/ai/ai.provider.js';
import { HybridRulesOcrProvider } from './modules/ai/hybrid-rules-ocr.provider.js';
import { LocalOcrClient } from './modules/ai/local-ocr.client.js';
import { MockAiProvider } from './modules/ai/mock.provider.js';
import { OpenAiProvider } from './modules/ai/openai.provider.js';
import { RulesAiProvider } from './modules/ai/rules.provider.js';
import { BudgetService } from './modules/budgets/budget.service.js';
import { CategoryService } from './modules/categories/category.service.js';
import { ConversationService } from './modules/conversation/conversation.service.js';
import { ConversationStateService } from './modules/conversation/state.service.js';
import { FinanceService } from './modules/finance/finance.service.js';
import { GoalService } from './modules/goals/goal.service.js';
import type { DependencyCheck } from './modules/health/health.service.js';
import { InsightsService } from './modules/insights/insights.service.js';
import { NotificationLogService } from './modules/notifications/notification-log.js';
import { SchedulerService } from './modules/notifications/scheduler.service.js';
import { PrivacyService } from './modules/privacy/privacy.service.js';
import { RecurringService } from './modules/recurring/recurring.service.js';
import { ReportFileStore } from './modules/reports/file-store.js';
import { ReportService } from './modules/reports/report.service.js';
import { ReportingClient } from './modules/reports/reporting.client.js';
import { SettingsService } from './modules/settings/settings.service.js';
import { TransactionGuards } from './modules/transactions/transaction-guards.js';
import { TransactionService } from './modules/transactions/transaction.service.js';
import { UserService } from './modules/users/user.service.js';
import { MessageRepository } from './modules/whatsapp/message.repository.js';
import { MessageSender } from './modules/whatsapp/message-sender.js';
import { MetaCloudWhatsAppProvider } from './modules/whatsapp/meta-cloud.provider.js';
import { MockWhatsAppProvider } from './modules/whatsapp/mock.provider.js';
import { WebhookService } from './modules/whatsapp/webhook.service.js';
import type { WhatsAppProvider } from './modules/whatsapp/whatsapp.provider.js';
import type { Logger } from './shared/utils/logger.js';
import { RedisLocks } from './shared/utils/redis-lock.js';
import { UserRateLimiter } from './shared/utils/user-rate-limiter.js';

export interface Container {
  env: Environment;
  logger: Logger;
  db: DatabaseClient;
  redis: Redis;
  queues: Queues;
  whatsappConfig: WhatsAppConfig;
  provider: WhatsAppProvider;
  ai: AiProvider;
  messages: MessageRepository;
  users: UserService;
  categories: CategoryService;
  accounts: AccountService;
  transactions: TransactionService;
  finance: FinanceService;
  budgets: BudgetService;
  recurring: RecurringService;
  goals: GoalService;
  reports: ReportService;
  reportingClient: ReportingClient;
  files: ReportFileStore;
  privacy: PrivacyService;
  settings: SettingsService;
  scheduler: SchedulerService;
  sender: MessageSender;
  conversation: ConversationService;
  webhook: WebhookService;
  inboundProcessor: InboundProcessor;
  outboundProcessor: OutboundProcessor;
  statusProcessor: StatusProcessor;
  recovery: InboundRecovery;
  healthChecks: DependencyCheck[];
  close(): Promise<void>;
}

export interface ContainerOverrides {
  provider?: WhatsAppProvider;
  ai?: AiProvider;
  db?: DatabaseClient;
  reportingClient?: ReportingClient;
}

const OCR_TIMEOUT_CAP_MS = 60_000;

function createAi(env: Environment, logger: Logger): AiProvider {
  if (env.AI_PROVIDER === 'openai' && env.OPENAI_API_KEY && env.OPENAI_MODEL) {
    return new OpenAiProvider(
      {
        apiKey: env.OPENAI_API_KEY,
        model: env.OPENAI_MODEL,
        transcriptionModel: env.OPENAI_TRANSCRIPTION_MODEL,
        baseUrl: env.OPENAI_BASE_URL.replace(/\/+$/, ''),
        timeoutMs: env.OPENAI_TIMEOUT_MS,
      },
      logger,
    );
  }
  if (env.AI_PROVIDER === 'mock') return new MockAiProvider();
  if (env.AI_PROVIDER === 'rules' && env.REPORTING_SERVICE_URL && env.REPORTING_SERVICE_API_KEY) {
    // Rules for text + local OCR in the reporting service for receipt photos.
    // OCR is capped at 60 s so it finishes well inside the 90 s per-user lock.
    const ocr = new LocalOcrClient(
      env.REPORTING_SERVICE_URL,
      env.REPORTING_SERVICE_API_KEY,
      Math.min(env.REPORTING_TIMEOUT_MS, OCR_TIMEOUT_CAP_MS),
    );
    return new HybridRulesOcrProvider(ocr, logger);
  }
  return new RulesAiProvider();
}

/**
 * Composition root shared by the API process, the worker process and the
 * end-to-end tests. Constructor injection only - no global singletons.
 */
export function createContainer(
  env: Environment,
  logger: Logger,
  overrides: ContainerOverrides = {},
): Container {
  const db = overrides.db ?? createDatabaseClient({ url: env.DATABASE_URL, poolMax: env.DATABASE_POOL_MAX });
  const redis = createRedisConnection(env.REDIS_URL, 'app');
  const queues = createQueues(redis, env.QUEUE_PREFIX);
  const whatsappConfig = getWhatsAppConfig(env);

  const provider =
    overrides.provider ??
    (whatsappConfig.provider === 'meta'
      ? new MetaCloudWhatsAppProvider(whatsappConfig, logger)
      : new MockWhatsAppProvider(logger, whatsappConfig.mockOutboxFile));
  const ai = overrides.ai ?? createAi(env, logger);
  // The rules engine is also the degraded-mode fallback when OpenAI fails.
  const fallbackAi = ai instanceof RulesAiProvider ? ai : new RulesAiProvider();

  const messages = new MessageRepository(db);
  const users = new UserService(db, { currency: env.DEFAULT_CURRENCY, timezone: env.APP_TIMEZONE });
  const sender = new MessageSender(db, messages, queues, logger);
  const categories = new CategoryService(db);
  const accounts = new AccountService(db);
  const transactions = new TransactionService(db);
  const finance = new FinanceService(db);
  const notifications = new NotificationLogService(db);
  const budgets = new BudgetService(db, finance, notifications);
  const recurring = new RecurringService(db);
  const goals = new GoalService(db);
  const files = new ReportFileStore(env.REPORT_STORAGE_DIR);
  const reportingClient =
    overrides.reportingClient ??
    new ReportingClient(env.REPORTING_SERVICE_URL, env.REPORTING_SERVICE_API_KEY, env.REPORTING_TIMEOUT_MS);
  const reports = new ReportService({
    db,
    finance,
    budgets,
    recurring,
    files,
    client: reportingClient,
    provider,
    sender,
    queues,
    logger,
    retentionHours: env.REPORT_RETENTION_HOURS,
  });
  const privacy = new PrivacyService(db, files, logger);
  const settings = new SettingsService(db);
  const insights = new InsightsService(finance, ai, logger);
  const state = new ConversationStateService(db);
  const guards = new TransactionGuards(categories, accounts, transactions);

  const conversation = new ConversationService({
    db,
    logger,
    users,
    categories,
    accounts,
    transactions,
    guards,
    finance,
    budgets,
    recurring,
    goals,
    insights,
    reports,
    settings,
    privacy,
    notifications,
    state,
    ai,
    fallbackAi,
    provider,
    maxMediaBytes: env.MAX_MEDIA_BYTES,
  });
  const scheduler = new SchedulerService({
    db,
    finance,
    budgets,
    recurring,
    transactions,
    reports,
    privacy,
    notifications,
    sender,
    logger,
  });
  const webhook = new WebhookService(messages, queues, logger, whatsappConfig.phoneNumberId);

  const inboundProcessor = new InboundProcessor({
    messages,
    users,
    conversation,
    sender,
    provider,
    locks: new RedisLocks(redis, env.QUEUE_PREFIX),
    rateLimiter: new UserRateLimiter(redis, env.QUEUE_PREFIX, env.USER_RATE_LIMIT_PER_MINUTE),
    logger,
  });

  const healthChecks: DependencyCheck[] = [
    { name: 'database', check: () => pingDatabase(db), critical: true },
    { name: 'redis', check: () => pingRedis(redis), critical: true },
  ];
  if (reportingClient.configured)
    healthChecks.push({ name: 'reporting', check: () => reportingClient.health(), critical: false });

  return {
    env,
    logger,
    db,
    redis,
    queues,
    whatsappConfig,
    provider,
    ai,
    messages,
    users,
    categories,
    accounts,
    transactions,
    finance,
    budgets,
    recurring,
    goals,
    reports,
    reportingClient,
    files,
    privacy,
    settings,
    scheduler,
    sender,
    conversation,
    webhook,
    inboundProcessor,
    outboundProcessor: new OutboundProcessor(messages, provider, logger, reports),
    statusProcessor: new StatusProcessor(messages, logger, reports),
    recovery: new InboundRecovery(messages, queues, logger),
    healthChecks,
    close: async () => {
      await queues.close();
      await redis.quit().catch(() => undefined);
      await db.$disconnect();
    },
  };
}
