# MoneyMate — Database Design

Source of truth: [`prisma/schema.prisma`](../prisma/schema.prisma) and
[`prisma/migrations/20261226000000_init/migration.sql`](../prisma/migrations/20261226000000_init/migration.sql)
(which adds the CHECK constraints, partial unique indexes and triggers below).

## 1. Entity-relationship diagram

```mermaid
erDiagram
  users ||--o{ accounts : owns
  users ||--o{ categories : "custom categories"
  users ||--o{ transactions : owns
  users ||--o{ budgets : owns
  users ||--o{ recurring_transactions : owns
  users ||--o{ savings_goals : owns
  users ||--o{ savings_goal_contributions : owns
  users ||--o| notification_preferences : has
  users ||--o{ notification_logs : receives
  users ||--o{ whatsapp_messages : "sends/receives"
  users ||--o{ audit_logs : "history of"
  users ||--o{ generated_reports : requests
  users ||--o| conversation_states : "pending action"

  accounts ||--o{ transactions : "optional account"
  accounts ||--o{ recurring_transactions : "optional account"
  categories ||--o{ transactions : classifies
  categories ||--o{ budgets : "per-category budget"
  categories ||--o{ recurring_transactions : classifies
  whatsapp_messages ||--o{ transactions : "source message"
  recurring_transactions ||--o{ transactions : "occurrences"
  transactions ||--o{ transactions : "refund_of"
  savings_goals ||--o{ savings_goal_contributions : has

  users {
    uuid id PK
    text wa_id UK
    text phone_number UK "E.164"
    char3 currency "INR"
    text timezone "Asia/Kolkata"
    enum status
    timestamptz last_inbound_at "24h window"
  }
  transactions {
    uuid id PK
    uuid user_id FK
    uuid account_id FK "nullable"
    uuid category_id FK "nullable"
    enum type "INCOME|EXPENSE|REFUND|TRANSFER"
    numeric amount "19,4 > 0"
    char3 currency
    date transaction_date "user-local"
    time transaction_time "nullable"
    uuid source_message_id FK
    int source_index
    uuid transfer_group_id "transfers only"
    enum transfer_direction "OUT|IN"
    uuid refund_of_id FK
    uuid recurring_id FK
    date recurrence_date
    timestamptz deleted_at "soft delete"
  }
  accounts {
    uuid id PK
    uuid user_id FK
    text name
    enum type
    numeric opening_balance "nullable"
    date opening_balance_date "nullable"
  }
  categories {
    uuid id PK
    uuid user_id FK "NULL = system"
    text name
    enum kind "INCOME|EXPENSE"
  }
  budgets {
    uuid id PK
    uuid user_id FK
    uuid category_id FK "NULL = overall"
    numeric amount
    date effective_from
    date effective_to "exclusive, NULL = open"
  }
  recurring_transactions {
    uuid id PK
    enum frequency "DAILY|WEEKLY|MONTHLY"
    int interval
    date next_run_date
    enum mode "REMIND|AUTO"
    enum status
  }
  savings_goals {
    uuid id PK
    numeric target_amount
    numeric current_amount "= sum(contributions)"
    date target_date
  }
  savings_goal_contributions {
    uuid id PK
    uuid goal_id FK
    numeric amount "+deposit / -withdrawal"
  }
  whatsapp_messages {
    uuid id PK
    text wa_message_id UK "dedupe"
    text peer_wa_id "sender/recipient"
    enum direction
    enum status
    text media_sha256 "receipt dedupe"
    jsonb metadata "reply ids, replyTo"
  }
  generated_reports {
    uuid id PK
    enum type
    enum format "XLSX|PDF"
    date start_date
    date end_date
    text data_version "staleness"
    enum status
  }
  notification_logs {
    uuid id PK
    text dedupe_key UK
  }
  audit_logs {
    uuid id PK
    enum action
    jsonb before
    jsonb after
  }
  conversation_states {
    uuid id PK
    uuid user_id UK
    jsonb payload
    timestamptz expires_at
  }
```

## 2. Entities

