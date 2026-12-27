import { createHash } from 'node:crypto';
import { receiptSchema, type AiInterpretation, type ReceiptExtraction } from './ai.contract.js';
import { AiError, type InsightAnswer, type InterpretInput } from './ai.provider.js';
import { RulesAiProvider } from './rules.provider.js';

/**
 * Test provider (AI_PROVIDER=mock): the rules engine plus media fixtures.
 *
 * - interpret(): the rule-based interpreter.
 * - transcribe()/extractReceipt(): return fixtures registered for the media
 *   bytes, or bytes that start with "TRANSCRIPT:" / "RECEIPT:" + JSON (so a
 *   developer can simulate voice notes and receipts locally). Anything else
 *   fails honestly with NOT_SUPPORTED - it never pretends to understand audio.
 * - answerInsight(): not supported, so the deterministic insights are used.
 */
export class MockAiProvider extends RulesAiProvider {
  override readonly name = 'mock';
  override readonly supportsVoice = true;
  override readonly supportsReceipts = true;
  private readonly transcripts = new Map<string, string>();
  private readonly receipts = new Map<string, ReceiptExtraction>();
  failNextInterpret: AiError | null = null;

  static key(data: Buffer): string {
    return createHash('sha256').update(data).digest('hex');
  }

  registerTranscript(audio: Buffer, text: string): void {
    this.transcripts.set(MockAiProvider.key(audio), text);
  }

  registerReceipt(image: Buffer, extraction: ReceiptExtraction): void {
    this.receipts.set(MockAiProvider.key(image), extraction);
  }

  override async interpret(input: InterpretInput): Promise<AiInterpretation> {
    if (this.failNextInterpret) {
      const e = this.failNextInterpret;
      this.failNextInterpret = null;
      throw e;
    }
    return super.interpret(input);
  }

  override async transcribe(audio: Buffer): Promise<{ text: string }> {
    const fixture = this.transcripts.get(MockAiProvider.key(audio));
    if (fixture !== undefined) return { text: fixture };
    const s = audio.subarray(0, 4096).toString('utf8');
    if (s.startsWith('TRANSCRIPT:')) return { text: s.slice('TRANSCRIPT:'.length).trim() };
    throw new AiError('mock provider cannot transcribe real audio', 'NOT_SUPPORTED', false);
  }

  override async extractReceipt(image: Buffer): Promise<ReceiptExtraction> {
    const fixture = this.receipts.get(MockAiProvider.key(image));
    if (fixture) return fixture;
    const s = image.subarray(0, 8192).toString('utf8');
    if (s.startsWith('RECEIPT:')) return receiptSchema.parse(JSON.parse(s.slice('RECEIPT:'.length)));
    throw new AiError('mock provider cannot read real images', 'NOT_SUPPORTED', false);
  }

  override async answerInsight(): Promise<InsightAnswer> {
    throw new AiError('mock provider has no language model', 'NOT_SUPPORTED', false);
  }
}
