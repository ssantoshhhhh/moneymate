import type { Ymd } from '../../shared/utils/dates.js';
import type { Logger } from '../../shared/utils/logger.js';
import { receiptSchema, type AiInterpretation, type ReceiptExtraction } from './ai.contract.js';
import {
  AiError,
  type AiProvider,
  type InsightAnswer,
  type InsightToolbox,
  type InterpretInput,
} from './ai.provider.js';
import { LocalOcrError, type LocalOcrClient, type LocalOcrResult } from './local-ocr.client.js';
import { RulesAiProvider } from './rules.provider.js';

/** Below this the photo is treated as unreadable and the user is asked to type it. */
export const MIN_OCR_CONFIDENCE = 0.3;

/**
 * AI_PROVIDER=rules with the reporting service configured: the deterministic
 * rules engine for text, plus local OCR (PaddleOCR in the reporting service)
 * for receipt photos and UPI payment screenshots. No external AI, nothing
 * leaves the deployment.
 *
 * The OCR result goes through the same receiptSchema as the OpenAI path, and
 * ConversationService still asks the user to confirm before anything is saved.
 */
export class HybridRulesOcrProvider implements AiProvider {
  readonly name = 'rules+ocr';
  readonly supportsVoice = false;
  readonly supportsReceipts = true;
  private readonly rules = new RulesAiProvider();

  constructor(
    private readonly ocr: Pick<LocalOcrClient, 'readReceipt'>,
    private readonly logger?: Logger,
  ) {}

  interpret(input: InterpretInput): Promise<AiInterpretation> {
    return this.rules.interpret(input);
  }

  transcribe(audio: Buffer, mimeType: string): Promise<{ text: string }> {
    return this.rules.transcribe(audio, mimeType);
  }

  answerInsight(
    _question: string,
    _ctx: { today: Ymd; currency: string },
    _tools: InsightToolbox,
  ): Promise<InsightAnswer> {
    return this.rules.answerInsight();
  }

  async extractReceipt(
    image: Buffer,
    mimeType: string,
    ctx: { today: Ymd; currency: string },
  ): Promise<ReceiptExtraction> {
    let r: LocalOcrResult;
    try {
      r = await this.ocr.readReceipt(image, mimeType, { today: ctx.today });
    } catch (err) {
      throw toAiError(err);
    }
    // Shape only - never the text, merchant or amount.
    this.logger?.info(
      { kind: r.detected_kind, lines: r.line_count, hasAmount: r.amount !== null, confidence: r.confidence },
      'local OCR result',
    );
    if (r.line_count === 0) throw new AiError('no text found in the image', 'INVALID_OUTPUT', false);
    if (r.detected_kind !== 'unknown' && r.amount !== null && r.confidence < MIN_OCR_CONFIDENCE)
      throw new AiError('OCR confidence too low', 'INVALID_OUTPUT', false);
    return toReceiptExtraction(r);
  }
}

/** Maps the OCR service response onto the shared receipt contract (re-validated by Zod). */
export function toReceiptExtraction(r: LocalOcrResult): ReceiptExtraction {
  const recognised = r.detected_kind !== 'unknown';
  const parsed = receiptSchema.safeParse({
    is_receipt: recognised,
    merchant: r.merchant,
    total_amount: recognised ? r.amount : null,
    currency: r.currency,
    date: r.date,
    tax_amount: r.tax_amount,
    payment_method: r.payment_method,
    category: null, // guessed from the merchant by ConversationService
    items: [],
    confidence: r.confidence,
    type: r.type,
    kind: recognised ? r.detected_kind : null,
    reference: r.reference,
  });
  if (!parsed.success) throw new AiError('OCR result failed validation', 'INVALID_OUTPUT', false);
  return parsed.data;
}

function toAiError(err: unknown): AiError {
  if (!(err instanceof LocalOcrError)) return new AiError('OCR failed', 'UPSTREAM', true, { cause: err });
  switch (err.code) {
    case 'TIMEOUT':
      return new AiError(err.message, 'TIMEOUT', true, { cause: err });
    case 'UNREACHABLE':
      return new AiError(err.message, 'UPSTREAM', true, { cause: err });
    case 'NOT_CONFIGURED':
    case 'BAD_INPUT':
      return new AiError(err.message, 'NOT_SUPPORTED', false, { cause: err });
    case 'INVALID_RESPONSE':
      return new AiError(err.message, 'INVALID_OUTPUT', false, { cause: err });
    case 'HTTP':
      if (err.status === 429) return new AiError(err.message, 'RATE_LIMITED', true, { cause: err });
      if (err.status !== undefined && err.status < 500)
        return new AiError(err.message, 'REFUSED', false, { cause: err });
      return new AiError(err.message, 'UPSTREAM', true, { cause: err });
  }
}
