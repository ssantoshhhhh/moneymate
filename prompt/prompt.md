# MASTER DEVELOPMENT PROMPT

# MoneyMate – AI-Powered Personal Finance Manager on WhatsApp

## 1. ROLE AND RESPONSIBILITY

Act as a Senior Software Architect, Full Stack Engineer, Backend Engineer, AI Engineer, Database Architect, Security Engineer, and Product Manager.

Your responsibility is to design and develop a production-ready personal finance management assistant called **MoneyMate**.

You must approach this project as a real-world software product rather than a basic demonstration project.

Build clean, modular, scalable, maintainable, secure, and well-documented software.

You are responsible for:

- Product architecture.
- Database design.
- Backend development.
- WhatsApp integration.
- AI integration.
- Financial calculations.
- Excel and PDF report generation.
- Automated notifications.
- Testing.
- Deployment.
- Technical documentation.

---

# 2. PRODUCT OVERVIEW

## Product Name: MoneyMate

**Tagline: Your Personal Finance Manager on WhatsApp.**

### Product Vision

MoneyMate is an AI-powered personal finance assistant that allows individuals to manage their entire financial life through WhatsApp conversations.

Users should be able to record expenses, track income, manage budgets, analyze spending habits, monitor recurring payments, create savings goals, and generate detailed financial reports simply by sending messages to their WhatsApp bot.

There must be no requirement for a separate website, dashboard, or mobile application.

WhatsApp is the primary and only user-facing interface.

### Core Philosophy

The user should never need to manually fill out complicated forms or navigate dashboards.

They should simply send messages like:

- I spent 200 on lunch.
- Received 15000 as salary.
- Paid 500 for petrol.
- I spent 1200 on groceries yesterday.
- How much did I spend this month?
- Generate my December financial report in Excel.
- Show my expenses between November 1 and December 15.
- Set my monthly shopping budget to 5000.

MoneyMate should understand these messages, process them accurately, store the information, and respond with useful financial insights.

---

# 3. TECHNOLOGY STACK

Use the following architecture.

## Backend

- Node.js
- TypeScript
- Express.js
- REST API architecture
- Modular layered architecture

## Database

- PostgreSQL
- Prisma ORM
- Database migrations
- Relational data modeling

## WhatsApp

- Official Meta WhatsApp Cloud API
- Webhook integration
- Incoming and outgoing messages
- WhatsApp document messaging
- WhatsApp media handling

## Artificial Intelligence

- OpenAI API
- Structured outputs
- Function/tool calling
- Natural language processing
- Transaction extraction
- Expense categorization
- AI-powered financial insights

## Voice and Image Processing

- Speech-to-text
- OCR
- Vision-capable AI model

## Excel and Reporting

- Python
- openpyxl
- pandas where appropriate
- Excel formulas
- Excel charts
- Conditional formatting
- Professional workbook formatting

Use a dedicated Python reporting service or an isolated reporting module invoked by the Node.js backend. Define a clear interface between the two services.

## Infrastructure

- Docker
- Docker Compose
- Git
- GitHub
- Azure VM or AWS EC2
- HTTPS
- Environment-based configuration

## Additional Libraries

- Zod
- Pino or Winston
- Jest or Vitest
- Node-cron
- BullMQ and Redis if background job processing is needed

Use compatible, maintained dependencies and document important version decisions.

---

# 4. SYSTEM ARCHITECTURE

Implement the following high-level architecture.

WhatsApp User
|
v
WhatsApp Cloud API
|
v
Node.js / Express Backend
|
v
Webhook Processing Layer
|
v
Message Classification
|
+---------------------------+
| |
v v
AI Processing Layer Command Processing
| |
v v
Transaction Extraction Financial Operations
| |
+-------------+-------------+
|
v
Business Logic Layer
|
+-------+-------+
| |
v v
PostgreSQL Report Engine
| |
v v
Financial Data Excel / PDF
| |
+-------+-------+
|
v
WhatsApp Response

All financial operations must be validated and authorized by backend business logic.

The AI layer must never directly execute SQL or independently mutate financial records.

---

# 5. WHATSAPP INTEGRATION

Integrate the official WhatsApp Cloud API.

Implement:

