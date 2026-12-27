import { parsePeriod, type Period } from '../../shared/utils/date-phrases.js';
import type { ConversationDeps, Ctx } from '../conversation/deps.js';
import type { IntentHandlers } from '../conversation/intent-handlers.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';

/** Everything a slash-command handler may use. */
export interface CommandInvocation {
  ctx: Ctx;
  /** Command name as typed, lower-cased ("pause", "pdf", …) - lets aliases share a handler. */
  name: string;
  /** Text after the command, trimmed. */
  args: string;
  deps: ConversationDeps;
  intents: IntentHandlers;
}

export type CommandHandler = (c: CommandInvocation) => Promise<OutboundMessage[]> | OutboundMessage[];

export interface CommandSpec {
  /** Primary name first, then aliases. */
  names: readonly [string, ...string[]];
  run: CommandHandler;
}

export const ON = /^(on|yes|enable|start)$/i;
export const OFF = /^(off|no|disable|stop)$/i;

/** Resolves a period phrase that is known to be valid (built-in defaults). */
export function builtInPeriod(ctx: Ctx, phrase: string): Period {
  const r = parsePeriod(phrase, ctx.today);
  if (!r.ok) throw new Error(`bad built-in period ${phrase}`);
  return r.period;
}
