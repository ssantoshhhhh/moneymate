import type { ReadinessReport } from '../health/health.service.js';
import {
  ago,
  amountCell,
  badge,
  card,
  fmtDay,
  fmtMoney,
  fmtTime,
  json,
  kpi,
  label,
  pageHead,
  pager,
  table,
  userLink,
  widthClass,
} from './admin.components.js';
import type { AdminRepository } from './admin.repository.js';
import { enumOptions, field, filterBar, schedule, select, type PageEnv } from './admin.pages.js';
import { html, type SafeHtml } from './html.js';

type R<K extends keyof AdminRepository> = Awaited<ReturnType<AdminRepository[K]>>;

export function accountsPage(p: R<'accounts'>): SafeHtml {
  return html`${pageHead('Accounts', 'Cash, bank, card and wallet accounts across all users')}
    <section class="card">
      ${table(
        [
          'Account',
          'User',
          'Type',
          ['Opening balance', 'num'],
          'Opening date',
          ['Transactions', 'num'],
          'Flags',
        ],
        p.rows.map(
          (a) =>
            html`<tr>
              <td><b>${a.name}</b></td>
              <td>${userLink(a.user)}</td>
              <td>${label(a.type)}</td>
              <td class="num">
                ${a.openingBalance ? fmtMoney(a.openingBalance, a.currency) : html`<span class="muted">unknown</span>`}
              </td>
              <td>${fmtDay(a.openingBalanceDate)}</td>
              <td class="num">${a._count.transactions}</td>
              <td>
                ${a.isDefault ? badge('Default', 'indigo') : ''} ${a.isArchived ? badge('Archived') : ''}
              </td>
            </tr>`,
        ),
        'No accounts yet.',
      )}
      ${pager(p, {}, '/accounts')}
    </section>`;
}

export function categoriesPage(rows: R<'categories'>): SafeHtml {
  const max = Math.max(1, ...rows.map((r) => r.used));
  return html`${pageHead('Categories', `${rows.filter((r) => r.isSystem).length} system · ${rows.filter((r) => !r.isSystem).length} custom`)}
    <section class="card">
      ${table(
        ['Name', 'Kind', 'Owner', 'Usage', ['Transactions', 'num'], 'Flags'],
        rows.map(
          (c) =>
            html`<tr>
              <td><b>${c.name}</b></td>
              <td>${badge(c.kind, c.kind === 'INCOME' ? 'green' : 'red')}</td>
              <td>${c.isSystem ? html`<span class="muted">System</span>` : userLink(c.user)}</td>
              <td class="col-bar">
                <div class="hbar-track"><div class="hbar-fill ${widthClass(c.used, max)}"></div></div>
              </td>
              <td class="num"><a href="/transactions?category=${c.id}">${c.used}</a></td>
              <td>${c.isArchived ? badge('Archived') : ''}</td>
            </tr>`,
        ),
      )}
    </section>`;
}

export function budgetsPage(p: R<'budgets'>): SafeHtml {
  return html`${pageHead('Budgets', 'Effective-dated monthly budgets; closed rows are history')}
    <section class="card">
      ${table(
        ['User', 'Category', 'Period', ['Amount', 'num'], 'From', 'To', 'State'],
        p.rows.map(
          (b) =>
            html`<tr>
              <td>${userLink(b.user)}</td>
              <td>${b.category?.name ?? html`<b>Overall</b>`}</td>
              <td>${label(b.period)}</td>
              <td class="num">${fmtMoney(b.amount, b.currency)}</td>
              <td>${fmtDay(b.effectiveFrom)}</td>
              <td>${fmtDay(b.effectiveTo)}</td>
              <td>${b.effectiveTo ? badge('Closed') : badge('ACTIVE')}</td>
            </tr>`,
        ),
        'No budgets yet.',
      )}
      ${pager(p, {}, '/budgets')}
    </section>`;
}

