import { fromDbDate, formatDate } from '../../shared/utils/dates.js';
import { formatMoney, money } from '../../shared/utils/money.js';
import { PAGE_SIZE, type ScopedUser } from './admin.repository.js';
import { html, qs, raw, type SafeHtml } from './html.js';

/** Presentation helpers shared by every admin page. */

export interface NavCounts {
  users: number;
  transactions: number;
  messages: number;
  accounts: number;
  categories: number;
  budgets: number;
  recurring: number;
  goals: number;
  reports: number;
  notifications: number;
  audit: number;
}

/**
 * Which data the portal shows: one account, all accounts combined, or nothing
 * yet (before an account is picked).
 */
export type Scope = { kind: 'user'; user: ScopedUser } | { kind: 'all' } | null;

export interface LayoutContext {
  version: string;
  timezone: string;
  env: string;
  counts: NavCounts;
  cssHref: string;
  scope: Scope;
}

type NavGroup = { group: string; items: { href: string; label: string; count?: keyof NavCounts }[] };

const ADMIN_NAV: NavGroup = {
  group: 'Admin',
  items: [
    { href: '/select', label: 'Switch account' },
    { href: '/system', label: 'System' },
  ],
};

function navFor(scope: Scope): NavGroup[] {
  if (!scope) return [ADMIN_NAV];
  const people =
    scope.kind === 'user'
      ? { href: '/profile', label: 'Profile' }
      : { href: '/users', label: 'Users', count: 'users' as const };
  return [{ group: 'Overview', items: [{ href: '/', label: 'Dashboard' }, people] }, ...DATA_NAV, ADMIN_NAV];
}

const DATA_NAV: NavGroup[] = [
  {
    group: 'Data',
    items: [
      { href: '/transactions', label: 'Transactions', count: 'transactions' },
      { href: '/messages', label: 'Messages', count: 'messages' },
      { href: '/accounts', label: 'Money accounts', count: 'accounts' },
      { href: '/categories', label: 'Categories', count: 'categories' },
    ],
  },
  {
    group: 'Planning',
    items: [
      { href: '/budgets', label: 'Budgets', count: 'budgets' },
      { href: '/recurring', label: 'Recurring', count: 'recurring' },
      { href: '/goals', label: 'Savings goals', count: 'goals' },
    ],
  },
  {
    group: 'Operations',
    items: [
      { href: '/reports', label: 'Reports', count: 'reports' },
      { href: '/notifications', label: 'Notifications', count: 'notifications' },
      { href: '/conversations', label: 'Conversations' },
      { href: '/audit', label: 'Audit log', count: 'audit' },
    ],
  },
];

export function initials(name: string | null, fallback: string): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback.slice(-2);
  return words
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join('');
}

function accountBox(scope: Scope): SafeHtml {
  if (!scope)
    return html`<a class="account-box" href="/select">
      <span class="avatar">?</span
      ><span class="who"><b>No account selected</b><small>Pick one to start</small></span>
    </a>`;
  if (scope.kind === 'all')
    return html`<a class="account-box" href="/select" title="Switch account">
      <span class="avatar all">∑</span><span class="who"><b>All accounts</b><small>Combined view</small></span
      ><span class="switch">Switch</span>
    </a>`;
  const u = scope.user;
  return html`<a class="account-box" href="/select" title="Switch account">
    <span class="avatar">${initials(u.fullName, u.phoneNumber)}</span
    ><span class="who"><b>${u.fullName || u.phoneNumber}</b><small>${u.phoneNumber}</small></span
    ><span class="switch">Switch</span>
  </a>`;
}

const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

