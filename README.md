# Personal Finance / Expense Intelligence App

Local-first finance dashboard for turning raw transactions into useful expense intelligence. It stores data in SQLite, categorizes spend with configurable rules, tracks budgets and goals, detects recurring charges and unusual expenses, forecasts cash flow, and exposes both a browser dashboard and JSON APIs.

## Features

- SQLite-backed accounts, transactions, budgets, goals, and categorization rules.
- Manual transaction creation and CSV import from the dashboard.
- Bank import presets for generic CSV, HDFC, ICICI, SBI, Amex, and UPI-style exports.
- Merchant intelligence that keeps raw merchant names while grouping variants into canonical merchants.
- Rule-backed automatic categorization for income, rent, groceries, dining, transport, subscriptions, shopping, utilities, health, travel, investments, and transfers.
- Editable transactions with save/delete actions and rule suggestions when a category is changed manually.
- Transaction splits for assigning one expense across multiple categories.
- Exact duplicate skipping plus fuzzy duplicate review for near-identical transactions.
- Staged import review queue before committing CSV rows.
- Custom CSV import mapping builder for bank exports with non-standard column names.
- Budget health with alert thresholds and current-month utilization.
- Budget drilldowns that show the transactions behind a category's usage.
- Recurring expense detection using merchant cadence, amount stability, missed-cycle detection, and confidence scoring.
- Recurring bill prediction calendar with expected date, amount, confidence, and status.
- Subscription status tracking with monitor/keep/cancel states.
- Cash-flow risk alerts that project upcoming bills against a 45-day balance buffer.
- Month-over-month spending change attribution by category and merchant.
- Statistical anomaly detection against recent category baselines.
- Anomaly explanations with comparable historical transactions, baseline, and threshold.
- Canvas charting for category spend, cash-flow trend, budget burn, and net-worth trend.
- Net worth tracker for assets, liabilities, snapshots, and month-over-month trend.
- Account reconciliation against statement balances with variance status.
- Privacy mode for masking amounts and merchant/account names during demos.
- Transaction attachments for receipt text, links, notes, or local references.
- Rule testing sandbox that previews which transactions a new rule would change.
- Rule version history for categorization changes and affected transaction previews.
- Local Naive Bayes-style category classifier trained from existing categorized transactions.
- Rule/ML conflict resolver for category disagreements.
- Natural-language finance queries for spend, anomalies, budgets, subscriptions, and forecast questions.
- Advanced finance queries for month comparisons, top merchants, budget thresholds, and month-over-month changes.
- Savings goal simulator for category reductions and extra monthly contributions.
- Scenario planner for salary changes, rent changes, subscription cancellation, one-time expenses, and investment contributions.
- Saved transaction views for high-value, uncategorized, needs-review, subscription, budget-offender, and custom searches.
- Data quality dashboard for missing categories, duplicate candidates, stale rules, staged imports, reconciliation variance, and attachment coverage.
- Forecast backtesting that compares historical projections with actual income and expense.
- Markdown monthly report generator.
- Audit trail for creates, edits, deletes, imports, rules, net worth, reconciliation, and transaction splits.
- Multiple local profiles backed by separate SQLite databases.
- JSON export, health check, and Prometheus-style metrics endpoint.
- Node test suite, API smoke test, and optional Playwright browser flow.
- Dockerfile, GitHub Actions CI, and optional demo recorder script.

## Tech Stack

- Node.js 22
- Native `node:sqlite`
- Vanilla JavaScript, HTML, and CSS
- SQLite WAL mode
- Node test runner
- Yarn 1 scripts

## Run Locally

```bash
yarn install
yarn seed
yarn dev
```

Open:

```text
http://127.0.0.1:4200
```

The app also works without pre-seeding. Open the dashboard and click `Seed demo`.

## Test

```bash
yarn test
yarn test:e2e
yarn test:browser
```

`yarn test:browser` runs a real dashboard flow when Playwright is available. In restricted environments it skips cleanly if a local browser/server bind is blocked.

## Docker

```bash
docker build -t expense-intelligence .
docker run --rm -p 4200:4200 -v "$PWD/data:/app/data" expense-intelligence
```

## Deployment Notes