export function recurringPage(p: R<'recurring'>): SafeHtml {
  return html`${pageHead('Recurring transactions', 'Schedules only - occurrences appear as transactions with source Recurring')}
    <section class="card">
      ${table(
        [
          'Description',
          'User',
          'Category',
          'Schedule',
          'Mode',
          'Status',
          'Next run',
          'Last run',
          ['Amount', 'num'],
        ],
        p.rows.map(
          (r) =>
            html`<tr>
              <td>
                <b>${r.description}</b>${r.merchant ? html`<div class="muted">${r.merchant}</div>` : ''}
              </td>
              <td>${userLink(r.user)}</td>
              <td>${r.category?.name ?? '—'}</td>
              <td>
                ${schedule(r.frequency, r.interval)}
                <div class="muted">
                  from ${fmtDay(r.startDate)}${r.endDate ? ` to ${fmtDay(r.endDate)}` : ''}
                </div>
              </td>
              <td>${badge(r.mode, 'blue')}</td>
              <td>${badge(r.status)}</td>
              <td class="nowrap">${fmtDay(r.nextRunDate)}</td>
              <td class="nowrap muted">${fmtDay(r.lastRunDate)}</td>
              ${amountCell(r.amount, r.currency, r.type)}
            </tr>`,
        ),
        'No recurring schedules yet.',
      )}
      ${pager(p, {}, '/recurring')}
    </section>`;
}

export function goalsPage(p: R<'goals'>): SafeHtml {
  return html`${pageHead('Savings goals')}
    <section class="card">
      ${table(
        [
          'Goal',
          'User',
          'Status',
          'Progress',
          ['Saved', 'num'],
          ['Target', 'num'],
          'Target date',
          ['Contributions', 'num'],
        ],
        p.rows.map((g) => {
          const pct =
            Number(g.targetAmount) > 0
              ? Math.round((Number(g.currentAmount) / Number(g.targetAmount)) * 100)
              : 0;
          return html`<tr>
            <td><b>${g.name}</b></td>
            <td>${userLink(g.user)}</td>
            <td>${badge(g.status)}</td>
            <td class="col-bar">
              <div class="hbar-track"><div class="hbar-fill ${widthClass(pct, 100)}"></div></div>
              <div class="muted">${pct}%</div>
            </td>
            <td class="num">${fmtMoney(g.currentAmount, g.currency)}</td>
            <td class="num">${fmtMoney(g.targetAmount, g.currency)}</td>
            <td>${fmtDay(g.targetDate)}</td>
            <td class="num">${g._count.contributions}</td>
          </tr>`;
        }),
        'No savings goals yet.',
      )}
      ${pager(p, {}, '/goals')}
    </section>`;
}

export function reportsPage(p: R<'reports'>, env: PageEnv): SafeHtml {
  return html`${pageHead('Generated reports', 'Excel / PDF reports sent over WhatsApp')}
    <section class="card">
      ${table(
        ['Created', 'User', 'Report', 'Range', 'Status', ['Size', 'num'], 'Expires'],
        p.rows.map(
          (r) =>
            html`<tr>
              <td class="nowrap">${fmtTime(r.createdAt, env.timezone)}</td>
              <td>${userLink(r.user)}</td>
              <td>
                ${label(r.type)} ·
                ${r.format}${r.scope !== 'FULL' ? html` <span class="muted">(${label(r.scope)})</span>` : ''}
                <div class="muted mono">${r.fileName}</div>
              </td>
              <td class="nowrap">${fmtDay(r.startDate)} → ${fmtDay(r.endDate)}</td>
              <td>
                ${badge(r.status)}${r.errorMessage ? html`<div class="amount-out clip">${r.errorMessage}</div>` : ''}
              </td>
              <td class="num">${r.fileSizeBytes ? `${(r.fileSizeBytes / 1024).toFixed(1)} KB` : '—'}</td>
              <td class="nowrap muted">${r.expiresAt ? ago(r.expiresAt) : '—'}</td>
            </tr>`,
        ),
        'No reports generated yet.',
      )}
      ${pager(p, {}, '/reports')}
    </section>`;
}

