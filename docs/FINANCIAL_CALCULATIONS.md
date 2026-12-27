# MoneyMate — Financial Calculation Design

All calculations run in the Node backend (`report-calculator.service.ts` and
`shared/utils/money.ts`). The AI never performs arithmetic; it only phrases
results that were computed here.

## 1. Number handling

- Storage: `NUMERIC(19,4)`. In code: `Decimal` (decimal.js, precision 34,
  `ROUND_HALF_EVEN` for display). **Never** `number` for money.
- Aggregation: prefer SQL `SUM(amount)` on `NUMERIC` (exact) for totals;
  JS-side sums use `Decimal.add`.
- Display: rounded to currency minor units (INR 2) only at the formatting
  edge. Indian grouping (`₹1,00,000.00`) via `Intl.NumberFormat('en-IN')`.
- Percentages are computed as `Decimal` ratios and rounded at display; a
  division by zero yields `null` ("n/a"), never `0 %` or `Infinity`.

## 2. Period resolution

Inputs are resolved in the **user's timezone** (`users.timezone`):

| Phrase                                    | Inclusive range                                                      |
| ----------------------------------------- | -------------------------------------------------------------------- |
| today                                     | today..today                                                         |
| this week                                 | Monday of current ISO week..today                                    |
| this month / "December" (current year)    | 1st..last day (or today for `/month` "so far" views)                 |
| "December" when December is in the future | previous year's December, confirmed                                  |
| last 30 / 90 days                         | today−29..today / today−89..today                                    |
| quarter Q1..Q4                            | calendar quarters                                                    |
| "01-11-2026 to 15-12-2026"                | as given; DD-MM-YYYY is the default reading; ambiguous `03/04` → ask |

Query: `transaction_date >= :start AND transaction_date < :end + 1 day`
(half-open), plus `user_id = :userId AND deleted_at IS NULL`.

## 3. Definitions

Let _R_ be the user's non-deleted transactions in the period **in the user's
currency** (other currencies are reported separately, never converted).

| Metric                     | Formula                                          | Notes                                                                                              |
| -------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Total income               | Σ amount where type = INCOME                     |                                                                                                    |
| Total expenses (gross)     | Σ amount where type = EXPENSE                    |                                                                                                    |
| Total refunds              | Σ amount where type = REFUND                     |                                                                                                    |
| Net expenses               | gross expenses − refunds                         | Shown wherever "spending" is meant.                                                                |
| Transfers                  | Σ OUT legs, Σ IN legs                            | **Excluded** from income, expenses and cash flow. Informational only.                              |
| Net cash flow              | income + refunds − gross expenses                | = income − net expenses.                                                                           |
| Savings amount (cash-flow) | max(net cash flow, 0)                            | Labelled "Income minus spending". **Not** goal savings and not assumed to be in a savings account. |
| Savings rate               | net cash flow ÷ income                           | `null` if income = 0. May be negative.                                                             |
| Transaction count          | count(R) excluding the IN legs of transfers      | A transfer counts once.                                                                            |
| Average daily expense      | net expenses ÷ number of days in period          | Days include zero-spend days; for "so far" periods, days elapsed.                                  |
| Highest expense            | max amount where type = EXPENSE (ties: earliest) |                                                                                                    |
| Highest expense category   | argmax over categories of net expenses           | Ties listed together.                                                                              |

### Category breakdown

For each expense category _c_:
`gross_c = Σ EXPENSE in c`, `refunds_c = Σ REFUND in c`,
`net_c = gross_c − refunds_c`, `pct_c = net_c ÷ Σ net`, count, average
(gross_c ÷ count of expenses), max, min. Refunds without a category inherit the
category of `refund_of`; otherwise they are grouped under "Uncategorised
refunds". Invariant: **Σ net_c = net expenses** (checked).

### Daily breakdown

One row per calendar date in the period (including empty days): income,
expenses (gross), refunds, net cash flow, count. Invariant: column sums equal
the period totals (checked).

## 4. Balance

A **balance** is only reported for an account with `opening_balance` and
`opening_balance_date` set:

```
balance(account, asOf) = opening_balance
  + Σ INCOME   (date ≥ opening_balance_date, ≤ asOf)
  + Σ REFUND
  − Σ EXPENSE
  − Σ TRANSFER OUT
  + Σ TRANSFER IN
```

For a credit card, the same formula yields a negative number = amount owed.
Transactions with no account are not included in any account balance.

`/balance` behaviour:

- ≥ 1 account with opening balance → list account balances + total, with an
  "untracked transactions" note if some rows have no account.
- otherwise → "**Net cash flow since <first record date>**: ₹X" and an offer to
  set opening balances. Never labelled "balance".

Report opening/closing balance: shown only when every transaction in the
period has an account and every such account has an opening balance dated on or
before the period start; otherwise the cells read "Not available — opening
balances not set".

## 5. Budgets

- Utilisation for month _m_: `net_c(m) ÷ budget_c(m)`, where `budget_c(m)` is
  the budget row whose `[effective_from, effective_to)` covers the month.
- Overall budget uses total net expenses.
- Status: `< 80 %` On track · `80–100 %` Near limit · `> 100 %` Exceeded.
- Alerts at 50 / 80 / 100 % with `dedupe_key = budget:<budgetId>:<YYYY-MM>:<threshold>`.
  Evaluated after every expense/refund write and by a daily sweep; a refund
  that pulls utilisation back below a threshold does not re-arm it in that
  month.

## 6. Recurring

- Occurrence dates are generated from `start_date`, `frequency`, `interval`,
  `anchor_day` (monthly anchors > month length clamp to the last day, e.g. 31 →
  28/29/30).
- Future occurrences are **never** included in actual totals. Reports list
  them on the "Recurring" sheet as scheduled.
- `AUTO` mode inserts with `(recurring_id, recurrence_date)` UK → re-runs are
  no-ops. `REMIND` mode sends a confirm prompt; only "Yes" inserts.

## 7. Savings goals

`current_amount = Σ contributions` (maintained transactionally), progress
`= current ÷ target` (capped at display 100 %), remaining `= max(target −
current, 0)`, required monthly pace `= remaining ÷ months left` when a target
date exists. Milestones 25/50/75/100 % notified once (`last_milestone_pct`).

## 8. Determinism & verification

- Calculators are pure functions over row arrays → property-tested
  (random ledgers: Σcategories = total, Σdaily = total, transfers never change
  cash flow, refunds never increase income).
- Every report payload runs `reconcile(payload)` in Node **and** an independent
  re-aggregation in Python before any file is sent.
- Monetary values in WhatsApp replies are formatted from the same computed
  objects that produced the workbook — the caption cannot disagree with the
  attachment.
