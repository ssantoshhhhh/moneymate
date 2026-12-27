import type { DatabaseClient } from '../../config/database.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { Ymd } from '../../shared/utils/dates.js';
import type { AccountService } from '../accounts/account.service.js';
import type { AiProvider } from '../ai/ai.provider.js';
import type { BudgetService } from '../budgets/budget.service.js';
import type { CategoryService } from '../categories/category.service.js';
import type { FinanceService } from '../finance/finance.service.js';
import type { GoalService } from '../goals/goal.service.js';
import type { InsightsService } from '../insights/insights.service.js';
import type { NotificationLogService } from '../notifications/notification-log.js';
import type { PrivacyService } from '../privacy/privacy.service.js';
import type { RecurringService } from '../recurring/recurring.service.js';
import type { ReportService } from '../reports/report.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { TransactionGuards } from '../transactions/transaction-guards.js';
import type { TransactionService } from '../transactions/transaction.service.js';
import type { UserRecord, UserService } from '../users/user.service.js';
import type { MessageRow } from '../whatsapp/message.repository.js';
import type { WhatsAppProvider } from '../whatsapp/whatsapp.provider.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import type { ConversationStateService } from './state.service.js';

export interface ConversationDeps {
  db: DatabaseClient;
  logger: Logger;
  users: UserService;
  categories: CategoryService;
  accounts: AccountService;
  transactions: TransactionService;
  guards: TransactionGuards;
  finance: FinanceService;
  budgets: BudgetService;
  recurring: RecurringService;
  goals: GoalService;
  insights: InsightsService;
  reports: ReportService;
  settings: SettingsService;
  privacy: PrivacyService;
  notifications: NotificationLogService;
  state: ConversationStateService;
  /** Primary model (OpenAI in production, rule-based in dev/test). */
  ai: AiProvider;
  /** Deterministic degraded-mode interpreter used when `ai` fails. */
  fallbackAi: AiProvider;
  provider: WhatsAppProvider;
  maxMediaBytes: number;
}

export interface Ctx {
  user: UserRecord;
  message: MessageRow;
  today: Ymd;
  isNewUser: boolean;
}

export interface Reply {
  user: UserRecord;
  replies: OutboundMessage[];
}

export const text = (body: string): OutboundMessage => ({ kind: 'text', body: body.slice(0, 4096) });

export const buttons = (body: string, items: { id: string; title: string }[]): OutboundMessage => ({
  kind: 'buttons',
  body: body.slice(0, 1024),
  buttons: items,
});
