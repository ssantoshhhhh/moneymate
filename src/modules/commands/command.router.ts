import { AppError } from '../../shared/errors/app-error.js';
import { text, type ConversationDeps, type Ctx } from '../conversation/deps.js';
import type { IntentHandlers } from '../conversation/intent-handlers.js';
import * as replies from '../conversation/replies.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import { accountCommands } from './account.commands.js';
import type { CommandHandler, CommandInvocation, CommandSpec } from './command.types.js';
import { menuCommands, selectMenu } from './menu.commands.js';
import { planningCommands } from './planning.commands.js';
import { privacyCommands } from './privacy.commands.js';
import { reportCommands } from './report.commands.js';
import { settingsCommands } from './settings.commands.js';
import { summaryCommands } from './summary.commands.js';

export interface ParsedCommand {
  name: string;
  args: string;
}

export function parseCommand(input: string): ParsedCommand | null {
  const m = /^\/([a-z]+)\b\s*(.*)$/is.exec(input.trim());
  if (!m?.[1]) return null;
  return { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() };
}

export const ALL_COMMANDS: readonly CommandSpec[] = [
  ...summaryCommands,
  ...menuCommands,
  ...planningCommands,
  ...reportCommands,
  ...accountCommands,
  ...settingsCommands,
  ...privacyCommands,
];

/** name/alias -> handler; refuses duplicate names so two commands can never shadow each other. */
export function buildCommandTable(specs: readonly CommandSpec[]): ReadonlyMap<string, CommandHandler> {
  const table = new Map<string, CommandHandler>();
  for (const spec of specs) {
    for (const name of spec.names) {
      if (table.has(name)) throw new Error(`duplicate slash command /${name}`);
      table.set(name, spec.run);
    }
  }
  return table;
}

const COMMAND_TABLE = buildCommandTable(ALL_COMMANDS);

/**
 * Slash commands: deterministic shortcuts that never go through the AI layer.
 * Each command lives in a small handler in one of the *.commands.ts modules.
 */
export class CommandRouter {
  constructor(
    private readonly d: ConversationDeps,
    private readonly h: IntentHandlers,
  ) {}

  async handle(ctx: Ctx, cmd: ParsedCommand): Promise<OutboundMessage[]> {
    const run = COMMAND_TABLE.get(cmd.name);
    if (!run) return [replies.unknownCommand(`/${cmd.name}`)];
    return this.safely(() => run(this.invocation(ctx, cmd)));
  }

  /** A row tapped in the /menu list ("menu:<key>"). */
  async selectMenu(ctx: Ctx, key: string): Promise<OutboundMessage[]> {
    return this.safely(() =>
      selectMenu(this.invocation(ctx, { name: 'menu', args: key }), key, (name, args) =>
        this.handle(ctx, { name, args }),
      ),
    );
  }

  private invocation(ctx: Ctx, cmd: ParsedCommand): CommandInvocation {
    return { ctx, name: cmd.name, args: cmd.args, deps: this.d, intents: this.h };
  }

  private async safely(fn: () => Promise<OutboundMessage[]> | OutboundMessage[]): Promise<OutboundMessage[]> {
    try {
      return await fn();
    } catch (err) {
      // Validation / conflict errors carry user-safe messages.
      if (err instanceof AppError && err.expose) return [text(err.message)];
      throw err;
    }
  }
}
