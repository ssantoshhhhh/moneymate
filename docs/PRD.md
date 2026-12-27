# MoneyMate — Product Requirements Document

**Tagline:** Your Personal Finance Manager on WhatsApp
**Status:** v1 scope approved for build · **Last updated:** 26-12-2026

## 1. Problem

Personal-finance apps fail because logging is friction: forms, dashboards,
another app to open. People already message all day on WhatsApp. If recording
an expense is as easy as texting a friend, people keep doing it.

## 2. Product principles

1. **WhatsApp is the only interface.** No web app, dashboard or mobile app.
2. **Conversation, not forms.** "Spent 200 on lunch" is a complete interaction.
3. **Never fabricate money.** The bot never invents an amount, date, category
   or balance. When unsure it asks; when it can't know, it says so.
4. **Deterministic numbers.** AI understands language; the backend does all
   arithmetic with decimal-safe code. Every total reconciles to the ledger.
5. **Private by default.** Strict per-user isolation, minimal logging,
   export and delete on request.

## 3. Target users

| Persona                           | Needs                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| Student / intern (primary, India) | Track small daily spends (food, auto, tea), monthly allowance/stipend, simple budgets. |
| Young salaried professional       | Salary, rent, bills, subscriptions, savings goals, monthly report for self/CA.         |
| Freelancer / small business owner | Separate income sources, Excel export for accounting.                                  |

Defaults: currency **INR (₹)**, timezone **Asia/Kolkata**, Indian number
formats (`1,00,000`, "20k", "1.5 lakh").

## 4. Scope (v1)

### 4.1 Onboarding & account

- Auto-register on first message (WhatsApp ID, phone, profile name).
- One-tap privacy consent before storing any financial data.
- Settings via chat: currency, timezone, notification preferences.
- `/export` — full data export (Excel + JSON). `/delete` — account deletion
  with 7-day grace period.

### 4.2 Transactions (core)

- Natural-language capture of **INCOME, EXPENSE, REFUND, TRANSFER**.
- Multiple transactions per message ("100 on snacks and 60 on tea").
- Relative dates ("yesterday", "last Friday") in the user's timezone.
- 13 system expense categories, 6 income categories, custom categories.
- Edit, delete, undo last, change date/category — all via chat.
- Duplicate protection (same WhatsApp message never recorded twice; likely
  duplicates within a short window require confirmation).
- Full audit trail of every change.

### 4.3 Queries & commands

Natural-language questions ("how much did I spend on food this month?") and
slash commands: `/balance /today /week /month /income /expenses /history
/categories /budget /goals /report /help`.

### 4.4 Reports

- **Excel (8 sheets)** and **PDF** for daily, weekly, monthly, quarterly,
  yearly, custom range, category-only, income-only, expense-only.
- Delivered as a WhatsApp document with a verified summary caption.
- Report history; stale reports regenerated automatically.

### 4.5 Budgets

Monthly overall and per-category budgets; alerts at 50/80/100 %, once per
threshold per month.

### 4.6 Recurring transactions

Daily/weekly/monthly schedules; reminder-first (confirm each occurrence) or
opt-in auto-record; pause/resume/delete; upcoming-payment reminders.

### 4.7 Savings goals

Named goals with target amount/date, manual contributions, progress and
milestone messages (25/50/75/100 %). Not inferred from balances.

### 4.8 Voice & receipts

Voice notes → transcript → same extraction pipeline. Receipt photos →
merchant/total/date/tax/items → always confirmed before recording.

### 4.9 AI assistant

Grounded Q&A over the user's own data ("why are my expenses increasing?").
Every number in the answer comes from a backend calculation.

### 4.10 Notifications

Opt-in daily summary at a chosen time; monthly summary on the 1st; respecting
WhatsApp template rules (see DECISIONS A3).

## 5. Out of scope (v1)

Bank/UPI account syncing, investments tracking, loans/debts ledger (see
DECISIONS B2), shared/family budgets, multilingual replies, any web UI.

## 6. Key user journeys (acceptance)

| #   | Journey                                     | Expected result                                                          |
| --- | ------------------------------------------- | ------------------------------------------------------------------------ |
| J1  | First message "hi"                          | Welcome + consent button → registered, defaults set.                     |
| J2  | "I spent 200 on lunch"                      | `Expense recorded ✅ ₹200 · Food · Lunch` + Undo button.                 |
| J3  | "Got 20k from my internship"                | Income ₹20,000 · Salary (or asks Salary vs Freelancing if unclear).      |
| J4  | "Yesterday 100 on snacks and 60 on tea"     | Two expenses dated yesterday (user TZ).                                  |
| J5  | "Spent on petrol" (no amount)               | Asks "How much did you spend on petrol?"; next reply completes it.       |
| J6  | "How much did I spend this month?"          | Income / expenses / net cash flow / top category — numbers from ledger.  |
| J7  | "Set my food budget to 5000"                | Budget created; alerts at 50/80/100 %.                                   |
| J8  | "Generate my December 2026 report in Excel" | 8-sheet workbook delivered; caption totals reconcile with workbook.      |
| J9  | "Report from 01-11-2026 to 15-12-2026"      | Only transactions in the inclusive range.                                |
| J10 | Voice note "150 on lunch and 80 on tea"     | Transcript shown, two expenses recorded after confirmation if uncertain. |
| J11 | Receipt photo                               | Extracted fields shown → Confirm / Edit / Cancel.                        |
| J12 | `/delete`                                   | Export offered, deletion scheduled, all data erased after grace period.  |

## 7. Non-functional requirements

| Area         | Requirement                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| Latency      | Webhook ack < 1 s (p99). Text reply < 5 s p95 (AI path). Report delivery < 60 s for 10k transactions. |
| Correctness  | 100 % reconciliation of report totals vs ledger (automated check blocks delivery otherwise).          |
| Idempotency  | Duplicate webhooks, scheduler re-runs and retries never create duplicate records or messages.         |
| Security     | HMAC-verified webhooks, secrets only via env, no financial data in logs, DB-enforced user isolation.  |
| Availability | Single-VM deployment target 99.5 %; graceful shutdown with no lost messages (queue-backed).           |
| Privacy      | Export + erasure; message text purged after 90 days; report files expire after 72 h.                  |
| Cost         | AI calls bypassed for slash commands and button replies; per-user rate limits.                        |

## 8. Success metrics

- D7 retention of users who logged ≥ 1 transaction.
- Median transactions logged per active user per week.
- % of messages needing clarification (target < 15 %).
- % of AI extractions later corrected by the user (target < 5 %).
- Report reconciliation failures (target 0).
