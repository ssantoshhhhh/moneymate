import { addDays, eachDay, formatDate, type Ymd } from '../../shared/utils/dates.js';
import { sumMoney } from '../../shared/utils/money.js';
import {
  ago,
  amountCell,
  badge,
  card,
  dailyChart,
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
import type {
  ScopedUser,
  MessagePage,
  Overview,
  Page,
  TransactionDetail,
  TransactionFilter,
  TransactionPage,
  TransactionRow,
  UserDetail,
} from './admin.repository.js';
import { html, qs, type SafeHtml } from './html.js';

export interface PageEnv {
  today: Ymd;
  timezone: string;
  currency: string;
  /** The selected account, or null for the combined all-accounts view. */
  account: ScopedUser | null;
}

/** Column header and cell for the owning user - only in the all-accounts view. */
export function userCol(env: PageEnv): string[] {
  return env.account ? [] : ['User'];
}
export function userCell(env: PageEnv, u: Parameters<typeof userLink>[0]): SafeHtml | '' {
  return env.account ? '' : html`<td>${userLink(u)}</td>`;
}

type Option = { value: string; label: string };

export function select(name: string, options: Option[], current: string | undefined, all = 'All'): SafeHtml {
  return html`<select name="${name}" id="f-${name}">
    <option value="">${all}</option>
    ${options.map((o) => html`<option value="${o.value}" ${o.value === current ? 'selected' : ''}>${o.label}</option>`)}
  </select>`;
}

export function field(labelText: string, name: string, control: SafeHtml): SafeHtml {
  return html`<div class="field"><label for="f-${name}">${labelText}</label>${control}</div>`;
}

export function textInput(
  name: string,
  value: string | undefined,
  placeholder = '',
  type = 'text',
): SafeHtml {
  return html`<input
    type="${type}"
    name="${name}"
    id="f-${name}"
    value="${value ?? ''}"
    placeholder="${placeholder}"
  />`;
}

export function enumOptions(values: readonly string[]): Option[] {
  return values.map((v) => ({ value: v, label: label(v) }));
}

export function filterBar(action: string, fields: SafeHtml[], extra?: SafeHtml): SafeHtml {
  return html`<form class="filters" method="get" action="${action}">
    ${fields}
    <div class="field"><label>&nbsp;</label><button class="btn primary" type="submit">Apply</button></div>
    <div class="field"><label>&nbsp;</label><a class="btn ghost" href="${action}">Reset</a></div>
    ${extra ?? ''}
  </form>`;
}

type Totals = { type: string; currency: string; amount: string }[];

function total(rows: Totals, type: string, currency: string) {
  return sumMoney(rows.filter((r) => r.type === type && r.currency === currency).map((r) => r.amount));
}

// ---------------------------------------------------------------- dashboard

export function dashboardPage(o: Overview, env: PageEnv): SafeHtml {
  const c = env.currency;
  const income = total(o.monthTotals, 'INCOME', c).plus(total(o.monthTotals, 'REFUND', c));
  const expense = total(o.monthTotals, 'EXPENSE', c);
  const net = income.minus(expense);
  const otherCurrencies = [...new Set(o.monthTotals.map((t) => t.currency).filter((x) => x !== c))];

  const start = addDays(env.today, -29);
  const byDay = new Map<string, { income: number; expense: number }>();
  for (const d of o.daily) {
    const key = d.date.toISOString().slice(0, 10);
    const cur = byDay.get(key) ?? { income: 0, expense: 0 };
    if (d.type === 'INCOME') cur.income += Number(d.amount);
    else cur.expense += Number(d.amount);
    byDay.set(key, cur);
  }
  const days = [...eachDay(start, env.today)].map((day) => ({
    day: formatDate(day),
    ...(byDay.get(day) ?? { income: 0, expense: 0 }),
  }));
  const topMax = Number(o.topCategories[0]?.amount ?? 0);

  const alerts: SafeHtml[] = [];
  if (o.failed24h > 0)
    alerts.push(
      html`<a href="/messages?status=FAILED">${o.failed24h} failed WhatsApp message(s) in 24 h</a>`,
    );
  if (o.failedReports > 0)
    alerts.push(html`<a href="/reports">${o.failedReports} failed report(s) in 7 days</a>`);

  const who = env.account ? env.account.fullName || env.account.phoneNumber : 'All accounts';
  return html` ${pageHead('Dashboard', `${who} · ${formatDate(env.today)} · amounts in ${c}`)}
    ${alerts.length ? html`<div class="alert-bar" role="status">⚠️ ${alerts.map((a, i) => html`${i ? ' · ' : ''}${a}`)}</div>` : ''}
    <div class="grid kpis">
      ${
        env.account
          ? kpi('Transactions, all time', o.allTimeTx.toLocaleString('en-IN'))
          : kpi(
              'Users',
              o.users.toLocaleString('en-IN'),
              `${o.activeUsers} active in 7 days · ${o.newUsers} new this month`,
            )
      }
      ${kpi('Income this month', fmtMoney(income, c), undefined, 'green')}
      ${kpi('Expenses this month', fmtMoney(expense, c), undefined, 'red')}
      ${kpi('Net this month', fmtMoney(net, c), otherCurrencies.length ? `Also: ${otherCurrencies.join(', ')}` : undefined, net.isNegative() ? 'red' : 'green')}
      ${kpi('Transactions this month', o.txCount.toLocaleString('en-IN'))}
      ${kpi('Messages, last 24 h', `${o.messagesIn24h} in · ${o.messagesOut24h} out`, `${o.pendingStates} open conversation(s)`)}
    </div>
    <div class="grid two">
      ${card(
        'Income vs expenses',
        html`${dailyChart(days)}
          <div class="legend">
            <span><i class="in"></i>Income</span><span><i class="out"></i>Expenses</span>
          </div>`,
        { sub: `Last 30 days · ${c}` },
      )}
      ${card(
        'Top expense categories',
        o.topCategories.length
          ? html`<div class="hbars">
              ${o.topCategories.map(
                (t) =>
                  html`<div class="hbar-row">
                    <span>${t.name}</span><b class="mono">${fmtMoney(t.amount, c)}</b>
                    <div class="hbar-track">
                      <div class="hbar-fill ${widthClass(Number(t.amount), topMax)}"></div>
                    </div>
                  </div>`,
              )}
            </div>`
          : html`<div class="empty">No expenses this month.</div>`,
        { sub: 'This month' },
      )}
    </div>
    <div class="grid halves">
      ${card(
        'Latest transactions',
        table(
          ['When', ...userCol(env), 'Category', ['Amount', 'num']],
          o.recentTransactions.map(
            (t) =>
              html`<tr>
                <td class="nowrap">
                  <a href="/transactions/${t.id}">${fmtDay(t.transactionDate)}</a>
                  <div class="muted">${ago(t.createdAt)}</div>
                </td>
                ${userCell(env, t.user)}
                <td>
                  ${t.category?.name ?? html`<span class="muted">${label(t.type)}</span>`}
                  <div class="muted clip">${t.description ?? ''}</div>
                </td>
                ${amountCell(t.amount, t.currency, t.type, t.transferDirection)}
              </tr>`,
          ),
          'No transactions recorded yet.',
        ),
        { flush: true, sub: html`<a href="/transactions">View all →</a>` },
      )}
      ${card(
        'Latest inbound messages',
        table(
          ['When', ...(env.account ? [] : ['From']), 'Message', 'Status'],
          o.recentMessages.map(
            (m) =>
              html`<tr>
                <td class="nowrap">${ago(m.createdAt)}</td>
                ${env.account ? '' : html`<td>${m.user ? userLink(m.user) : html`<span class="mono">${m.peerWaId}</span>`}</td>`}
                <td>
                  <div class="clip">
                    ${m.textContent ?? html`<span class="muted">${label(m.type)}</span>`}
                  </div>
                </td>
                <td>${badge(m.status)}</td>
              </tr>`,
          ),
          'No messages yet.',
        ),
        { flush: true, sub: html`<a href="/messages">View all →</a>` },
      )}
    </div>`;
}

// ---------------------------------------------------------------- users

type UsersPage = Page<{
  id: string;
  fullName: string | null;
  phoneNumber: string;
  waId: string;
  status: string;
  currency: string;
  timezone: string;
  consentVersion: string | null;
  lastInboundAt: Date | null;
  createdAt: Date;
  _count: { transactions: number; messages: number; accounts: number };
}>;

export function usersPage(
  p: UsersPage,
  f: { q?: string | undefined; status?: string | undefined },
  env: PageEnv,
): SafeHtml {
  return html` ${pageHead('Users', `${p.total.toLocaleString('en-IN')} WhatsApp users`)}
    <section class="card">
      ${filterBar('/users', [
        field('Search', 'q', textInput('q', f.q, 'Name or phone')),
        field(
          'Status',
          'status',
          select('status', enumOptions(['ACTIVE', 'BLOCKED', 'DELETION_REQUESTED']), f.status),
        ),
      ])}
      ${table(
        [
          'User',
          'Status',
          'Consent',
          'Currency / TZ',
          ['Transactions', 'num'],
          ['Messages', 'num'],
          'Last active',
          'Joined',
        ],
        p.rows.map(
          (u) =>
            html`<tr>
              <td>${userLink(u)}</td>
              <td>${badge(u.status)}</td>
              <td>
                ${u.consentVersion ? badge(`v${u.consentVersion}`, 'green') : badge('Pending', 'amber')}
              </td>
              <td class="muted">${u.currency} · ${u.timezone}</td>
              <td class="num"><a href="/transactions${qs({ user: u.id })}">${u._count.transactions}</a></td>
              <td class="num"><a href="/messages${qs({ user: u.id })}">${u._count.messages}</a></td>
              <td class="nowrap">
                ${ago(u.lastInboundAt)}
                <div class="muted">${fmtTime(u.lastInboundAt, env.timezone)}</div>
              </td>
              <td class="nowrap muted">${fmtTime(u.createdAt, env.timezone)}</td>
            </tr>`,
        ),
        'No users match.',
      )}
      ${pager(p, f, '/users')}
    </section>`;
}

type UserRow = UserDetail['user'];

function userProfile(u: UserRow, env: PageEnv): SafeHtml {
  const prefs = u.notificationPreference;
  return card(
    'Profile',
    html`<dl class="props">
      <dt>Status</dt>
      <dd>${badge(u.status)}</dd>
      <dt>WhatsApp ID</dt>
      <dd class="mono">${u.waId}</dd>
      <dt>Currency</dt>
      <dd>${u.currency}</dd>
      <dt>Timezone</dt>
      <dd>${u.timezone}</dd>
      <dt>Locale</dt>
      <dd>${u.locale}</dd>
      <dt>Consent</dt>
      <dd>
        ${u.consentVersion ? `v${u.consentVersion} · ${fmtTime(u.consentAcceptedAt, env.timezone)}` : 'Not accepted'}
      </dd>
      <dt>Last inbound</dt>
      <dd>${fmtTime(u.lastInboundAt, env.timezone)}</dd>
      ${
        u.deletionRequestedAt
          ? html`<dt>Deletion requested</dt>
              <dd>${fmtTime(u.deletionRequestedAt, env.timezone)}</dd>`
          : ''
      }
      <dt>Daily summary</dt>
      <dd>${prefs?.dailySummaryEnabled ? `On at ${prefs.dailySummaryTime}` : 'Off'}</dd>
      <dt>Hourly nudges</dt>
      <dd>
        ${prefs?.hourlyReminderEnabled ? `On ${prefs.hourlyReminderStartHour}:00–${prefs.hourlyReminderEndHour}:00` : 'Off'}
      </dd>
      <dt>Alerts</dt>
      <dd>
        ${prefs ? [prefs.monthlySummaryEnabled && 'monthly', prefs.budgetAlertsEnabled && 'budget', prefs.recurringRemindersEnabled && 'recurring', prefs.goalUpdatesEnabled && 'goals'].filter(Boolean).join(', ') || 'none' : 'defaults'}
      </dd>
      <dt>Pending state</dt>
      <dd>
        ${u.conversationState ? html`${badge(u.conversationState.kind, 'amber')} <span class="muted">${u.conversationState.intent}, expires ${ago(u.conversationState.expiresAt)}</span>` : 'None'}
      </dd>
    </dl>`,
  );
}

function userPlanning(u: UserRow): SafeHtml {
  return html`
    <div class="grid halves">
      ${card(
        'Accounts',
        table(
          ['Name', 'Type', ['Opening balance', 'num'], 'Flags'],
          u.accounts.map(
            (a) =>
              html`<tr>
                <td>${a.name}</td>
                <td>${label(a.type)}</td>
                <td class="num">
                  ${a.openingBalance ? fmtMoney(a.openingBalance, a.currency) : '—'}
                  <div class="muted">${fmtDay(a.openingBalanceDate)}</div>
                </td>
                <td>
                  ${a.isDefault ? badge('Default', 'indigo') : ''} ${a.isArchived ? badge('Archived') : ''}
                </td>
              </tr>`,
          ),
          'No accounts.',
        ),
        { flush: true },
      )}
      ${card(
        'Active budgets',
        table(
          ['Category', ['Amount', 'num'], 'Since'],
          u.budgets.map(
            (b) =>
              html`<tr>
                <td>${b.category?.name ?? html`<b>Overall</b>`}</td>
                <td class="num">${fmtMoney(b.amount, b.currency)}</td>
                <td>${fmtDay(b.effectiveFrom)}</td>
              </tr>`,
          ),
          'No budgets.',
        ),
        { flush: true },
      )}
      ${card(
        'Savings goals',
        table(
          ['Goal', 'Status', ['Saved', 'num'], ['Target', 'num']],
          u.savingsGoals.map(
            (g) =>
              html`<tr>
                <td>
                  ${g.name}
                  <div class="muted">by ${fmtDay(g.targetDate)}</div>
                </td>
                <td>${badge(g.status)}</td>
                <td class="num">${fmtMoney(g.currentAmount, g.currency)}</td>
                <td class="num">${fmtMoney(g.targetAmount, g.currency)}</td>
              </tr>`,
          ),
          'No goals.',
        ),
        { flush: true },
      )}
      ${card(
        'Recurring',
        table(
          ['Description', 'Schedule', ['Amount', 'num'], 'Next'],
          u.recurringTransactions.map(
            (r) =>
              html`<tr>
                <td>
                  ${r.description}
                  <div>${badge(r.status)} ${badge(r.mode, 'blue')}</div>
                </td>
                <td>${schedule(r.frequency, r.interval)}</td>
                ${amountCell(r.amount, r.currency, r.type)}
                <td>${fmtDay(r.nextRunDate)}</td>
              </tr>`,
          ),
          'No recurring items.',
        ),
        { flush: true },
      )}
    </div>
  `;
}

export function userPage(d: UserDetail, env: PageEnv): SafeHtml {
  const u = d.user;
  const c = u.currency;
  const month = (t: string) => fmtMoney(total(d.monthTotals, t, c), c);
  const all = (t: string) => fmtMoney(total(d.allTotals, t, c), c);
  return html` ${pageHead(
      u.fullName || u.phoneNumber,
      `${u.phoneNumber} · joined ${fmtTime(u.createdAt, env.timezone)}`,
      html`<div>
        <a class="btn" href="/transactions">Transactions</a>
        <a class="btn" href="/messages">Messages</a>
        <a class="btn" href="/audit">Audit</a>
        <a class="btn" href="/transactions.csv">⬇ Export CSV</a>
      </div>`,
    )}
    <div class="grid kpis">
      ${kpi('Income this month', month('INCOME'), `All time ${all('INCOME')}`, 'green')}
      ${kpi('Expenses this month', month('EXPENSE'), `All time ${all('EXPENSE')}`, 'red')}
      ${kpi('Transactions', String(u._count.transactions), `${u._count.reports} reports generated`)}
      ${kpi('Messages', String(u._count.messages), `Last active ${ago(u.lastInboundAt)}`)}
    </div>
    <div class="grid two">
      ${card('Recent transactions', transactionsTable(d.transactions, { showUser: false }), {
        flush: true,
        sub: html`<a href="/transactions">View all →</a>`,
      })}
      ${userProfile(u, env)}
    </div>
    ${userPlanning(u)}
    ${card(
      'Recent messages',
      messagesTable(
        d.messages.map((m) => ({ ...m, user: null })),
        env,
        { showUser: false },
      ),
      {
        flush: true,
        sub: html`<a href="/messages">View all →</a>`,
      },
    )}
    ${
      u.categories.length
        ? card(
            'Custom categories',
            html`${u.categories.map((cat) => html`${badge(cat.name, cat.kind === 'INCOME' ? 'green' : 'red')} `)}`,
          )
        : ''
    }`;
}

export function schedule(frequency: string, interval: number): string {
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month' }[frequency] ?? frequency.toLowerCase();
  return interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;
}

// ---------------------------------------------------------------- transactions

type TransactionRowLike = Omit<TransactionRow, 'user'> & { user?: TransactionRow['user'] };

export function transactionsTable(rows: TransactionRowLike[], opts: { showUser: boolean }): SafeHtml {
  const head: (string | [string, 'num'])[] = [
    'Date',
    ...(opts.showUser ? ['User'] : []),
    'Type',
    'Category',
    'Description',
    'Method',
    'Source',
    ['Amount', 'num'],
  ];
  return table(
    head,
    rows.map(
      (t) =>
        html`<tr class="${t.deletedAt ? 'deleted' : ''}">
          <td class="nowrap"><a href="/transactions/${t.id}">${fmtDay(t.transactionDate)}</a></td>
          ${opts.showUser ? html`<td>${userLink(t.user)}</td>` : ''}
          <td>
            ${badge(t.type)}${t.transferDirection ? html` <span class="muted">${t.transferDirection}</span>` : ''}
          </td>
          <td>
            ${t.category?.name ?? html`<span class="muted">—</span>`}${t.account ? html`<div class="muted">${t.account.name}</div>` : ''}
          </td>
          <td>
            <div class="clip">${t.description ?? ''}</div>
            ${t.merchant ? html`<div class="muted">${t.merchant}</div>` : ''}
          </td>
          <td class="muted">${t.paymentMethod ? label(t.paymentMethod) : '—'}</td>
          <td class="muted">${label(t.source)}</td>
          ${amountCell(t.amount, t.currency, t.type, t.transferDirection)}
        </tr>`,
    ),
    'No transactions match these filters.',
  );
}

function userFilter(users: TransactionPageOptions['users'], current: string | undefined): SafeHtml {
  return field(
    'User',
    'user',
    select(
      'user',
      users.map((u) => ({
        value: u.id,
        label: u.fullName ? `${u.fullName} (${u.phoneNumber})` : u.phoneNumber,
      })),
      current,
      'All users',
    ),
  );
}

export interface TransactionPageOptions {
  users: { id: string; fullName: string | null; phoneNumber: string }[];
  categories: { id: string; name: string; kind: string; userId: string | null }[];
}

export function transactionsPage(
  p: TransactionPage,
  f: TransactionFilter,
  opts: TransactionPageOptions,
  env: PageEnv,
): SafeHtml {
  // The account filter comes from the selected account, never from the URL.
  const params = { ...f, page: undefined, user: env.account ? undefined : f.user } as Record<
    string,
    string | undefined
  >;
  const currencies = [...new Set(p.totals.map((t) => t.currency))];
  const strip = currencies.flatMap((c) =>
    ['INCOME', 'EXPENSE', 'REFUND', 'TRANSFER']
      .map((type) => ({ type, rows: p.totals.filter((t) => t.currency === c && t.type === type) }))
      .filter((x) => x.rows.length)
      .map(
        (x) =>
          html`<div>
            <span>${label(x.type)} (${x.rows.reduce((n, r) => n + r.count, 0)})</span>
            <b>${fmtMoney(sumMoney(x.rows.map((r) => r.amount)), c)}</b>
          </div>`,
      ),
  );
  return html` ${pageHead('Transactions', `${p.total.toLocaleString('en-IN')} matching`, html`<a class="btn" href="/transactions.csv${qs(params)}">⬇ Export CSV</a>`)}
    <section class="card">
      ${filterBar('/transactions', [
        field('Search', 'q', textInput('q', f.q, 'Description or merchant')),
        ...(env.account ? [] : [userFilter(opts.users, f.user)]),
        field(
          'Type',
          'type',
          select('type', enumOptions(['INCOME', 'EXPENSE', 'REFUND', 'TRANSFER']), f.type),
        ),
        field(
          'Category',
          'category',
          select(
            'category',
            opts.categories.map((c) => ({
              value: c.id,
              label: `${c.name} · ${c.kind === 'INCOME' ? 'income' : 'expense'}${c.userId ? ' (custom)' : ''}`,
            })),
            f.category,
          ),
        ),
        field(
          'Source',
          'source',
          select(
            'source',
            enumOptions(['TEXT', 'VOICE', 'RECEIPT', 'COMMAND', 'RECURRING', 'IMPORT', 'SYSTEM']),
            f.source,
          ),
        ),
        field('From', 'from', textInput('from', f.from, '', 'date')),
        field('To', 'to', textInput('to', f.to, '', 'date')),
        field(
          'Deleted',
          'deleted',
          select(
            'deleted',
            [
              { value: 'include', label: 'Include deleted' },
              { value: 'only', label: 'Only deleted' },
            ],
            f.deleted === 'exclude' ? undefined : f.deleted,
            'Hide deleted',
          ),
        ),
      ])}
      ${strip.length ? html`<div class="strip">${strip}</div>` : ''}
      ${transactionsTable(p.rows, { showUser: !env.account })} ${pager(p, params, '/transactions')}
    </section>`;
}

export function transactionPage(
  t: TransactionDetail,
  audit: { id: string; action: string; actor: string; before: unknown; after: unknown; createdAt: Date }[],
  env: PageEnv,
): SafeHtml {
  return html` ${pageHead(`${label(t.type)} · ${fmtMoney(t.amount, t.currency)}`, `${fmtDay(t.transactionDate)} · ${t.description ?? 'No description'}`)}
    <div class="grid two">
      ${card(
        'Details',
        html`<dl class="props">
          ${
            env.account
              ? ''
              : html`<dt>User</dt>
                  <dd>${userLink(t.user)}</dd>`
          }
          <dt>Type</dt>
          <dd>${badge(t.type)} ${t.transferDirection ? badge(t.transferDirection, 'indigo') : ''}</dd>
          <dt>Amount</dt>
          <dd><b>${fmtMoney(t.amount, t.currency)}</b></dd>
          <dt>Category</dt>
          <dd>${t.category?.name ?? '—'}</dd>
          <dt>Account</dt>
          <dd>${t.account?.name ?? 'Untracked'}</dd>
          <dt>Description</dt>
          <dd>${t.description ?? '—'}</dd>
          <dt>Merchant</dt>
          <dd>${t.merchant ?? '—'}</dd>
          <dt>Payment method</dt>
          <dd>${t.paymentMethod ? label(t.paymentMethod) : '—'}</dd>
          <dt>Date</dt>
          <dd>
            ${fmtDay(t.transactionDate)}${t.transactionTime ? ` ${t.transactionTime.toISOString().slice(11, 16)}` : ''}
            <span class="muted">(${t.timezone})</span>
          </dd>
          <dt>Source</dt>
          <dd>
            ${label(t.source)}${t.sourceIndex !== null ? html` <span class="muted">#${t.sourceIndex}</span>` : ''}
          </dd>
          ${
            t.recurring
              ? html`<dt>Recurring</dt>
                  <dd>${t.recurring.description} · ${fmtDay(t.recurrenceDate)}</dd>`
              : ''
          }
          ${
            t.refundOf
              ? html`<dt>Refund of</dt>
                  <dd>
                    <a href="/transactions/${t.refundOf.id}"
                      >${t.refundOf.description ?? 'transaction'}
                      (${fmtMoney(t.refundOf.amount, t.refundOf.currency)})</a
                    >
                  </dd>`
              : ''
          }
          ${
            t.transferGroupId
              ? html`<dt>Transfer group</dt>
                  <dd class="mono">${t.transferGroupId}</dd>`
              : ''
          }
          <dt>Created</dt>
          <dd>${fmtTime(t.createdAt, env.timezone)}</dd>
          <dt>Updated</dt>
          <dd>${fmtTime(t.updatedAt, env.timezone)}</dd>
          ${
            t.deletedAt
              ? html`<dt>Deleted</dt>
                  <dd>${badge('DELETE')} ${fmtTime(t.deletedAt, env.timezone)}</dd>`
              : ''
          }
          <dt>ID</dt>
          <dd class="mono">${t.id}</dd>
        </dl>`,
      )}
      ${card(
        'Source message',
        t.sourceMessage
          ? html`<dl class="props">
                <dt>Received</dt>
                <dd>${fmtTime(t.sourceMessage.createdAt, env.timezone)}</dd>
                <dt>Type</dt>
                <dd>${badge(t.sourceMessage.type, 'blue')}</dd>
                <dt>Status</dt>
                <dd>${badge(t.sourceMessage.status)}</dd>
              </dl>
              <pre class="json">${t.sourceMessage.textContent ?? '(no text - purged or media)'}</pre>`
          : html`<div class="muted">Not created from a WhatsApp message.</div>`,
      )}
    </div>
    ${card(
      'Audit trail',
      table(
        ['When', 'Action', 'Actor', 'Before', 'After'],
        audit.map(
          (a) =>
            html`<tr>
              <td class="nowrap">${fmtTime(a.createdAt, env.timezone)}</td>
              <td>${badge(a.action)}</td>
              <td>${label(a.actor)}</td>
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
        'No audit entries.',
      ),
      { flush: true },
    )}`;
}

// ---------------------------------------------------------------- messages

type MessageRow = MessagePage['rows'][number];

export function messagesTable(
  rows: (Omit<MessageRow, 'user'> & { user: MessageRow['user'] | null })[],
  env: PageEnv,
  opts: { showUser: boolean },
): SafeHtml {
  return table(
    ['When', ...(opts.showUser ? ['Peer'] : []), 'Dir', 'Type', 'Content', 'Status'],
    rows.map(
      (m) =>
        html`<tr>
          <td class="nowrap">
            ${fmtTime(m.createdAt, env.timezone)}
            <div class="muted">${ago(m.createdAt)}</div>
          </td>
          ${opts.showUser ? html`<td>${m.user ? userLink(m.user) : html`<span class="mono">${m.peerWaId}</span>`}</td>` : ''}
          <td>${badge(m.direction)}</td>
          <td class="muted">
            ${label(m.type)}${m.mediaMimeType ? html`<div class="mono">${m.mediaMimeType}</div>` : ''}
          </td>
          <td>
            <div class="wrap-text">
              ${m.textContent ?? html`<span class="muted">${metaSummary(m.metadata)}</span>`}
            </div>
            ${m.errorMessage ? html`<div class="amount-out">${m.errorCode ? `[${m.errorCode}] ` : ''}${m.errorMessage}</div>` : ''}
          </td>
          <td>${badge(m.status)}</td>
        </tr>`,
    ),
    'No messages match.',
  );
}

function metaSummary(meta: unknown): string {
  if (!meta || typeof meta !== 'object') return '—';
  const m = meta as Record<string, unknown>;
  const v = m.title ?? m.template ?? m.templateName ?? m.replyTitle ?? m.kind;
  return typeof v === 'string' ? v : JSON.stringify(meta).slice(0, 120);
}

export function messagesPage(
  p: MessagePage,
  f: {
    q?: string | undefined;
    user?: string | undefined;
    direction?: string | undefined;
    status?: string | undefined;
    type?: string | undefined;
  },
  users: TransactionPageOptions['users'],
  env: PageEnv,
): SafeHtml {
  return html` ${pageHead('WhatsApp messages', `${p.total.toLocaleString('en-IN')} matching · text bodies are purged by the retention job`)}
    <section class="card">
      ${filterBar('/messages', [
        field('Search', 'q', textInput('q', f.q, 'Text or WhatsApp ID')),
        ...(env.account ? [] : [userFilter(users, f.user)]),
        field(
          'Direction',
          'direction',
          select('direction', enumOptions(['INBOUND', 'OUTBOUND']), f.direction),
        ),
        field(
          'Status',
          'status',
          select(
            'status',
            enumOptions([
              'RECEIVED',
              'PROCESSING',
              'PROCESSED',
              'IGNORED',
              'QUEUED',
              'ACCEPTED',
              'SENT',
              'DELIVERED',
              'READ',
              'FAILED',
            ]),
            f.status,
          ),
        ),
        field(
          'Type',
          'type',
          select(
            'type',
            enumOptions([
              'TEXT',
              'INTERACTIVE',
              'AUDIO',
              'IMAGE',
              'DOCUMENT',
              'TEMPLATE',
              'REACTION',
              'UNSUPPORTED',
            ]),
            f.type,
          ),
        ),
      ])}
      ${messagesTable(p.rows, env, { showUser: !env.account })}
      ${pager(p, { ...f, user: env.account ? undefined : f.user }, '/messages')}
    </section>`;
}