| Table                                          | Purpose                                                       | Key constraints                                                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                                        | Identity (WhatsApp `wa_id`), preferences, consent, lifecycle. | `wa_id` UK, `phone_number` UK + E.164 CHECK                                                                                                                                     |
| `accounts`                                     | Cash / bank / savings / card. Opening balance optional.       | UK(user, name); one default per user; balance + date both set or both null                                                                                                      |
| `categories`                                   | System (user_id NULL) + custom.                               | case-insensitive UK per (user, kind, name) and per (kind, name) for system                                                                                                      |
| `transactions`                                 | Ledger.                                                       | amount > 0; transfer shape CHECK; one leg per direction; refund link only for REFUND; UK(source_message_id, source_index); UK(recurring_id, recurrence_date); ownership trigger |
| `budgets`                                      | Monthly budgets, effective-dated.                             | amount > 0; one _open_ budget per (user, category/overall, period)                                                                                                              |
| `recurring_transactions`                       | Schedules (not money).                                        | interval ≥ 1; anchor_day range; INCOME/EXPENSE only                                                                                                                             |
| `savings_goals` / `savings_goal_contributions` | Goals and their deposits/withdrawals.                         | UK(user, name); contribution ≠ 0; ownership trigger                                                                                                                             |
| `notification_preferences`                     | Per-user switches & daily time.                               | 1:1 user; `HH:mm` CHECK                                                                                                                                                         |
| `notification_logs`                            | Idempotency for every proactive message.                      | `dedupe_key` UK                                                                                                                                                                 |
| `whatsapp_messages`                            | Inbound/outbound log, dedupe, delivery status, media hash.    | `wa_message_id` UK                                                                                                                                                              |
| `conversation_states`                          | Pending confirmation/clarification.                           | 1:1 user, expiry                                                                                                                                                                |
| `audit_logs`                                   | Append-only change history.                                   | UPDATE blocked by trigger                                                                                                                                                       |
| `generated_reports`                            | Report history, delivery, staleness.                          | end ≥ start                                                                                                                                                                     |

## 3. Database-level invariants (hand-written SQL)

These exist because application bugs must not be able to corrupt the ledger
or leak data across users.

1. **Positive money** — `amount > 0` on transactions, budgets, schedules, goal targets.
2. **Transfer shape** — `type = TRANSFER ⇔ transfer_group_id AND transfer_direction NOT NULL`;
   partial UK `(transfer_group_id, transfer_direction)`.
3. **Refund link** — `refund_of_id` only on REFUND rows; trigger requires it to
   be an EXPENSE of the same user.
4. **Category kind** — trigger: INCOME → income category; EXPENSE/REFUND →
   expense category; TRANSFER → no category.
5. **Ownership** — triggers reject any account / category / refund target /
   schedule / source message / goal that belongs to another user.
6. **Idempotency** — UK on `wa_message_id`, `(source_message_id, source_index)`,
   `(recurring_id, recurrence_date)`, `notification_logs.dedupe_key`.
7. **Audit immutability** — `UPDATE` on `audit_logs` raises; rows are only
   removed by the user-deletion cascade (right to erasure).
8. **ISO currency** — `^[A-Z]{3}$` checks.

Integration test: [`tests/integration/database-constraints.test.ts`](../tests/integration/database-constraints.test.ts).

## 4. Types & conventions

- **Money:** `NUMERIC(19,4)`; Prisma `Decimal` (decimal.js) in Node; strings on the wire.
- **IDs:** UUID v4 via `gen_random_uuid()` (PostgreSQL 13+ core).
- **Dates:** user-meaningful dates are `DATE` in the user's timezone; instants are `timestamptz`.
- **Naming:** snake_case tables/columns via `@map`/`@@map`; camelCase in TypeScript.
- **Soft delete:** only `transactions.deleted_at` (undo + audit coherence). All
  reads filter `deleted_at IS NULL`; reports include soft-deleted rows only in
  the `data_version` fingerprint.

## 5. Index strategy

| Query                                   | Index                                                                |
| --------------------------------------- | -------------------------------------------------------------------- |
| Period totals / reports                 | `(user_id, transaction_date)`                                        |
| Income vs expense in period             | `(user_id, type, transaction_date)`                                  |
| Category in period / budget utilisation | `(user_id, category_id, transaction_date)`                           |
| Recent history / undo last              | `(user_id, created_at)`                                              |
| Scheduler due scan                      | `recurring_transactions (status, next_run_date)`                     |
| Receipt dedupe                          | `whatsapp_messages (user_id, media_sha256)`                          |
| Report reuse                            | `generated_reports (user_id, type, start_date, end_date)`            |
| Expiry jobs                             | `generated_reports (expires_at)`, `conversation_states (expires_at)` |

## 6. Transaction safety

Multi-row operations (transfer legs, multi-transaction messages, contribution +
goal total, budget replacement) run inside `prisma.$transaction` together with
their audit-log rows. Scheduler jobs claim work with
`UPDATE … SET next_run_date = … WHERE id = $1 AND next_run_date = $2` so two
concurrent runs cannot both advance the same schedule; the unique
`(recurring_id, recurrence_date)` is the final guard.

## 7. Migrations

| Migration                      | Content                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `20261226000000_init`          | All tables, enums, indexes + hand-written CHECKs, partial unique indexes, ownership & audit triggers |
| `20261227000000_whatsapp_peer` | `whatsapp_messages.peer_wa_id` (+ digits CHECK) and `metadata`, ordering/recovery indexes            |

- Created with `prisma migrate dev` locally; applied with `prisma migrate deploy`
  in the `migrate` container before the backend starts.
- Hand-written SQL lives in the same migration file as the tables it protects.
- Never edit an applied migration; add a new one.