1. Webhook verification.
2. Incoming text messages.
3. Outgoing text messages.
4. Interactive messages.
5. Incoming voice messages.
6. Incoming images.
7. Document delivery.
8. Delivery status tracking.
9. Message ID deduplication.
10. Webhook signature validation.
11. Error handling and retry mechanisms.
12. Rate-limit handling.

Support incoming messages from multiple WhatsApp users.

Every incoming message must be mapped to the correct registered user.

Do not expose internal API endpoints or sensitive financial information through unverified webhook requests.

Implement a WhatsApp provider abstraction to make future provider changes easier.

---

# 6. USER MANAGEMENT

Automatically register a user when they initiate a conversation.

Store:

- User ID.
- Full name.
- WhatsApp phone number.
- Preferred currency.
- Timezone.
- Account status.
- Created date.
- Updated date.

Default configuration:

Currency: INR (₹)

Timezone: Asia/Kolkata

Support user-specific settings.

Implement:

- User registration.
- User profile updates.
- Currency preferences.
- Timezone preferences.
- Account deletion.
- Financial data export.
- User consent and privacy preferences.

Enforce strict user-level data isolation.

A user must never be able to access another user's transactions, reports, budgets, or savings goals.

---

# 7. TRANSACTION MANAGEMENT

This is the core functionality of MoneyMate.

Users should be able to record transactions through natural language.

### Example Messages

- I spent 250 on lunch.
- Paid 500 for petrol.
- Received 15000 as salary.
- Bought groceries for 1200.
- Spent 300 on movies yesterday.
- My friend returned 1000.
- Paid 2000 for electricity.
- Transferred 5000 to my savings account.

### Transaction Types

- INCOME
- EXPENSE
- REFUND
- TRANSFER

### Expense Categories

- Food
- Transportation
- Shopping
- Entertainment
- Education
- Healthcare
- Bills
- Rent
- Travel
- Subscriptions
- Personal Care
- Groceries
- Other

### Income Categories

- Salary
- Freelancing
- Business
- Investments
- Gifts
- Other

Allow users to create custom categories.

### Transaction Fields

- Transaction ID.
- User ID.
- Amount.
- Currency.
- Transaction type.
- Category.
- Description.
- Merchant.
- Payment method.
- Transaction date.
- Transaction time.
- Source.
- WhatsApp message ID.
- Created timestamp.
- Updated timestamp.

### Transaction Operations

Implement:

- Create transaction.
- Read transaction.
- Update transaction.
- Delete transaction.
- Search transactions.
- Filter transactions.
- View transaction history.
- Undo recent transaction.
- Correct transaction dates.
- Correct transaction categories.

### Important Rules

1. Never invent an amount.
2. Never assume missing transaction details.
3. Ask clarification when a message is ambiguous.
4. Support multiple transactions in one message.
5. Avoid duplicate transactions.
6. Confirm uncertain financial operations.
7. Preserve the original transaction history through audit logs.
8. Support refunds and transfers without double-counting income or expenses.

---

# 8. NATURAL LANGUAGE AI PROCESSING

Implement an intelligent conversation-processing system.

The bot should understand informal English and different ways of expressing financial transactions.

Examples:

"I had biryani for 180."

"Spent 50 on auto."

"Got 20k from my internship."

"Paid dad 2000."

"Yesterday I spent 100 on snacks and 60 on tea."

"Received 5 thousand from my friend."

The AI must convert messages into validated structured JSON.

Example:

{
"intent": "CREATE_TRANSACTION",
"transactions": [
{
"amount": "180.00",
"currency": "INR",
"type": "EXPENSE",
"category": "Food",
"description": "Biryani",
"transaction_date": "2026-12-26"
}
],
"requires_confirmation": false
}

Use a strict schema for validation.

### Supported Intents

- CREATE_TRANSACTION
- UPDATE_TRANSACTION
- DELETE_TRANSACTION
- GET_BALANCE
- GET_TRANSACTIONS
- GET_REPORT
- SET_BUDGET
- GET_BUDGET
- CREATE_SAVINGS_GOAL
- GET_FINANCIAL_INSIGHTS
- GET_RECURRING_TRANSACTIONS
- HELP
- UNKNOWN

The AI must identify intent before triggering business operations.

The backend must validate all extracted data.

For ambiguous requests, ask a follow-up question instead of guessing.

Maintain conversational context for incomplete multi-message requests.

---

# 9. FINANCIAL REPORTING AND QUERY SYSTEM

