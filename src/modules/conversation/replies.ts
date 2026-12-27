import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';

/**
 * All user-facing copy lives here so wording can be reviewed in one place.
 * WhatsApp formatting: *bold*, _italic_.
 */

export const BUTTON_IDS = {
  consentAccept: 'consent:accept',
  consentPrivacy: 'consent:privacy',
} as const;

/** First name only, stripped of WhatsApp formatting characters. */
export function displayName(fullName: string | null | undefined): string | undefined {
  const first = fullName
    ?.replace(/[*_~`]/g, '')
    .trim()
    .split(/\s+/)[0];
  return first ? first.slice(0, 30) : undefined;
}

const consentButtons = [
  { id: BUTTON_IDS.consentAccept, title: 'I agree' },
  { id: BUTTON_IDS.consentPrivacy, title: 'Privacy details' },
];

export function consentPrompt(name: string | undefined, returning: boolean): OutboundMessage {
  const body = returning
    ? 'Please accept the privacy notice first, so I can start keeping track of your money. ' +
      "I haven't saved anything from your messages yet."
    : `👋 Hi${name ? ` ${name}` : ''}! I'm *MoneyMate*, your personal finance manager on WhatsApp.\n\n` +
      'Before we start: I store the transactions and messages you send me so I can track your money for you. ' +
      'Your data is private to you. It is never shared or sold, and you can export or delete it at any time.\n\n' +
      'Tap *I agree* to continue.';
  return { kind: 'buttons', body, buttons: consentButtons };
}

export function privacyDetails(): OutboundMessage {
  return {
    kind: 'buttons',
    body:
      '🔒 *Privacy at MoneyMate*\n\n' +
      '• *What I store:* your WhatsApp number and name, the transactions, budgets and goals you tell me about, ' +
      'and your recent messages (for context).\n' +
      '• *How it is used:* only to answer you and build your reports. AI processing is used to understand ' +
      'your messages. Your data is never sold or used for ads.\n' +
      '• *Retention:* message text is deleted after 90 days; report files after 72 hours.\n' +
      '• *Your control:* export or permanently delete all your data at any time.\n\n' +
      'Tap *I agree* to continue.',
    buttons: consentButtons,
  };
}

export function welcome(name: string | undefined): OutboundMessage {
  return {
    kind: 'text',
    body: `✅ You're all set${name ? `, ${name}` : ''}!\n\n${helpBody()}`,
  };
}

export function help(): OutboundMessage {
  return { kind: 'text', body: helpBody() };
}

function helpBody(): string {
  return [
    '*MoneyMate* 💰 your personal finance manager on WhatsApp.',
    '',
    '*Record money* - one item, or your whole day, one per line:',
    '• "Paid 200 to groceries" · "Received 15000 as salary"',
    '• lunch 150',
    '  auto 60',
    '  groceries 420',
    '• Start with "Yesterday" to date every line below it',
    '',
    '*Ask:* "How much did I spend this month?" · "Show my last 10 transactions"',
    '*Plan:* "Set my food budget to 5000" · "Save 10000 for a laptop by June" · "My rent is 15000 every month on the 1st"',
    '*Reports:* "Generate my December 2026 report" (Excel) or "...in PDF"',
    '*Photos:* send a bill or a payment screenshot - add a caption like "ice cream" to say what it was for',
    '*Fix:* "undo" · "change category to Food" · "actually it was 250"',
    '',
    '*Commands:* /balance /today /week /month /income /expenses /history /categories /budget /goals /recurring /report /undo',
    '*Settings:* /menu (tap to change any setting) · /currency /timezone /daily /hourly /accounts /addaccount /addcategory',
    '*Your data:* /privacy /export /delete',
  ].join('\n');
}

export function notUnderstood(): OutboundMessage {
  return {
    kind: 'text',
    body:
      "Sorry, I didn't understand that. You can say things like:\n" +
      '• "Spent 250 on lunch"\n• "How much did I spend this week?"\n• "Generate my report for this month"\n\nType /help for everything I can do.',
  };
}

export function aiDegraded(): string {
  return '(My smart assistant is temporarily unavailable, so I used simple matching. Please check the details.)';
}

export function unknownCommand(command: string): OutboundMessage {
  return {
    kind: 'text',
    body: `I don't know the command ${command.slice(0, 30)}. Type /help to see what I can do.`,
  };
}

export function expiredButton(): OutboundMessage {
  return { kind: 'text', body: 'That option is no longer available. Type /help to see what I can do.' };
}

export function unsupportedMessage(): OutboundMessage {
  return { kind: 'text', body: 'Sorry, I can only read text messages for now. Please type your message.' };
}

export function slowDown(): OutboundMessage {
  return {
    kind: 'text',
    body: "You're sending messages very quickly. Please wait a minute and try again. I've paused for a moment.",
  };
}

export function processingError(): OutboundMessage {
  return {
    kind: 'text',
    body: "Sorry, something went wrong on my side and I couldn't process your last message. Please try again in a moment.",
  };
}
