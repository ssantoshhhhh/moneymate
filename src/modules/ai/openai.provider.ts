import type { Logger } from '../../shared/utils/logger.js';
import {
  aiInterpretationSchema,
  interpretationJsonSchema,
  receiptJsonSchema,
  receiptSchema,
  type AiInterpretation,
  type ReceiptExtraction,
} from './ai.contract.js';
import {
  AiError,
  type AiProvider,
  type InsightAnswer,
  type InsightToolbox,
  type InterpretInput,
} from './ai.provider.js';
import { insightSystemPrompt, interpretSystemPrompt, RECEIPT_PROMPT } from './prompts.js';

export interface OpenAiConfig {
  apiKey: string;
  model: string;
  transcriptionModel: string | undefined;
  baseUrl: string;
  timeoutMs: number;
}

type FetchFn = typeof fetch;

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | Array<Record<string, unknown>>;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

interface ChatResponse {
  choices?: Array<{ finish_reason?: string; message?: ChatMessage & { refusal?: string | null } }>;
}

const MAX_TOOL_ROUNDS = 4;

/**
 * OpenAI implementation (Chat Completions API with strict structured outputs
 * and function tools; Audio Transcriptions API for voice notes).
 * Message content is never logged.
 */
export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';
  readonly supportsVoice: boolean;
  readonly supportsReceipts = true;

  constructor(
    private readonly config: OpenAiConfig,
    private readonly logger: Logger,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.supportsVoice = Boolean(config.transcriptionModel);
  }

  async interpret(input: InterpretInput): Promise<AiInterpretation> {
    const messages: ChatMessage[] = [
      { role: 'system', content: interpretSystemPrompt(input) },
      ...input.recent.map((t) => ({ role: t.role, content: t.text }) as ChatMessage),
      { role: 'user', content: input.text },
    ];
    const res = await this.chat({
      messages,
      temperature: 0,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'moneymate_interpretation', strict: true, schema: interpretationJsonSchema },
      },
    });
    return this.parseStructured(res, (v) => aiInterpretationSchema.parse(v));
  }

  async extractReceipt(
    image: Buffer,
    mimeType: string,
    ctx: { today: string; currency: string },
  ): Promise<ReceiptExtraction> {
    const res = await this.chat({
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: `${RECEIPT_PROMPT}\nToday is ${ctx.today}. Default currency ${ctx.currency}.`,
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extract the receipt.' },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${image.toString('base64')}`, detail: 'high' },
            },
          ],
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'moneymate_receipt', strict: true, schema: receiptJsonSchema },
      },
    });
    return this.parseStructured(res, (v) => receiptSchema.parse(v));
  }

  async transcribe(audio: Buffer, mimeType: string): Promise<{ text: string }> {
    if (!this.config.transcriptionModel)
      throw new AiError('transcription model not configured', 'NOT_SUPPORTED', false);
    const form = new FormData();
    form.append('model', this.config.transcriptionModel);
    form.append('response_format', 'json');
    const ext = mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mpeg')
        ? 'mp3'
        : mimeType.includes('mp4')
          ? 'm4a'
          : 'ogg';
    form.append(
      'file',
      new Blob([new Uint8Array(audio)], { type: mimeType.split(';')[0] ?? mimeType }),
      `voice.${ext}`,
    );
    const body = (await this.request('/audio/transcriptions', form)) as { text?: unknown };
    if (typeof body.text !== 'string')
      throw new AiError('transcription missing text', 'INVALID_OUTPUT', true);
    return { text: body.text.trim() };
  }

  async answerInsight(
    question: string,
    ctx: { today: string; currency: string },
    tools: InsightToolbox,
  ): Promise<InsightAnswer> {
    const messages: ChatMessage[] = [
      { role: 'system', content: insightSystemPrompt(ctx.today, ctx.currency) },
      { role: 'user', content: question },
    ];
    const toolResults: unknown[] = [];
    const toolDefs = tools.definitions.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters, strict: true },
    }));

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const res = await this.chat({
        messages,
        temperature: 0.2,
        tools: toolDefs,
        tool_choice: round === MAX_TOOL_ROUNDS ? 'none' : 'auto',
      });
      const msg = res.choices?.[0]?.message;
      if (!msg) throw new AiError('empty completion', 'INVALID_OUTPUT', true);
      if (msg.tool_calls?.length) {
        messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });
        for (const call of msg.tool_calls) {
          let args: unknown;
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            args = {};
          }
          const result = await tools.execute(call.function.name, args);
          toolResults.push(result);
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
        continue;
      }
      const answer = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!answer) throw new AiError('empty answer', 'INVALID_OUTPUT', true);
      return { answer, toolResults };
    }
    throw new AiError('too many tool rounds', 'INVALID_OUTPUT', false);
  }

  private parseStructured<T>(res: ChatResponse, parse: (v: unknown) => T): T {
    const choice = res.choices?.[0];
    if (choice?.message?.refusal) throw new AiError('model refused', 'REFUSED', false);
    const content = choice?.message?.content;
    if (typeof content !== 'string') throw new AiError('missing structured content', 'INVALID_OUTPUT', true);
    try {
      return parse(JSON.parse(content));
    } catch (err) {
      this.logger.warn({ finish: choice?.finish_reason }, 'AI output failed schema validation');
      throw new AiError('AI output failed validation', 'INVALID_OUTPUT', true, { cause: err });
    }
  }

  private async chat(body: Record<string, unknown>): Promise<ChatResponse> {
    return (await this.request(
      '/chat/completions',
      JSON.stringify({ model: this.config.model, ...body }),
    )) as ChatResponse;
  }

  private async request(path: string, body: string | FormData): Promise<unknown> {
    const started = performance.now();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.config.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          ...(typeof body === 'string' && { 'content-type': 'application/json' }),
        },
        body,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new AiError(
        timeout ? 'AI request timed out' : 'AI request failed',
        timeout ? 'TIMEOUT' : 'UPSTREAM',
        true,
        {
          cause: err,
        },
      );
    }
    this.logger.debug(
      { path, status: res.status, ms: Math.round(performance.now() - started) },
      'openai call',
    );
    if (res.status === 429) throw new AiError('AI rate limited', 'RATE_LIMITED', true);
    if (!res.ok) throw new AiError(`AI upstream HTTP ${res.status}`, 'UPSTREAM', res.status >= 500);
    return res.json();
  }
}
