import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';

/**
 * WhatsApp message templates used for business-initiated messages outside the
 * 24-hour customer-service window. These definitions are the single source of
 * truth: `npm run whatsapp:templates -- --create` submits them to Meta, and
 * `buildTemplate()` refuses to send a template with the wrong number of
 * parameters or buttons.
 */
export interface TemplateDefinition {
  name: string;
  category: 'UTILITY';
  language: string;
  body: string;
  /** Example values, one per {{n}} placeholder (required by Meta for review). */
  example: string[];
  /** Quick-reply buttons; payloads are supplied at send time. */
  quickReplies?: string[];
  footer?: string;
}

export const TEMPLATE_DEFINITIONS = {
  daily_summary: {
    name: 'daily_summary',
    category: 'UTILITY',
    language: 'en',
    body: 'Your MoneyMate summary for {{1}}: income {{2}}, expenses {{3}}, {{4}} transaction(s). Reply to see details or add anything you missed.',
    example: ['26-12-2026', '₹0', '₹1,240', '5'],
    footer: 'Turn off with /daily off',
  },
  monthly_summary: {
    name: 'monthly_summary',
    category: 'UTILITY',
    language: 'en',
    body: 'Your MoneyMate summary for {{1}} is ready: income {{2}}, expenses {{3}}, net cash flow {{4}}. Reply "report" for the full Excel workbook.',
    example: ['November 2026', '₹35,000', '₹18,500', '₹16,500'],
    footer: 'Turn off with /monthly off',
  },
  budget_alert: {
    name: 'budget_alert',
    category: 'UTILITY',
    language: 'en',
    body: 'Budget alert: you have used {{2}} of your {{1}} budget ({{3}} of {{4}}).',
    example: ['Food', '80%', '₹4,000', '₹5,000'],
    footer: 'Turn off with /alerts off',
  },
  recurring_confirm: {
    name: 'recurring_confirm',
    category: 'UTILITY',
    language: 'en',
    body: 'Did your scheduled payment "{{1}}" of {{2}} happen on {{3}}? Tap a button so I can keep your records accurate.',
    example: ['Rent', '₹15,000', '01-01-2027'],
    quickReplies: ['Yes, record it', 'Skip'],
  },
  recurring_upcoming: {
    name: 'recurring_upcoming',
    category: 'UTILITY',
    language: 'en',
    body: 'Reminder: "{{1}}" of {{2}} is due on {{3}}.',
    example: ['Internet bill', '₹799', '05-01-2027'],
    footer: 'Turn off with /reminders off',
  },
  recurring_recorded: {
    name: 'recurring_recorded',
    category: 'UTILITY',
    language: 'en',
    body: 'I recorded your recurring transaction "{{1}}" of {{2}} for {{3}}. Reply "undo" if it did not happen.',
    example: ['Netflix', '₹649', '05-01-2027'],
  },
  /** Owner alert from scripts/start.sh when the 24-hour window is closed. */
  service_restarted: {
    name: 'service_restarted',
    category: 'UTILITY',
    language: 'en',
    body: 'MoneyMate was restarted on {{1}}. Status: {{2}}. Reply here anytime to record transactions.',
    example: ['27-12-2026 15:04', 'all services healthy, webhook connected'],
  },
} as const satisfies Record<string, TemplateDefinition>;

export type TemplateName = keyof typeof TEMPLATE_DEFINITIONS;

export function placeholderCount(body: string): number {
  const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
}

export class TemplateMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateMismatchError';
  }
}

/** Builds a template message, validating parameters and button payloads against the definition. */
export function buildTemplate(
  name: TemplateName,
  params: string[],
  buttonPayloads: string[] = [],
): Extract<OutboundMessage, { kind: 'template' }> {
  const def: TemplateDefinition = TEMPLATE_DEFINITIONS[name];
  const expected = placeholderCount(def.body);
  if (params.length !== expected) {
    throw new TemplateMismatchError(`template ${name} expects ${expected} parameters, got ${params.length}`);
  }
  const buttons = def.quickReplies?.length ?? 0;
  if (buttonPayloads.length !== buttons) {
    throw new TemplateMismatchError(
      `template ${name} expects ${buttons} button payloads, got ${buttonPayloads.length}`,
    );
  }
  // Template parameters may not contain newlines/tabs or 4+ consecutive spaces (Meta rule).
  const clean = params.map(
    (p) =>
      p
        .replace(/[\n\t]+/g, ' ')
        .replace(/ {4,}/g, '   ')
        .trim()
        .slice(0, 1024) || '-',
  );
  return {
    kind: 'template',
    name: def.name,
    languageCode: def.language,
    bodyParameters: clean,
    ...(buttonPayloads.length > 0 && { buttonPayloads }),
  };
}

/** Payload for POST /{WABA_ID}/message_templates. */
export function toMetaTemplateCreate(def: TemplateDefinition): Record<string, unknown> {
  const components: Record<string, unknown>[] = [
    { type: 'BODY', text: def.body, example: { body_text: [def.example] } },
  ];
  if (def.footer) components.push({ type: 'FOOTER', text: def.footer });
  if (def.quickReplies?.length) {
    components.push({
      type: 'BUTTONS',
      buttons: def.quickReplies.map((text) => ({ type: 'QUICK_REPLY', text })),
    });
  }
  return { name: def.name, language: def.language, category: def.category, components };
}
