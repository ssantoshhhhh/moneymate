import { formatDate } from '../../shared/utils/dates.js';
import { emptyInterpretation } from '../ai/ai.contract.js';
import { text } from '../conversation/deps.js';
import type { CommandSpec } from './command.types.js';

/** Generate, list and resend reports. */
export const reportCommands: CommandSpec[] = [
  {
    names: ['report', 'pdf'],
    run: ({ ctx, name, args, intents }) => {
      const phrase = args || 'this month';
      const ai = emptyInterpretation('GET_REPORT');
      ai.period.text = phrase;
      ai.report.format = name === 'pdf' || /\bpdf\b/i.test(phrase) ? 'PDF' : 'XLSX';
      ai.report.scope = 'FULL';
      return intents.report(ctx, ai, phrase);
    },
  },
  {
    names: ['reports'],
    run: async ({ ctx, deps }) => {
      const list = await deps.reports.history(ctx.user.id);
      if (list.length === 0) return [text('No reports generated yet. Try /report')];
      const rows = list.map(
        (r, i) =>
          `${i + 1}. ${r.fileName} · ${r.status.toLowerCase()} · ${formatDate(r.createdAt.toISOString().slice(0, 10))}`,
      );
      return [
        text(
          [
            '📁 *Recent reports*',
            '',
            ...rows,
            '',
            'Resend one with /resend 1 (regenerated if your data changed).',
          ].join('\n'),
        ),
      ];
    },
  },
  {
    names: ['resend'],
    run: async ({ ctx, args, deps }) => {
      const list = await deps.reports.history(ctx.user.id);
      const r = list[(Number(args) || 1) - 1];
      if (!r) return [text('Which report? Type /reports to see the list.')];
      if (!deps.reports.available) return [text('Report generation is temporarily unavailable.')];
      await deps.reports.resend(ctx.user, r.id);
      return [text(`⏳ Preparing ${r.fileName} again…`)];
    },
  },
];