Implement natural-language financial queries.

Users should be able to ask:

- How much did I spend today?
- How much did I earn this month?
- What is my current balance?
- How much did I spend on food?
- Show my last 10 transactions.
- What was my biggest expense?
- Compare this month with last month.
- How much money did I save?
- Which category has the highest expenditure?
- Show my expenses for the last 30 days.

### WhatsApp Commands

| Command     | Action                    |
| ----------- | ------------------------- |
| /balance    | Current net balance       |
| /today      | Today's transactions      |
| /week       | Weekly summary            |
| /month      | Monthly summary           |
| /income     | Total income              |
| /expenses   | Total expenses            |
| /history    | Recent transactions       |
| /categories | Category breakdown        |
| /budget     | Budget status             |
| /goals      | Savings goals             |
| /report     | Generate financial report |
| /help       | Show available features   |

All financial calculations must be implemented in backend services.

Do not rely on AI-generated arithmetic.

Use decimal-safe financial calculations.

Clearly distinguish cash flow from account balance.

Transfers between accounts must not be counted as new income or expenses.

---

# 10. DETAILED EXCEL REPORT GENERATION

This is a major feature and must receive the same development priority as transaction management.

Whenever the user requests a financial report, MoneyMate must generate a detailed Excel workbook and deliver it through WhatsApp.

### A. Supported Reporting Periods

Support:

1. Daily reports.
2. Weekly reports.
3. Monthly reports.
4. Quarterly reports.
5. Yearly reports.
6. Custom date-range reports.
7. Category-specific reports.
8. Income-only reports.
9. Expense-only reports.

### Natural Language Examples

- Generate my December 2026 report.
- Give me my November expenses in Excel.
- Generate my report for this month.
- Generate a report from December 1 to December 15.
- Show my financial records between January 1 and March 31.
- Generate my yearly report for 2026.
- Give me an expense report for the last 90 days.
- Generate an Excel report for food expenses.

If dates are ambiguous, ask the user to clarify.

Interpret reporting periods using the user's timezone.

### B. Excel Workbook Sheets

Every comprehensive financial report should contain these sheets.

#### Sheet 1: Executive Summary

Include:

- Report title.
- Reporting period.
- Report generation timestamp.
- Opening balance, if reliable balance data exists.
- Total income.
- Total expenses.
- Total refunds.
- Total transfers.
- Net cash flow.
- Closing balance, if calculable.
- Savings amount.
- Savings rate.
- Total transactions.
- Average daily expenses.
- Highest expense.
- Highest expense category.

Include charts:

- Income vs Expenses.
- Category-wise Spending Distribution.
- Spending Trends.

#### Sheet 2: All Transactions

Include every transaction in the selected period.

Columns:

- Transaction ID.
- Date.
- Time.
- Description.
- Merchant.
- Type.
- Category.
- Amount.
- Currency.
- Payment Method.
- Transaction Source.
- Created At.

Features:

- Chronological sorting.
- Excel filters.
- Frozen headers.
- Currency formatting.
- Conditional formatting.
- Totals.
- Proper column widths.
- Excel table formatting.

#### Sheet 3: Category Breakdown

Include:

- Category.
- Total Expenses.
- Percentage of Total Expenses.
- Transaction Count.
- Average Transaction.
- Highest Transaction.
- Lowest Transaction.

Include a category-wise spending chart.

#### Sheet 4: Daily Breakdown

Include every date in the selected reporting period.

Columns:

- Date.
- Day.
- Income.
- Expenses.
- Refunds.
- Net Cash Flow.
- Transaction Count.

Include daily spending trend charts.

#### Sheet 5: Income Analysis

Include:

- Income Category.
- Total Income.
- Transaction Count.
- Average Income.
- Highest Income Transaction.
- Income Source.

#### Sheet 6: Expense Analysis

Include:

- Expense Category.
- Total Expenses.
- Transaction Count.
- Average Expense.
- Highest Expense.
- Lowest Expense.
- Percentage Contribution.

#### Sheet 7: Budget Analysis

Include:

- Category.
- Allocated Budget.
- Actual Spending.
- Remaining Budget.
- Budget Utilization.
- Budget Status.

Highlight exceeded budgets.

If no budget information is available, clearly indicate this.

#### Sheet 8: Recurring Transactions