export function layout(
  ctx: LayoutContext,
  page: { title: string; active: string; crumbs?: SafeHtml; body: SafeHtml },
): string {
  const nav = navFor(ctx.scope).map(
    (g) =>
      html`<div class="nav-group">${g.group}</div>
        ${g.items.map(
          (i) =>
            html`<a href="${i.href}" class="${i.href === page.active ? 'active' : ''}"
              ><span>${i.label}</span
              >${i.count ? html`<span class="count">${compact.format(ctx.counts[i.count])}</span>` : ''}</a
            >`,
        )}`,
  );
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <title>${page.title} · MoneyMate Admin</title>
        <link rel="stylesheet" href="${ctx.cssHref}" />
      </head>
      <body>
        <div class="shell">
          <aside class="side">
            <div class="brand">
              <div class="brand-mark">₹</div>
              <div>MoneyMate<small>Admin console</small></div>
            </div>
            <div class="account-label">Account</div>
            ${accountBox(ctx.scope)}
            <nav class="nav">${nav}</nav>
          </aside>
          <div class="main">
            <header class="topbar">
              <div class="crumbs">${page.crumbs ?? html`<b>${page.title}</b>`}</div>
              <div class="top-right">
                <span class="env-pill">${ctx.env}</span>
                <span
                  >v${ctx.version} ·
                  ${ctx.scope?.kind === 'user' ? ctx.scope.user.timezone : ctx.timezone}</span
                >
                <form method="post" action="/logout">
                  <button class="link-btn" type="submit">Sign out</button>
                </form>
              </div>
            </header>
            <main class="content">${page.body}</main>
          </div>
        </div>
      </body>
    </html>`.value;
}

export function crumbs(...parts: (string | [string, string])[]): SafeHtml {
  return html`${parts.map((p, i) => {
    const sep = i > 0 ? html` / ` : '';
    return typeof p === 'string' ? html`${sep}<b>${p}</b>` : html`${sep}<a href="${p[1]}">${p[0]}</a>`;
  })}`;
}

export function pageHead(title: string, subtitle?: string, actions?: SafeHtml): SafeHtml {
  return html`<div class="page-head">
    <div>
      <h1>${title}</h1>
      ${subtitle ? html`<p>${subtitle}</p>` : ''}
    </div>
    ${actions ?? ''}
  </div>`;
}

export function card(
  title: string,
  body: SafeHtml,
  opts: { sub?: string | SafeHtml; flush?: boolean } = {},
): SafeHtml {
  return html`<section class="card">
    <div class="card-head">
      <h2>${title}</h2>
      ${opts.sub ? html`<span class="sub">${opts.sub}</span>` : ''}
    </div>
    ${opts.flush ? body : html`<div class="card-body">${body}</div>`}
  </section>`;
}

export function kpi(label: string, value: string, hint?: string, tone?: 'green' | 'red'): SafeHtml {
  return html`<div class="card kpi ${tone ?? ''}">
    <div class="label">${label}</div>
    <div class="value">${value}</div>
    ${hint ? html`<div class="hint">${hint}</div>` : ''}
  </div>`;
}

export function table(
  headers: (string | [string, 'num'])[],
  rows: SafeHtml[],
  empty = 'Nothing here yet.',
): SafeHtml {
  if (rows.length === 0) return html`<div class="empty">${empty}</div>`;
  return html`<div class="table-wrap">
    <table>
      <thead>
        <tr>
          ${headers.map((h) => (typeof h === 'string' ? html`<th>${h}</th>` : html`<th class="num">${h[0]}</th>`))}
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </div>`;
}

export function pager(
  p: { page: number; pages: number; total: number },
  params: Record<string, string | number | null | undefined>,
  path: string,
): SafeHtml {
  const from = p.total === 0 ? 0 : (p.page - 1) * PAGE_SIZE + 1;
  const to = Math.min(p.total, p.page * PAGE_SIZE);
  const link = (page: number, label: string, disabled: boolean) =>
    disabled
      ? html`<span class="btn ghost">${label}</span>`
      : html`<a class="btn" href="${path}${qs({ ...params, page })}">${label}</a>`;
  return html`<div class="pager">
    <span
      >${from.toLocaleString('en-IN')}–${to.toLocaleString('en-IN')} of
      ${p.total.toLocaleString('en-IN')}</span
    >
    <span class="pages">
      ${link(1, '« First', p.page <= 1)} ${link(p.page - 1, '‹ Prev', p.page <= 1)}
      <span class="btn ghost">Page ${p.page} / ${p.pages}</span>
      ${link(p.page + 1, 'Next ›', p.page >= p.pages)} ${link(p.pages, 'Last »', p.page >= p.pages)}
    </span>
  </div>`;
}

// ---------------------------------------------------------------- formatting

type Amount = string | { toString(): string };

export function amountCell(
  amount: Amount,
  currency: string,
  type?: string,
  direction?: string | null,
): SafeHtml {
  const s = formatMoney(money(amount), currency);
  const inflow = type === 'INCOME' || type === 'REFUND' || (type === 'TRANSFER' && direction === 'IN');
  const outflow = type === 'EXPENSE' || (type === 'TRANSFER' && direction === 'OUT');
  const cls = type === 'TRANSFER' ? '' : inflow ? 'amount-in' : outflow ? 'amount-out' : '';
  return html`<td class="num ${cls}">${type === 'EXPENSE' ? '−' : ''}${s}</td>`;
}

export function fmtMoney(amount: Amount, currency: string): string {
  return formatMoney(money(amount), currency);
}

export function fmtDay(d: Date | null | undefined): string {
  return d ? formatDate(fromDbDate(d)) : '—';
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

export function fmtTime(d: Date | null | undefined, timezone: string): string {
  if (!d) return '—';
  let f = timeFormatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    timeFormatters.set(timezone, f);
  }
  return f.format(d).replace(/\//g, '-').replace(',', '');
}

export function ago(d: Date | null | undefined, now: Date = new Date()): string {
  if (!d) return 'never';
  const s = Math.round((now.getTime() - d.getTime()) / 1000);
  if (s < 0) return `in ${humanSpan(-s)}`;
  if (s < 45) return 'just now';
  return `${humanSpan(s)} ago`;
}

function humanSpan(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)}d`;
  return `${Math.round(s / (86400 * 30))}mo`;
}

