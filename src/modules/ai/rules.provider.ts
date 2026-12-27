import type { AiInterpretation, ReceiptExtraction } from './ai.contract.js';
import { AiError, type AiProvider, type InsightAnswer, type InterpretInput } from './ai.provider.js';
import { interpretRuleBased } from './rule-based.interpreter.js';

/**
 * Production default (AI_PROVIDER=rules): deterministic, in-process message
 * understanding. No external service, no data leaves the server, same input
 * always gives the same result. Voice notes and receipt photos are not
 * supported without an external model; insights use the deterministic engine.
 */
export class RulesAiProvider implements AiProvider {
  readonly name: string = 'rules';
  readonly supportsVoice: boolean = false;
  readonly supportsReceipts: boolean = false;

  async interpret(input: InterpretInput): Promise<AiInterpretation> {
    return interpretRuleBased(input);
  }

  async transcribe(_audio: Buffer, _mimeType?: string): Promise<{ text: string }> {
    throw new AiError('voice notes need an external speech-to-text model', 'NOT_SUPPORTED', false);
  }

  async extractReceipt(
    _image: Buffer,
    _mimeType?: string,
    _ctx?: { today: string; currency: string },
  ): Promise<ReceiptExtraction> {
    throw new AiError('receipt scanning needs an external vision model', 'NOT_SUPPORTED', false);
  }

  async answerInsight(): Promise<InsightAnswer> {
    throw new AiError('no language model configured', 'NOT_SUPPORTED', false);
  }
}
