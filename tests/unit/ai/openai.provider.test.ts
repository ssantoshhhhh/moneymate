import { describe, expect, it } from 'vitest';
import { emptyInterpretation } from '../../../src/modules/ai/ai.contract.js';
import { AiError, type InterpretInput } from '../../../src/modules/ai/ai.provider.js';
import { OpenAiProvider } from '../../../src/modules/ai/openai.provider.js';
import { silentLogger } from '../../helpers/test-logger.js';

const config = {
  apiKey: 'sk-test',
  model: 'test-model',
  transcriptionModel: 'test-stt',
  baseUrl: 'https://ai.test/v1',
  timeoutMs: 1000,
};
const input: InterpretInput = {
  text: 'spent 200 on lunch',
  source: 'TEXT',
  today: '2026-12-26',
  localTime: '13:00',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  categories: { expense: ['Food'], income: ['Salary'] },
  accounts: [],
  pending: null,
  recent: [],
};

function fake(responses: (Response | Error)[]) {
  const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      headers: init.headers as Record<string, string>,
    });
    const r = responses.shift()!;
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const chat = (message: Record<string, unknown>) =>
  new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }), { status: 200 });

describe('OpenAiProvider', () => {
  it('requests strict structured output and validates it', async () => {
    const out = { ...emptyInterpretation('CREATE_TRANSACTION') };
    const { fn, calls } = fake([chat({ role: 'assistant', content: JSON.stringify(out) })]);
    const res = await new OpenAiProvider(config, silentLogger, fn).interpret(input);
    expect(res.intent).toBe('CREATE_TRANSACTION');
    const body = calls[0]!.body as {
      model: string;
      temperature: number;
      response_format: { type: string; json_schema: { strict: boolean } };
      messages: { role: string; content: string }[];
    };
    expect(calls[0]!.url).toBe('https://ai.test/v1/chat/completions');
    expect(calls[0]!.headers.authorization).toBe('Bearer sk-test');
    expect(body.model).toBe('test-model');
    expect(body.temperature).toBe(0);
    expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true } });
    expect(body.messages[0]!.content).toContain('NEVER invent an amount');
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'spent 200 on lunch' });
  });

  it('rejects output that violates the contract', async () => {
    const bad = { ...emptyInterpretation('CREATE_TRANSACTION'), intent: 'DROP_TABLE' };
    const { fn } = fake([chat({ role: 'assistant', content: JSON.stringify(bad) })]);
    await expect(new OpenAiProvider(config, silentLogger, fn).interpret(input)).rejects.toMatchObject({
      code: 'INVALID_OUTPUT',
    });
  });

  it('maps refusals, rate limits, 5xx and timeouts', async () => {
    const p = (r: Response | Error) =>
      new OpenAiProvider(config, silentLogger, fake([r]).fn).interpret(input);
    await expect(p(chat({ role: 'assistant', content: null, refusal: 'no' }))).rejects.toMatchObject({
      code: 'REFUSED',
      retryable: false,
    });
    await expect(p(new Response('{}', { status: 429 }))).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
    });
    await expect(p(new Response('{}', { status: 503 }))).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: true,
    });
    await expect(p(new Response('{}', { status: 400 }))).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: false,
    });
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    await expect(p(timeout)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('runs the tool-calling loop and returns grounded results', async () => {
    const { fn, calls } = fake([
      chat({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: {
              name: 'get_period_summary',
              arguments: '{"start_date":"2026-12-01","end_date":"2026-12-26"}',
            },
          },
        ],
      }),
      chat({ role: 'assistant', content: 'You spent ₹1,200 this month.' }),
    ]);
    const executed: unknown[] = [];
    const res = await new OpenAiProvider(config, silentLogger, fn).answerInsight(
      'how much?',
      { today: '2026-12-26', currency: 'INR' },
      {
        definitions: [
          {
            name: 'get_period_summary',
            description: 'd',
            parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
          },
        ],
        execute: async (name, args) => {
          executed.push([name, args]);
          return { expenses: '1200.00' };
        },
      },
    );
    expect(executed).toEqual([['get_period_summary', { start_date: '2026-12-01', end_date: '2026-12-26' }]]);
    expect(res).toEqual({ answer: 'You spent ₹1,200 this month.', toolResults: [{ expenses: '1200.00' }] });
    const second = calls[1]!.body as { messages: { role: string; tool_call_id?: string }[] };
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
  });

  it('transcribes audio via multipart upload', async () => {
    const { fn, calls } = fake([
      new Response(JSON.stringify({ text: ' spent 150 on lunch ' }), { status: 200 }),
    ]);
    const res = await new OpenAiProvider(config, silentLogger, fn).transcribe(
      Buffer.from('OggS'),
      'audio/ogg; codecs=opus',
    );
    expect(res.text).toBe('spent 150 on lunch');
    expect(calls[0]!.url).toBe('https://ai.test/v1/audio/transcriptions');
    const form = calls[0]!.body as FormData;
    expect(form.get('model')).toBe('test-stt');
    expect((form.get('file') as File).name).toBe('voice.ogg');
  });

  it('refuses transcription without a configured model', async () => {
    await expect(
      new OpenAiProvider({ ...config, transcriptionModel: undefined }, silentLogger, fake([]).fn).transcribe(
        Buffer.from('x'),
        'audio/ogg',
      ),
    ).rejects.toBeInstanceOf(AiError);
  });

  it('sends receipts as an inline image with a strict receipt schema', async () => {
    const receipt = {
      is_receipt: true,
      merchant: 'Cafe',
      total_amount: '450.00',
      currency: 'INR',
      date: '2026-12-25',
      tax_amount: null,
      payment_method: 'UPI',
      category: 'Food',
      items: [],
      confidence: 0.9,
    };
    const { fn, calls } = fake([chat({ role: 'assistant', content: JSON.stringify(receipt) })]);
    const res = await new OpenAiProvider(config, silentLogger, fn).extractReceipt(
      Buffer.from('jpg'),
      'image/jpeg',
      { today: '2026-12-26', currency: 'INR' },
    );
    expect(res.total_amount).toBe('450.00');
    const body = calls[0]!.body as { messages: { content: unknown }[] };
    expect(JSON.stringify(body.messages[1]!.content)).toContain('data:image/jpeg;base64,');
  });
});
