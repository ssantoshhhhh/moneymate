import { buttons, text } from '../conversation/deps.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import type { CommandInvocation, CommandSpec } from './command.types.js';

const EXPORT_FILE = 'MoneyMate_Data_Export.json';

/** Also queues a full-history Excel workbook when the reporting service is up. */
async function queueFullHistoryWorkbook({ ctx, deps }: CommandInvocation): Promise<boolean> {
  if (!deps.reports.available) return false;
  const first = await deps.db.transaction.findFirst({
    where: { userId: ctx.user.id, deletedAt: null },
    orderBy: { transactionDate: 'asc' },
    select: { transactionDate: true },
  });
  if (!first) return false;
  await deps.reports.request(ctx.user, {
    type: 'CUSTOM',
    scope: 'FULL',
    format: 'XLSX',
    start: first.transactionDate.toISOString().slice(0, 10),
    end: ctx.today,
    categoryId: null,
    categoryName: null,
  });
  return true;
}

/** Data export and account deletion. */
export const privacyCommands: CommandSpec[] = [
  {
    names: ['export'],
    run: async (c) => {
      const data = await c.deps.privacy.exportData(c.ctx.user);
      const { mediaId } = await c.deps.provider.uploadMedia(data, 'text/plain', EXPORT_FILE);
      const out: OutboundMessage[] = [
        {
          kind: 'document',
          mediaId,
          filename: EXPORT_FILE,
          caption: '📦 Your complete MoneyMate data export (JSON). Keep it somewhere safe.',
        },
      ];
      if (await queueFullHistoryWorkbook(c))
        out.push(text('I am also preparing an Excel workbook of your full history.'));
      return out;
    },
  },
  {
    names: ['delete'],
    run: async ({ ctx, deps }) => {
      const st = await deps.state.set(ctx.user.id, 'DELETE_ACCOUNT', { type: 'delete_account' });
      return [
        buttons(
          '⚠️ *Delete your MoneyMate account?*\n\nAll your transactions, budgets, goals, reports and messages will be permanently erased after a 7-day grace period. You can export your data first with /export.',
          [
            { id: `cs:${st.id}:yes`, title: '🗑️ Delete everything' },
            { id: `cs:${st.id}:no`, title: 'Keep my account' },
          ],
        ),
      ];
    },
  },
  {
    names: ['canceldelete'],
    run: async ({ ctx, deps }) => {
      const ok = await deps.privacy.cancelDeletion(ctx.user);
      return [
        text(
          ok
            ? '✅ Deletion cancelled. Your account and data are safe.'
            : "Your account isn't scheduled for deletion.",
        ),
      ];
    },
  },
];
