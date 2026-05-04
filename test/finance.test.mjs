import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { categorizeTransaction } from "../src/core/categorizer.mjs";
import { parseTransactionCsv } from "../src/core/csv.mjs";
import { canonicalizeMerchant } from "../src/core/merchant.mjs";
import { FinanceStore } from "../src/core/store.mjs";

async function createStore() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "finance-store-"));
  return new FinanceStore({ dbPath: path.join(dir, "test.sqlite") }).init();
}

test("categorizes common merchants with rule-backed matching", () => {
  assert.equal(categorizeTransaction({ merchant: "Netflix", amount: -649 }), "Subscriptions");
  assert.equal(categorizeTransaction({ merchant: "Oracle", description: "Salary", amount: 185000 }), "Income");
  assert.equal(categorizeTransaction({ merchant: "Unknown Vendor", amount: -900 }), "Uncategorized");
});

test("normalizes bank CSV presets and canonical merchants", () => {
  assert.equal(canonicalizeMerchant("AMZN MKTP PAYU 123456"), "Amazon");
  assert.equal(canonicalizeMerchant("UPI-SWIGGY-882922"), "Swiggy");

  const hdfc = parseTransactionCsv([
    "Date,Narration,Withdrawal Amt.,Deposit Amt.",
    "2026-05-04,UPI-SWIGGY-882922,1390,"
  ].join("\n"), { preset: "hdfc" });

  const amex = parseTransactionCsv([
    "Date,Description,Amount",
    "2026-05-05,Amazon Marketplace,2500"
  ].join("\n"), { preset: "amex" });

  assert.equal(hdfc[0].amount, -1390);
  assert.equal(amex[0].amount, -2500);
});

test("seeds demo portfolio and computes finance intelligence", async () => {
  const store = await createStore();
  const state = store.seedDemo();

  assert.equal(state.summary.transactionCount, 34);
  assert.ok(state.summary.monthIncome > 0);
  assert.ok(state.summary.monthExpense > 0);
  assert.ok(state.summary.recurringCount >= 2);
  assert.ok(state.summary.anomalyCount >= 1);
  assert.ok(state.summary.activeBudgetCount >= 9);
  assert.ok(state.budgetHealth.some((budget) => budget.category === "Rent"));
  assert.ok(state.duplicateCandidates.length >= 1);
  assert.ok(state.merchantSummary.some((merchant) => merchant.canonicalMerchant === "Amazon"));
  assert.ok(state.insights.length > 0);

  store.close();
});

test("imports CSV, skips duplicates, and applies category rules", async () => {
  const store = await createStore();
  store.upsertRule({ pattern: "bookmyshow", category: "Entertainment" });
  const csv = [
    "date,account,merchant,description,amount,currency",
    "2026-05-04,HDFC Salary,BookMyShow,Movie tickets,-1450,INR",
    "2026-05-04,HDFC Salary,BookMyShow,Movie tickets,-1450,INR",
    "2026-05-05,HDFC Salary,Oracle,Salary,185000,INR"
  ].join("\n");

  const result = store.importCsv(csv, { preset: "generic" });
  const transactions = store.listTransactions({ limit: 10 });

  assert.equal(result.count, 2);
  assert.equal(result.duplicateCount, 1);
  assert.ok(transactions.some((item) => item.category === "Entertainment"));
  assert.ok(transactions.some((item) => item.category === "Income"));

  store.close();
});

test("edits, deletes, suggests category rules, and drills down budgets", async () => {
  const store = await createStore();
  store.seedDemo();
  const target = store.listTransactions({ q: "Apple", limit: 10 })[0];

  const updated = store.updateTransaction(target.id, {
    ...target,
    category: "Electronics",
    description: "Phone upgrade"
  });

  assert.equal(updated.transaction.category, "Electronics");
  assert.equal(updated.suggestedRule.category, "Electronics");

  const budgetTransactions = store.getBudgetTransactions("Electronics");
  assert.equal(budgetTransactions.length, 1);

  const deleted = store.deleteTransaction(target.id);
  assert.equal(deleted.id, target.id);
  assert.throws(() => store.getTransaction(target.id), /Transaction not found/);

  store.close();
});

test("answers queries, simulates goals, generates reports, and tracks subscription preferences", async () => {
  const store = await createStore();
  store.seedDemo();

  const query = store.answerQuery("How much did I spend on food in April 2026?");
  assert.match(query.answer, /spent/i);
  assert.ok(Array.isArray(query.matches));

  const simulation = store.simulateGoal({
    categoryReductions: { Dining: 20, Shopping: 15 },
    monthlyContribution: 10000
  });
  assert.equal(simulation.simulations[0].name, "Emergency fund");
  assert.ok(simulation.simulations[0].projectedMonthlySavings > 0);

  const report = store.generateMonthlyReport({ month: "2026-04" });
  assert.match(report.markdown, /Finance Report - 2026-04/);
  assert.match(report.markdown, /Budget Alerts/);

  const recurring = store.getState().recurring[0];
  const preference = store.updateSubscriptionPreference({
    merchantKey: recurring.merchantKey,
    merchant: recurring.canonicalMerchant,
    status: "keep",
    note: "required"
  });
  assert.equal(preference.status, "keep");
  assert.equal(store.getState().recurring.find((item) => item.merchantKey === recurring.merchantKey).status, "keep");

  store.close();
});