Include:

- Description.
- Category.
- Amount.
- Frequency.
- Next Payment Date.
- Status.

Clearly distinguish actual transactions from scheduled future payments.

Do not count scheduled future payments as actual expenses.

### C. Excel Design

Generate professionally formatted financial workbooks.

Use:

- Professional headers.
- Consistent typography.
- Appropriate column widths.
- INR currency formatting by default.
- DD-MM-YYYY date formatting.
- Conditional formatting.
- Excel tables.
- Freeze panes.
- Meaningful chart titles.
- Formulas where appropriate.
- Clear reporting-period information.

Use Python and openpyxl for XLSX generation.

Keep Excel generation isolated from the core transaction service.

### D. WhatsApp Excel Delivery

Implement this workflow:

User requests report
↓
Parse reporting period
↓
Validate dates
↓
Retrieve user transactions
↓
Calculate financial metrics
↓
Generate workbook
↓
Validate workbook
↓
Upload document to WhatsApp
↓
Send document to user
↓
Record delivery status

Example:

User:

"Generate my December 2026 financial report."

Bot:

"Your December 2026 report is ready!

Total Income: ₹35,000
Total Expenses: ₹18,500
Net Cash Flow: ₹16,500
Total Transactions: 42

Your detailed Excel workbook is attached."

Attach:

December_2026_Financial_Report.xlsx

### E. Custom Reporting

Allow users to specify arbitrary date ranges.

Example:

"Generate my financial report from 01-11-2026 to 15-12-2026."

The generated workbook must include only transactions within that period.

Use inclusive start and end dates, implemented as a timezone-aware half-open database interval.

### F. Report History

Maintain a report history containing:

- Report ID.
- User ID.
- Report type.
- Start date.
- End date.
- File name.
- Generation timestamp.
- File location.
- Delivery status.
- Data version or generation metadata.

Allow users to request previously generated reports.

Regenerate reports when underlying transaction data has changed.

Use temporary secure file storage and automatic expiry.

### G. Report Integrity

Verify:

- Income totals reconcile.
- Expense totals reconcile.
- Category totals reconcile.
- Daily totals reconcile.
- Transfers are excluded from income and expenses.
- Refunds are handled consistently.
- No transactions outside the selected period are included.
- No data belonging to another user is included.

Never fabricate financial values.

Do not claim a report has been delivered until the WhatsApp API confirms the send request was accepted.

---

# 11. PDF REPORT GENERATION

Support an additional PDF export format.

Example requests:

- Generate my monthly report in PDF.
- Export my yearly financial statement.
- Give me a PDF of my expenses.

The PDF should include:

- Executive summary.
- Income and expenses.
- Category breakdown.
- Daily or monthly trends.
- Financial observations.
- Reporting period.

Use a consistent visual identity across PDF and Excel reports.

---

# 12. BUDGET MANAGEMENT

Users must be able to create monthly budgets.

Example:

"Set my food budget to 5000."

"Set my monthly shopping budget to 3000."

Features:

- Category-based budgets.
- Overall monthly budget.
- Budget tracking.
- Budget updates.
- Budget deletion.
- Budget utilization.
- Budget alerts.

Send notifications when the budget reaches:

- 50%.
- 80%.
- 100%.

Prevent duplicate notifications for the same threshold and budget period.

---

# 13. RECURRING TRANSACTIONS

Support recurring income and expenses.

Examples:

- Monthly salary.
- Rent.
- Internet.
- Electricity.
- Subscriptions.
- Loan repayments.

Features:

- Daily recurrence.
- Weekly recurrence.
- Monthly recurrence.
- Start date.
- End date.
- Next execution date.
- Pause.
- Resume.
- Delete.
- Upcoming payment notifications.

Use idempotent scheduled jobs.

A recurring payment must never be recorded twice due to a repeated scheduler execution.

---

# 14. SAVINGS GOALS

Allow users to define savings goals.

Examples:

- Save ₹50,000 in six months.
- Save ₹10,000 for a laptop.
- Save ₹1,00,000 for an emergency fund.

Track:

- Goal name.
- Target amount.
- Current saved amount.
- Target date.
- Progress percentage.
- Remaining amount.

Send progress notifications and milestone updates.

Do not automatically assume that unspent income has been saved. Savings goals must be tracked separately from actual account balances.

---