export function notificationsPage(p: R<'notifications'>, env: PageEnv): SafeHtml {
  return html`${pageHead('Notifications', 'Scheduled summaries, budget alerts, reminders and milestones')}
    <section class="card">
      ${table(
        ['Created', 'User', 'Type', 'Status', 'Sent', 'Dedupe key', 'Error'],
        p.rows.map(
          (n) =>
            html`<tr>
              <td class="nowrap">${fmtTime(n.createdAt, env.timezone)}</td>
              <td>${userLink(n.user)}</td>
              <td>${label(n.type)}</td>
              <td>${badge(n.status)}</td>
              <td class="nowrap">${fmtTime(n.sentAt, env.timezone)}</td>
              <td class="mono clip">${n.dedupeKey}</td>
              <td class="amount-out">${n.error ?? ''}</td>
            </tr>`,
        ),
        'No notifications yet.',
      )}
      ${pager(p, {}, '/notifications')}
    </section>`;
}

export function conversationsPage(rows: R<'conversations'>, env: PageEnv, now: Date = new Date()): SafeHtml {
  return html`${pageHead('Conversation states', 'Pending confirmations and clarifications (one per user)')}
    <section class="card">
      ${table(
        ['User', 'Kind', 'Intent', 'Updated', 'Expires', 'Payload'],
        rows.map(
          (s) =>
            html`<tr>
              <td>${userLink(s.user)}</td>
              <td>${badge(s.kind, 'amber')}</td>
              <td class="mono">${s.intent}</td>
              <td class="nowrap">${fmtTime(s.updatedAt, env.timezone)}</td>
              <td class="nowrap">${s.expiresAt > now ? ago(s.expiresAt, now) : badge('EXPIRED')}</td>
              <td>
                <details>
                  <summary>View payload (v${s.payloadVersion})</summary>
                  ${json(s.payload)}
                </details>
              </td>
            </tr>`,
        ),
        'No open conversations.',
      )}
    </section>`;
}

export function auditPage(
  p: R<'audit'>,
  f: { user?: string | undefined; entity?: string | undefined; action?: string | undefined },
  entities: string[],
  env: PageEnv,
): SafeHtml {
  return html`${pageHead('Audit log', 'Append-only history of every financial change')}
    <section class="card">
      ${filterBar(
        '/audit',
        [
          field(
            'Entity',
            'entity',
            select(
              'entity',
              entities.map((e) => ({ value: e, label: e })),
              f.entity,
            ),
          ),
          field(
            'Action',
            'action',
            select(
              'action',
              enumOptions(['CREATE', 'UPDATE', 'DELETE', 'RESTORE', 'EXPORT', 'ACCOUNT_DELETION']),
              f.action,
            ),
          ),
        ],
        f.user ? html`<input type="hidden" name="user" value="${f.user}" />` : undefined,
      )}
      ${table(
        ['When', 'User', 'Actor', 'Action', 'Entity', 'Before', 'After'],
        p.rows.map(
          (a) =>
            html`<tr>
              <td class="nowrap">${fmtTime(a.createdAt, env.timezone)}</td>
              <td>${userLink(a.user)}</td>
              <td>${label(a.actor)}</td>
              <td>${badge(a.action)}</td>
              <td>
                ${a.entityType === 'Transaction' || a.entityType === 'transaction' ? html`<a class="mono" href="/transactions/${a.entityId}">${a.entityType}</a>` : html`<span class="mono">${a.entityType}</span>`}
                <div class="muted mono">${a.entityId.slice(0, 8)}</div>
              </td>
              <td>
                ${
                  a.before
                    ? html`<details>
                        <summary>View</summary>
                        ${json(a.before)}
                      </details>`
                    : '—'
                }
              </td>
              <td>
                ${
                  a.after
                    ? html`<details>
                        <summary>View</summary>
                        ${json(a.after)}
                      </details>`
                    : '—'
                }
              </td>
            </tr>`,
        ),
        'No audit entries match.',
      )}
      ${pager(p, f, '/audit')}
    </section>`;
}