test("supports splits, import review queue, rule preview, classifier, net worth, reconciliation, and audit", async () => {
  const store = await createStore();
  store.seedDemo();

  const amazon = store.listTransactions({ q: "Amazon Pay", limit: 5 })[0];
  const split = store.setTransactionSplits(amazon.id, [
    { category: "Shopping", amount: 26000 },
    { category: "Utilities", amount: 5800 }
  ]);
  assert.equal(split.splits.length, 2);
  assert.ok(store.getState().categorySpend.some((item) => item.category === "Utilities"));

  const batch = store.stageImportCsv([
    "Date,Narration,Withdrawal Amt.,Deposit Amt.",
    "2026-05-09,UPI-SWIGGY-112233,1290,"
  ].join("\n"), { preset: "hdfc" });
  assert.equal(batch.status, "staged");
  assert.equal(batch.transactions.length, 1);
  const committed = store.commitImportBatch(batch.id, { selectedIds: [batch.transactions[0].id] });
  assert.equal(committed.count, 1);

  const preview = store.previewRule({ pattern: "swiggy", category: "Dining" });
  assert.ok(preview.count >= 1);

  const prediction = store.predictCategory({ merchant: "Zomato", description: "Dinner", amount: -700 });
  assert.notEqual(prediction.category, "Uncategorized");

  const item = store.upsertNetWorthItem({ name: "Crypto", type: "asset", value: 25000, asOf: "2026-05-04" });
  assert.equal(item.type, "asset");
  const snapshot = store.upsertNetWorthSnapshot({ month: "2026-06", assets: 760000, liabilities: 25000 });
  assert.equal(snapshot.netWorth, 735000);
  assert.ok(store.getNetWorthState().netWorth > 0);

  const account = store.listAccounts().find((row) => row.name === "HDFC Salary");
  const reconciliation = store.reconcileAccount({
    accountId: account.id,
    statementDate: "2026-05-09",
    statementBalance: 500000
  });
  assert.equal(reconciliation.status, "needs_review");

  const audit = store.listAuditEvents({ limit: 50 });
  assert.ok(audit.some((event) => event.action === "transaction.splits.updated"));
  assert.ok(audit.some((event) => event.action === "import.committed"));

  store.close();
});

test("upserts budgets and goals for dashboard state", async () => {
  const store = await createStore();
  store.addTransaction({
    occurredAt: "2026-05-01",
    accountName: "Primary",
    merchant: "BigBasket",
    description: "Grocery order",
    amount: -5000
  });
  store.upsertBudget({ category: "Groceries", monthlyLimit: 6000, alertThreshold: 70 });
  store.upsertGoal({ name: "Emergency fund", targetAmount: 100000, currentAmount: 30000, dueDate: "2026-12-31" });

  const state = store.getState();
  assert.equal(state.budgetHealth[0].status, "watch");
  assert.equal(state.goals[0].name, "Emergency fund");

  store.close();
});

test("supports custom mappings, attachments, saved views, scenario planning, and quality checks", async () => {
  const store = await createStore();
  store.seedDemo();

  const mapping = store.upsertImportMapping({
    name: "Custom import",
    mapping: {
      date: "txn_date",
      account: "wallet",
      merchant: "payee",
      description: "memo",
      debit: "paid",
      credit: "received",
      currency: "currency",
      category: "category"
    }
  });
  const preview = store.previewImportMapping({
    mappingId: mapping.id,
    csv: [
      "txn_date,wallet,payee,memo,paid,received,currency,category",
      "2026-05-09,Primary,Cult Fit,Gym,2200,,INR,Health"
    ].join("\n")
  });
  assert.equal(preview.count, 1);
  assert.equal(preview.rows[0].amount, -2200);

  const imported = store.importCsv([
    "txn_date,wallet,payee,memo,paid,received,currency,category",
    "2026-05-09,Primary,Cult Fit,Gym,2200,,INR,Health"
  ].join("\n"), { mappingId: mapping.id });
  assert.equal(imported.count, 1);

  const transaction = imported.imported[0];
  const attachment = store.addAttachment({
    transactionId: transaction.id,
    fileName: "cult-fit.txt",
    content: "Receipt text",
    note: "Annual plan"
  });
  assert.equal(attachment.fileName, "cult-fit.txt");

  const view = store.upsertSavedView({
    name: "Health expenses",
    filters: { category: "Health", type: "expense", viewKind: "transactions" }
  });
  const viewResults = store.getSavedViewResults(view.id);
  assert.ok(viewResults.rows.some((item) => item.merchant === "Cult Fit"));

  const scenario = store.planScenario({
    salaryDeltaPercent: 10,
    cancelMerchants: "netflix",
    investmentContribution: 10000
  });
  assert.ok(scenario.scenario.projectedBalance3Months > 0);

  const state = store.getState();
  assert.ok(state.cashFlowRisk.projectedBalance);
  assert.ok(state.forecastBacktest.sampleSize >= 1);
  assert.ok(state.changeAttribution.currentMonth);
  assert.ok(state.dataQuality.score <= 100);
  assert.ok(state.attachments.length >= 1);
  assert.ok(state.savedViews.some((item) => item.name === "Health expenses"));
  assert.ok(state.ruleVersions.length >= 1);

  store.close();
});