# 15. VOICE TRANSACTION PROCESSING

Allow users to send voice messages.

Example:

"I spent 150 rupees on lunch and 80 rupees on tea."

Processing:

WhatsApp Audio
↓
Download Media
↓
Speech-to-Text
↓
AI Transaction Extraction
↓
Validation
↓
Confirmation if required
↓
Database Storage
↓
WhatsApp Response

Support multiple transactions in one voice message.

Handle transcription uncertainty appropriately.

---

# 16. RECEIPT SCANNING

Users should be able to send bill and receipt images.

Extract:

- Merchant name.
- Total amount.
- Date.
- Tax.
- Individual items when available.
- Payment method.

Processing:

WhatsApp Image
↓
Download Image
↓
OCR / Vision Processing
↓
Extract Receipt Data
↓
Validate
↓
Ask for Confirmation
↓
Record Transaction

Prevent duplicate receipt submissions.

Never automatically create uncertain financial records.

---

# 17. AI FINANCIAL ASSISTANT

Create an intelligent assistant capable of analyzing historical transaction data.

Example questions:

- Where am I spending most of my money?
- Why are my expenses increasing?
- Compare the last three months.
- Which category consumes most of my income?
- How much can I save?
- What are my unusual expenses?
- Give me suggestions to control spending.
- How has my financial behavior changed?

Use structured data retrieval and backend calculations.

The AI should explain insights in simple language.

Never fabricate spending patterns or financial metrics.

Never expose another user's data.

---

# 18. DAILY AND MONTHLY NOTIFICATIONS

Implement configurable scheduled notifications.

### Daily Summary

Send a daily WhatsApp message at the user's preferred time.

Include:

- Total daily income.
- Total daily expenses.
- Net cash flow.
- Transaction count.
- Highest expense.

### Monthly Summary

At the beginning of each month, provide a summary of the previous month.

Include:

- Total income.
- Total expenses.
- Net cash flow.
- Savings rate.
- Top categories.
- Budget utilization.
- Month-over-month comparison.

Allow users to enable or disable notifications.

Respect WhatsApp messaging-window and approved template requirements.

---

# 19. DATABASE DESIGN

Use PostgreSQL with Prisma ORM.

Create these entities:

1. User.
2. Account.
3. Transaction.
4. Category.
5. Budget.
6. RecurringTransaction.
7. SavingsGoal.
8. NotificationPreference.
9. WhatsAppMessage.
10. AuditLog.
11. GeneratedReport.

### Important Database Requirements

- UUID primary keys.
- Foreign key relationships.
- Proper indexes.
- Decimal-safe financial amounts.
- Unique constraints for idempotency.
- Database migrations.
- Transaction-safe operations.
- User-level data isolation.
- Audit logging.

### Account Management

Support multiple accounts such as:

- Cash.
- Bank Account.
- Savings Account.
- Credit Card.

Transactions should optionally reference an account.

Transfers between two accounts must be represented as linked transfer records, not income or expenses.

Do not calculate a reliable current balance unless the relevant opening balances and transaction history are available.

---

# 20. BACKEND PROJECT STRUCTURE

Use a modular architecture.

src/
config/
database.ts
environment.ts
whatsapp.ts
openai.ts

modules/
users/
accounts/
transactions/
categories/
budgets/
reports/
report.controller.ts
report.service.ts
report.repository.ts
report-calculator.service.ts
report-date-parser.service.ts
excel/
pdf/

    recurring/
    goals/
    whatsapp/
    ai/
    voice/
    receipts/
    notifications/

middleware/
error-handler.ts
rate-limiter.ts
webhook-verification.ts

shared/
types/
constants/
validators/
utils/

app.ts
server.ts

prisma/
schema.prisma
migrations/

reporting-service/
app/
excel_generator.py
pdf_generator.py
report_calculator.py
validators.py
requirements.txt
Dockerfile

tests/
unit/
integration/
e2e/

The structure may evolve as development progresses, but maintain clear separation of responsibilities.

---

# 21. SECURITY REQUIREMENTS

Implement:

- WhatsApp webhook signature validation.
- Secure API credentials.
- Environment-based configuration.
- Input validation.
- Rate limiting.
- Secure file storage.
- User authorization.
- Database access isolation.
- Audit logging.
- Duplicate message protection.
- Error handling.
- Account deletion.
- Financial data export.

