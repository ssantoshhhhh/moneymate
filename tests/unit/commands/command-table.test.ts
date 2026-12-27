import { describe, expect, it } from 'vitest';
import {
  ALL_COMMANDS,
  buildCommandTable,
  parseCommand,
} from '../../../src/modules/commands/command.router.js';
import type { CommandSpec } from '../../../src/modules/commands/command.types.js';

describe('slash command table', () => {
  it('registers every command and alias exactly once', () => {
    const table = buildCommandTable(ALL_COMMANDS);
    const names = ALL_COMMANDS.flatMap((c) => c.names);
    expect(table.size).toBe(names.length);
    for (const name of [
      'help',
      'menu',
      'today',
      'expense',
      'removebudget',
      'pause',
      'pdf',
      'resend',
      'addaccount',
    ])
      expect(table.has(name), name).toBe(true);
    for (const name of ['settings', 'daily', 'alerts', 'reminders', 'export', 'delete', 'canceldelete'])
      expect(table.has(name), name).toBe(true);
  });

  it('refuses two commands with the same name', () => {
    const run: CommandSpec['run'] = () => [];
    expect(() =>
      buildCommandTable([
        { names: ['report'], run },
        { names: ['pdf', 'report'], run },
      ]),
    ).toThrow(/duplicate slash command \/report/);
  });

  it('parses names case-insensitively and keeps the arguments', () => {
    expect(parseCommand('/HELP')).toEqual({ name: 'help', args: '' });
    expect(parseCommand('  /addaccount bank HDFC 25,000 ')).toEqual({
      name: 'addaccount',
      args: 'bank HDFC 25,000',
    });
    expect(parseCommand('help')).toBeNull();
  });
});