const TONE: Record<string, 'green' | 'red' | 'amber' | 'blue' | 'indigo' | ''> = {
  // users / goals / recurring
  ACTIVE: 'green',
  BLOCKED: 'red',
  DELETION_REQUESTED: 'amber',
  ACHIEVED: 'indigo',
  CANCELLED: '',
  PAUSED: 'amber',
  COMPLETED: 'indigo',
  // transaction types
  INCOME: 'green',
  EXPENSE: 'red',
  REFUND: 'blue',
  TRANSFER: 'indigo',
  // messages
  INBOUND: 'blue',
  OUTBOUND: 'indigo',
  RECEIVED: 'blue',
  PROCESSING: 'amber',
  PROCESSED: 'green',
  IGNORED: '',
  QUEUED: 'amber',
  ACCEPTED: 'blue',
  SENT: 'green',
  DELIVERED: 'green',
  READ: 'green',
  FAILED: 'red',
  // reports / notifications
  PENDING: 'amber',
  GENERATING: 'amber',
  GENERATED: 'blue',
  UPLOADED: 'blue',
  EXPIRED: '',
  SKIPPED: '',
  // audit
  CREATE: 'green',
  UPDATE: 'blue',
  DELETE: 'red',
  RESTORE: 'indigo',
  EXPORT: 'amber',
  ACCOUNT_DELETION: 'red',
  up: 'green',
  down: 'red',
  ok: 'green',
  degraded: 'amber',
  unavailable: 'red',
};

export function badge(value: string | null | undefined, tone?: string): SafeHtml {
  if (!value) return html`<span class="muted">—</span>`;
  return html`<span class="badge ${tone ?? TONE[value] ?? ''}">${label(value)}</span>`;
}

const LABELS: Record<string, string> = {
  UPI: 'UPI',
  XLSX: 'Excel',
  PDF: 'PDF',
  OCR: 'OCR',
  AUTO: 'Auto',
  REMIND: 'Remind',
};

/** ENUM_VALUE -> "Enum value" (acronyms kept). */
export function label(value: string): string {
  return LABELS[value] ?? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ');
}

export function userLink(
  u: { id: string; fullName: string | null; phoneNumber: string } | null | undefined,
): SafeHtml {
  if (!u) return html`<span class="muted">—</span>`;
  // Opening a user switches the portal to that account.
  return html`<a href="/select/${u.id}" title="Open this account">${u.fullName || u.phoneNumber}</a>${
      u.fullName ? html`<div class="muted mono">${u.phoneNumber}</div>` : ''
    }`;
}

export function json(value: unknown): SafeHtml {
  if (value === null || value === undefined) return html`<span class="muted">—</span>`;
  return html`<pre class="json">${JSON.stringify(value, null, 2)}</pre>`;
}

export function widthClass(part: number, whole: number): string {
  if (whole <= 0) return 'w0';
  return `w${Math.min(100, Math.max(part > 0 ? 5 : 0, Math.round((part / whole) * 20) * 5))}`;
}

// ---------------------------------------------------------------- charts

/** Income vs expense per day: paired bars, server-rendered SVG (no JS). */
export function dailyChart(days: { day: string; income: number; expense: number }[]): SafeHtml {
  const W = 760;
  const H = 220;
  const padL = 44;
  const padB = 24;
  const padT = 10;
  const max = Math.max(1, ...days.map((d) => Math.max(d.income, d.expense)));
  const niceMax = niceCeil(max);
  const plotW = W - padL - 8;
  const plotH = H - padB - padT;
  const slot = plotW / Math.max(1, days.length);
  const bw = Math.max(2, Math.min(10, slot / 2 - 1.5));
  const y = (v: number) => padT + plotH - (v / niceMax) * plotH;
  const parts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const v = (niceMax / 4) * i;
    const yy = y(v).toFixed(1);
    parts.push(`<line class="axis" x1="${padL}" x2="${W - 8}" y1="${yy}" y2="${yy}" />`);
    parts.push(
      `<text class="tick" x="${padL - 6}" y="${(+yy + 3).toFixed(1)}" text-anchor="end">${compact.format(v)}</text>`,
    );
  }
  days.forEach((d, i) => {
    const cx = padL + slot * i + slot / 2;
    const hi = plotH - (y(d.income) - padT);
    const he = plotH - (y(d.expense) - padT);
    if (d.income > 0)
      parts.push(
        `<rect class="bar-in" x="${(cx - bw - 0.5).toFixed(1)}" y="${y(d.income).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, hi).toFixed(1)}" rx="1.5"><title>${d.day} income ${Math.round(d.income)}</title></rect>`,
      );
    if (d.expense > 0)
      parts.push(
        `<rect class="bar-out" x="${(cx + 0.5).toFixed(1)}" y="${y(d.expense).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, he).toFixed(1)}" rx="1.5"><title>${d.day} expense ${Math.round(d.expense)}</title></rect>`,
      );
    if (i % 5 === 0 || i === days.length - 1)
      parts.push(
        `<text class="tick" x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${d.day.slice(0, 5)}</text>`,
      );
  });
  // Day labels are DD-MM from our own formatter and numbers are ours: safe to inline.
  return html`<div class="chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily income and expenses">
      ${raw(parts.join(''))}
    </svg>
  </div>`;
}

function niceCeil(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
