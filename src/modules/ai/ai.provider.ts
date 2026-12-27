import type { Ymd } from '../../shared/utils/dates.js';
import type { AiInterpretation, ReceiptExtraction } from './ai.contract.js';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface InterpretInput {
  text: string;
  source: 'TEXT' | 'VOICE';
  today: Ymd;
  localTime: string;
  timezone: string;
  currency: string;
  categories: { expense: string[]; income: string[] };
  accounts: string[];
  /** A pending clarification the user may be answering. */
  pending: { intent: string; question: string; draft: unknown } | null;
  recent: ConversationTurn[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema of the arguments (strict). */
  parameters: Record<string, unknown>;
}

/** Read-only, user-scoped data access offered to the model for insights. */
export interface InsightToolbox {
  definitions: ToolDefinition[];
  execute(name: string, args: unknown): Promise<unknown>;
}

export interface InsightAnswer {
  answer: string;
  /** Every tool result the answer was grounded on (for the numeric post-check). */
  toolResults: unknown[];
}

/**
 * Port for language / speech / vision models. Implementations return
 * schema-validated data or throw AiError; they never touch the database.
 */
export interface AiProvider {
  readonly name: string;
  /** Can transcribe WhatsApp voice notes. */
  readonly supportsVoice: boolean;
  /** Can read receipt photos. */
  readonly supportsReceipts: boolean;
  interpret(input: InterpretInput): Promise<AiInterpretation>;
  transcribe(audio: Buffer, mimeType: string): Promise<{ text: string }>;
  extractReceipt(
    image: Buffer,
    mimeType: string,
    ctx: { today: Ymd; currency: string },
  ): Promise<ReceiptExtraction>;
  answerInsight(
    question: string,
    ctx: { today: Ymd; currency: string },
    tools: InsightToolbox,
  ): Promise<InsightAnswer>;
}

export class AiError extends Error {
  constructor(
    message: string,
    public readonly code:
      'TIMEOUT' | 'RATE_LIMITED' | 'UPSTREAM' | 'INVALID_OUTPUT' | 'REFUSED' | 'NOT_SUPPORTED',
    public readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AiError';
  }
}