export interface SystemInfo {
  readiness: ReadinessReport;
  queues: { name: string; counts: Record<string, number> }[] | null;
  config: [string, string][];
  tables: Record<string, number>;
  uptimeSeconds: number;
}

export function systemPage(s: SystemInfo): SafeHtml {
  const up = s.uptimeSeconds;
  const uptime =
    up >= 86400
      ? `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h`
      : `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
  return html`${pageHead('System', 'Service health, queues and non-secret configuration')}
    <div class="grid kpis">
      ${kpi('Readiness', label(s.readiness.status), `checked ${fmtTime(new Date(s.readiness.checkedAt), 'UTC')} UTC`, s.readiness.status === 'ok' ? 'green' : 'red')}
      ${kpi('API uptime', uptime)}
      ${kpi('Failed jobs', String(s.queues?.reduce((n, q) => n + (q.counts.failed ?? 0), 0) ?? '—'), 'kept 7 days for inspection')}
    </div>
    <div class="grid halves">
      ${card(
        'Dependencies',
        table(
          ['Dependency', 'Status', ['Latency', 'num'], 'Critical', 'Error'],
          s.readiness.dependencies.map(
            (d) =>
              html`<tr>
                <td><b>${d.name}</b></td>
                <td>${badge(d.status)}</td>
                <td class="num">${d.latencyMs} ms</td>
                <td>${d.critical ? 'Yes' : 'No'}</td>
                <td class="amount-out">${d.error ?? ''}</td>
              </tr>`,
          ),
        ),
        { flush: true },
      )}
      ${card(
        'Queues (BullMQ)',
        s.queues
          ? table(
              [
                'Queue',
                ['Waiting', 'num'],
                ['Active', 'num'],
                ['Delayed', 'num'],
                ['Completed', 'num'],
                ['Failed', 'num'],
              ],
              s.queues.map(
                (q) =>
                  html`<tr>
                    <td class="mono">${q.name}</td>
                    <td class="num">${q.counts.waiting ?? 0}</td>
                    <td class="num">${q.counts.active ?? 0}</td>
                    <td class="num">${q.counts.delayed ?? 0}</td>
                    <td class="num">${q.counts.completed ?? 0}</td>
                    <td class="num ${q.counts.failed ? 'amount-out' : ''}">${q.counts.failed ?? 0}</td>
                  </tr>`,
              ),
            )
          : html`<div class="empty">Queue stats unavailable.</div>`,
        { flush: true },
      )}
      ${card(
        'Configuration',
        html`<dl class="props">
          ${s.config.map(
            ([k, v]) =>
              html`<dt class="mono">${k}</dt>
                <dd>${v}</dd>`,
          )}
        </dl>`,
      )}
      ${card(
        'Table sizes',
        table(
          ['Table', ['Rows', 'num']],
          Object.entries(s.tables).map(
            ([k, v]) =>
              html`<tr>
                <td>${label(k.toUpperCase())}</td>
                <td class="num">${v.toLocaleString('en-IN')}</td>
              </tr>`,
          ),
        ),
        { flush: true },
      )}
    </div>`;
}

export function loginPage(opts: { error?: string; next: string; cssHref: string }): string {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <title>Sign in · MoneyMate Admin</title>
        <link rel="stylesheet" href="${opts.cssHref}" />
      </head>
      <body>
        <div class="login-page">
          <form class="login-card" method="post" action="/login">
            <div class="brand">
              <div class="brand-mark">₹</div>
              <div>MoneyMate<small>Admin console</small></div>
            </div>
            <h1>Sign in</h1>
            <p>Read-only access to all MoneyMate data.</p>
            ${opts.error ? html`<div class="alert">${opts.error}</div>` : ''}
            <input type="hidden" name="next" value="${opts.next}" />
            <input
              type="password"
              name="password"
              placeholder="Admin password"
              autocomplete="current-password"
              autofocus
              required
            />
            <button class="btn primary" type="submit">Sign in</button>
          </form>
        </div>
      </body>
    </html>`.value;
}
