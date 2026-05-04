import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/server/server.mjs";

test("dashboard API smoke flow", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "finance-e2e-"));
  const server = await createApp({ dbPath: path.join(dir, "e2e.sqlite") });
  try {
    await listen(server);
  } catch (error) {
    server.financeStore.close();
    if (error.code === "EPERM" || error.code === "EACCES") {
      t.skip(`Local server bind blocked by environment: ${error.code}`);
      return;
    }
    throw error;
  }
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const health = await getJson(`${baseUrl}/health`);
    assert.equal(health.status, "ok");

    const seeded = await postJson(`${baseUrl}/api/demo/seed`, {});
    assert.ok(seeded.summary.transactionCount > 20);

    const created = await postJson(`${baseUrl}/api/transactions`, {
      occurredAt: "2026-05-06",
      accountName: "HDFC Salary",
      merchant: "Cult Fit",
      description: "Gym membership",
      amount: -2200,
      category: "Health"
    });
    assert.equal(created.transaction.category, "Health");
    assert.ok(created.state.transactions.some((item) => item.merchant === "Cult Fit"));

    const updated = await patchJson(`${baseUrl}/api/transactions/${created.transaction.id}`, {
      ...created.transaction,
      category: "Fitness"
    });
    assert.equal(updated.transaction.category, "Fitness");
    assert.equal(updated.suggestedRule.category, "Fitness");

    const importResult = await postJson(`${baseUrl}/api/import/csv`, {
      preset: "hdfc",
      csv: [
        "Date,Narration,Withdrawal Amt.,Deposit Amt.",
        "2026-05-07,UPI-SWIGGY-882922,1390,"
      ].join("\n")
    });
    assert.equal(importResult.count, 1);
    assert.equal(importResult.imported[0].canonicalMerchant, "Swiggy");

    const staged = await postJson(`${baseUrl}/api/import/stage`, {
      preset: "generic",
      csv: [
        "date,account,merchant,description,amount,currency",
        "2026-05-08,HDFC Salary,BookMyShow,Movie tickets,-1450,INR"
      ].join("\n")
    });
    assert.equal(staged.batch.status, "staged");
    const committed = await postJson(`${baseUrl}/api/import/batches/${staged.batch.id}/commit`, {
      selectedIds: [staged.batch.transactions[0].id]
    });
    assert.equal(committed.count, 1);

    const split = await postJson(`${baseUrl}/api/transactions/${importResult.imported[0].id}/splits`, {
      splits: [
        { category: "Dining", amount: 900 },
        { category: "Entertainment", amount: 490 }
      ]
    });
    assert.equal(split.transaction.splits.length, 2);

    const mapping = await postJson(`${baseUrl}/api/import/mappings`, {
      name: "E2E mapping",
      mapping: {
        date: "date",
        account: "account",
        merchant: "merchant",
        description: "description",
        amount: "amount",
        currency: "currency"
      }
    });
    assert.equal(mapping.mapping.name, "E2E mapping");

    const mappingPreview = await postJson(`${baseUrl}/api/import/mappings/preview`, {
      mappingId: mapping.mapping.id,
      csv: [
        "date,account,merchant,description,amount,currency",
        "2026-05-10,HDFC Salary,Cult Fit,Gym,-2200,INR"
      ].join("\n")
    });
    assert.equal(mappingPreview.count, 1);

    const attachment = await postJson(`${baseUrl}/api/transactions/${importResult.imported[0].id}/attachments`, {
      fileName: "swiggy.txt",
      content: "receipt",
      note: "meal"
    });
    assert.equal(attachment.attachment.fileName, "swiggy.txt");

    const budgetDrilldown = await getJson(`${baseUrl}/api/budgets/Rent/transactions`);
    assert.ok(budgetDrilldown.transactions.length >= 1);

    const rulePreview = await postJson(`${baseUrl}/api/rules/preview`, {
      pattern: "swiggy",
      category: "Dining"
    });
    assert.ok(rulePreview.count >= 1);

    const ml = await postJson(`${baseUrl}/api/ml/categorize`, {
      merchant: "Zomato",
      description: "Dinner order"
    });
    assert.notEqual(ml.category, "Uncategorized");

    const netWorth = await postJson(`${baseUrl}/api/net-worth/items`, {
      name: "Brokerage",
      type: "asset",
      value: 90000,
      asOf: "2026-05-08"
    });
    assert.ok(netWorth.state.netWorth.netWorth > 0);

    const account = seeded.accounts.find((item) => item.name === "HDFC Salary");
    const reconciliation = await postJson(`${baseUrl}/api/reconciliation`, {
      accountId: account.id,
      statementDate: "2026-05-08",
      statementBalance: 500000
    });
    assert.equal(reconciliation.reconciliation.status, "needs_review");

    const query = await postJson(`${baseUrl}/api/query`, {
      query: "show unusual shopping expenses"
    });
    assert.match(query.answer, /unusual|No unusual/i);

    const report = await getJson(`${baseUrl}/api/reports/monthly?month=2026-04`);
    assert.match(report.markdown, /Finance Report - 2026-04/);

    const profiles = await getJson(`${baseUrl}/api/profiles`);
    assert.ok(profiles.profiles.some((item) => item.name === "default"));

    const audit = await getJson(`${baseUrl}/api/audit?limit=20`);
    assert.ok(audit.events.length >= 1);

    const simulation = await postJson(`${baseUrl}/api/simulate/goal`, {
      categoryReductions: { Dining: 20, Shopping: 10 },
      monthlyContribution: 10000
    });
    assert.ok(simulation.simulations.length >= 1);

    const subscription = seeded.recurring[0];
    const preference = await postJson(`${baseUrl}/api/subscriptions`, {
      merchantKey: subscription.merchantKey,
      merchant: subscription.canonicalMerchant,
      status: "cancel",
      note: "review later"
    });
    assert.equal(preference.preference.status, "cancel");

    const savedView = await postJson(`${baseUrl}/api/saved-views`, {
      name: "E2E high value",
      filters: { type: "expense", minAmount: 10000, viewKind: "transactions" }
    });
    assert.equal(savedView.view.name, "E2E high value");
    const savedViewRows = await getJson(`${baseUrl}/api/saved-views/${savedView.view.id}/results`);
    assert.ok(savedViewRows.rows.length >= 1);

    const scenario = await postJson(`${baseUrl}/api/scenario/plan`, {
      salaryDeltaPercent: 8,
      cancelMerchants: "netflix",
      investmentContribution: 5000
    });
    assert.ok(Number.isFinite(scenario.scenario.monthlyDelta));

    const attachments = await getJson(`${baseUrl}/api/attachments`);
    assert.ok(attachments.attachments.length >= 1);

    const latestState = await getJson(`${baseUrl}/api/state`);
    assert.ok(latestState.dataQuality.score <= 100);
    assert.ok(latestState.forecastBacktest.sampleSize >= 1);

    const deleted = await deleteJson(`${baseUrl}/api/transactions/${created.transaction.id}`);
    assert.equal(deleted.transaction.id, created.transaction.id);

    const metrics = await fetch(`${baseUrl}/metrics`).then((response) => response.text());
    assert.match(metrics, /finance_transactions_total/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.financeStore.close();
  }
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function getJson(url) {
  const response = await fetch(url);
  assert.equal(response.ok, true);
  return response.json();
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.equal(response.ok, true);
  return response.json();
}

async function patchJson(url, body) {
  const response = await fetch(url, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.equal(response.ok, true);
  return response.json();
}

async function deleteJson(url) {
  const response = await fetch(url, { method: "DELETE" });
  assert.equal(response.ok, true);
  return response.json();
}