Never expose financial records in application logs.

Never expose access tokens.

Never allow AI-generated SQL to execute.

Use short-lived, protected download URLs if temporary file links are used.

---

# 22. ENVIRONMENT VARIABLES

Create a .env.example:

DATABASE_URL=
PORT=9000
NODE_ENV=development

WHATSAPP_ACCESS_TOKEN=
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_BUSINESS_ACCOUNT_ID=
WHATSAPP_VERIFY_TOKEN=
WHATSAPP_APP_SECRET=

OPENAI_API_KEY=
OPENAI_MODEL=

APP_TIMEZONE=Asia/Kolkata
DEFAULT_CURRENCY=INR

REPORTING_SERVICE_URL=
REPORTING_SERVICE_API_KEY=

REDIS_URL=

Never commit actual credentials.

---

# 23. TESTING STRATEGY

Implement unit, integration, and end-to-end tests.

### Transaction Tests

- Create expense.
- Create income.
- Update transaction.
- Delete transaction.
- Multiple transactions in one message.
- Refund processing.
- Transfer processing.
- Duplicate transaction prevention.

### Financial Calculation Tests

- Daily totals.
- Weekly totals.
- Monthly totals.
- Custom date-range totals.
- Balance calculations.
- Category breakdown.
- Refund treatment.
- Transfer exclusion.

### Excel Tests

- Monthly Excel report.
- Custom date-range Excel report.
- Correct transaction filtering.
- Correct worksheet generation.
- Correct formulas.
- Correct category totals.
- Correct daily totals.
- Correct charts.
- Correct currency formatting.
- Empty reporting period.
- Large reporting period.
- Cross-user data isolation.

### WhatsApp Tests

- Webhook verification.
- Incoming message processing.
- Outgoing response.
- Document upload.
- Document delivery failure.
- Duplicate webhook handling.

### Security Tests

- Unauthorized user.
- Cross-user access.
- Invalid webhook signature.
- Malformed messages.
- Rate limiting.

---

# 24. DEPLOYMENT

Prepare the application for Docker-based deployment.

Provide:

- Dockerfile for backend.
- Dockerfile for reporting service.
- docker-compose.yml.
- PostgreSQL service.
- Redis if required.
- Environment configuration.
- Database migrations.
- Health checks.
- Production logging.
- Graceful shutdown.
- HTTPS configuration.
- Deployment instructions.

The application must be deployable to Azure VM or AWS EC2.

Provide a detailed README covering local development, production deployment, WhatsApp setup, AI configuration, database setup, report generation, and troubleshooting.

---

# 25. DEVELOPMENT MILESTONES

Implement the system incrementally.

Do not attempt to build the entire product in one step.

## Phase 1 – Foundation

- Initialize TypeScript backend.
- Configure Express.
- Configure PostgreSQL.
- Configure Prisma.
- Create database schema.
- Create health-check endpoint.
- Configure logging.
- Add Docker setup.

## Phase 2 – WhatsApp Integration

- Configure Meta Cloud API.
- Implement webhook verification.
- Receive messages.
- Send responses.
- Register users.
- Test real WhatsApp communication.

## Phase 3 – Transaction Engine

- AI intent classification.
- Transaction extraction.
- Expense recording.
- Income recording.
- Transaction history.
- Transaction updates and deletion.
- Validation and confirmation.

## Phase 4 – Financial Reporting

- Balance calculation.
- Daily reports.
- Weekly reports.
- Monthly reports.
- Custom date-range queries.
- Category breakdown.

## Phase 5 – Excel and PDF Generation

- Excel reporting service.
- Eight-sheet workbook.
- Excel charts.
- Formatting.
- PDF reports.
- WhatsApp document delivery.
- Report history.
- Report integrity validation.

## Phase 6 – Budget and Recurring Payments

- Monthly budgets.
- Budget threshold alerts.
- Recurring transactions.
- Scheduled notifications.

## Phase 7 – Savings and AI Insights

- Savings goals.
- Financial analysis.
- Spending pattern identification.
- Conversational financial assistant.

## Phase 8 – Voice and Receipt Processing

- Voice message handling.
- Speech-to-text.
- Receipt image processing.
- OCR.
- Transaction confirmation.

## Phase 9 – Production Readiness