This project is intentionally single-process and local-first. For a public demo, run it on a small VM or container host with a persistent volume mounted at `/app/data`, set `HOST=0.0.0.0`, and put HTTPS/basic auth in front of it with a reverse proxy. Do not expose a personal finance database publicly without authentication.

## Demo Recording

Recorded walkthrough:

[Watch the demo video](demo-videos/expense-intelligence-demo.webm)

```bash
yarn demo:record
```

The script records a seeded dashboard walkthrough to `demo-videos/` when Playwright is installed.

## Import CSV

```bash
yarn import:csv examples/sample-transactions.csv
```

Required columns:

```text
date,account,merchant,description,amount,currency
```

Negative amounts are expenses. Positive amounts are income.

The dashboard import preset selector also supports common statement shapes:

- Generic CSV: `date,account,merchant,description,amount,currency`
- HDFC/ICICI/SBI: date + narration/remarks + debit/credit columns
- Amex: date + description + amount
- UPI export: date + payee/narration + paid/received or debit/credit columns

## API

- `GET /health` - service status.
- `GET /api/profiles` - list local SQLite profiles.
- `POST /api/profiles` - create or switch to a profile.
- `POST /api/profiles/switch` - switch active profile database.
- `GET /api/state` - dashboard state with transactions, budgets, goals, insights, anomalies, recurring expenses, and forecast.
- `POST /api/demo/seed` - reset and load demo data.
- `POST /api/transactions` - create a transaction.
- `PATCH /api/transactions/:id` - edit a transaction.
- `DELETE /api/transactions/:id` - delete a transaction.
- `POST /api/transactions/:id/splits` - save split categories for one transaction.
- `POST /api/import/csv` - import CSV text.
- `POST /api/import/stage` - stage CSV rows for review.
- `POST /api/import/batches/:id/commit` - commit staged import rows.
- `GET /api/import/mappings` - list custom import mappings.
- `POST /api/import/mappings` - create or update a custom import mapping.
- `POST /api/import/mappings/preview` - preview parsing for a custom import mapping.
- `POST /api/budgets` - create or update a category budget.
- `GET /api/budgets/:category/transactions` - inspect transactions behind a budget.
- `POST /api/goals` - create or update a savings goal.
- `POST /api/rules` - create or update a categorization rule.
- `POST /api/rules/preview` - preview affected transactions for a rule.
- `GET /api/rules/:id/versions` - inspect rule version history.
- `POST /api/category-conflicts/:id/resolve` - resolve a rule/ML categorization conflict.
- `POST /api/transactions/:id/attachments` - add a transaction attachment.
- `GET /api/attachments` - list saved transaction attachments.
- `GET /api/saved-views` - list built-in and custom saved views.
- `POST /api/saved-views` - create or update a custom saved view.
- `GET /api/saved-views/:id/results` - run a saved view.
- `POST /api/net-worth/items` - create or update an asset/liability.
- `POST /api/net-worth/snapshots` - create or update a net-worth monthly snapshot.
- `POST /api/reconciliation` - compare expected account balance with statement balance.
- `POST /api/ml/categorize` - predict a category from local training data.
- `POST /api/subscriptions` - update recurring merchant status.
- `POST /api/query` - answer a natural-language finance query.
- `POST /api/simulate/goal` - simulate goal timelines from spend reductions.
- `POST /api/scenario/plan` - model salary, rent, subscription, one-time expense, and investment changes.
- `GET /api/reports/monthly?month=YYYY-MM` - generate a Markdown monthly report.
- `GET /api/audit` - inspect audit events.
- `GET /api/export` - export all local data.
- `GET /metrics` - Prometheus-style metrics.

## Example Resume Bullets

```latex
\resumeItem{Built a local-first personal finance intelligence app with SQLite-backed profiles, bank-statement import presets, staged import review, merchant normalization, transaction splits, rule previews, editable transactions, duplicate detection, budget drilldowns, net-worth tracking, reconciliation, audit trails, JSON export, metrics, privacy mode, and a canvas-chart dashboard.}
\resumeItem{Implemented analytics and intelligence workflows for rule/ML category conflict resolution, custom CSV mapping, recurring-bill confidence scoring, cash-flow risk alerts, change attribution, transaction attachments, saved views, data-quality scoring, forecast backtesting, monthly reports, scenario planning, and local ML categorization using Node.js, native SQLite, and vanilla JavaScript.}
```