- Complete testing.
- Security review.
- Performance optimization.
- Docker deployment.
- Production configuration.
- Documentation.

---

# 26. CODING AGENT DEVELOPMENT RULES

Follow these instructions throughout the project.

1. Analyze the requirements before writing code.
2. Present the complete architecture first.
3. Identify dependencies and integration requirements.
4. Create an implementation roadmap.
5. Initialize the project with TypeScript.
6. Implement one milestone at a time.
7. Never place all business logic in one file.
8. Follow SOLID principles where appropriate.
9. Use strict TypeScript.
10. Use reusable services.
11. Use dependency injection where beneficial.
12. Write tests for important business logic.
13. Handle errors properly.
14. Document complex operations.
15. Keep the README updated.
16. Do not hardcode secrets.
17. Do not fabricate API responses or successful integrations.
18. Use mock adapters when credentials are unavailable.
19. Do not introduce unnecessary frameworks.
20. Maintain database migration integrity.
21. Validate all AI-generated structured outputs.
22. Ensure financial calculations are deterministic.
23. Verify every generated Excel report before sending.
24. Ensure every user can access only their own records.
25. Avoid implementing unnecessary frontend functionality.

After each milestone:

- Explain completed functionality.
- List created and modified files.
- Show relevant architecture changes.
- Provide installation and execution commands.
- Run tests.
- Report test results.
- Identify remaining issues.
- Wait for approval before beginning the next milestone.

---

# 27. FINAL ACCEPTANCE CRITERIA

The product is considered ready when a user can:

1. Start a WhatsApp conversation with MoneyMate.
2. Register automatically.
3. Record income through normal conversation.
4. Record expenses through normal conversation.
5. Edit and delete transactions.
6. Ask for current financial summaries.
7. Retrieve transaction history.
8. Set monthly budgets.
9. Receive budget notifications.
10. Track recurring expenses.
11. Create savings goals.
12. Send voice messages to record transactions.
13. Send receipts to extract financial information.
14. Ask AI questions about historical spending.
15. Request monthly Excel reports.
16. Request custom date-range Excel reports.
17. Receive detailed Excel workbooks directly through WhatsApp.
18. Request PDF financial statements.
19. Receive daily and monthly financial summaries.
20. Export and delete their financial data securely.

All financial calculations must reconcile with the actual underlying records.

All integrations must be tested before being marked complete.

The application must be maintainable and ready for future expansion.

---

# 28. FINAL PRODUCT EXPERIENCE

The following represents the expected user experience.

USER:
I spent 200 on lunch.

MONEYMATE:
Expense recorded successfully!

Amount: ₹200
Category: Food
Description: Lunch

USER:
How much did I spend this month?

MONEYMATE:
Your December financial summary:

Income: ₹35,000
Expenses: ₹18,500
Net Cash Flow: ₹16,500

Top spending category: Food.

USER:
Set my shopping budget to 5000.

MONEYMATE:
Your monthly Shopping budget has been set to ₹5,000.

USER:
Generate my December financial report in Excel.

MONEYMATE:
Your December financial report is ready!

Income: ₹35,000
Expenses: ₹18,500
Net Cash Flow: ₹16,500
Transactions: 42

Your detailed Excel workbook is attached.

USER:
Generate my report from November 1 to December 15.

MONEYMATE:
Your custom financial report is ready!

Period: 01-11-2026 to 15-12-2026.

Your Excel workbook is attached with detailed transaction records, daily breakdowns, category analysis, income analysis, expense analysis, and budget analysis.

---

# 29. FIRST ACTION REQUIRED

Do not immediately generate the entire application.

Start by producing the following deliverables:

1. Product Requirements Document.
2. High-Level System Architecture.
3. Database Entity Relationship Diagram.
4. Complete Prisma Database Schema.
5. Backend Module Structure.
6. WhatsApp Integration Flow.
7. AI Message Processing Flow.
8. Financial Calculation Design.
9. Excel Report Generation Architecture.
10. Development Milestone Plan.
11. Environment Configuration Requirements.
12. Testing Strategy.

Identify any architectural conflicts or missing requirements before implementation.

Once the architecture and database design are complete, start Phase 1.

**IMPORTANT: Build MoneyMate as a WhatsApp-first financial product. Do not create a web application, dashboard, or mobile application. Keep all user-facing functionality inside WhatsApp.**
