#!/usr/bin/env node
import { mkdtemp, mkdir, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "../src/server/server.mjs";

const playwright = await loadPlaywright();
if (!playwright) {
  console.error("Playwright is not installed. Run `yarn add -D playwright` if you want demo recording.");
  process.exit(1);
}

const outputDir = path.resolve("demo-videos");
await mkdir(outputDir, { recursive: true });

const dir = await mkdtemp(path.join(os.tmpdir(), "finance-demo-"));
const server = await createApp({ dbPath: path.join(dir, "demo.sqlite") });
await listen(server);
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const browser = await playwright.chromium.launch({ headless: true });
const context = await browser.newContext({
  acceptDownloads: true,
  viewport: { width: 1600, height: 1300 },
  recordVideo: { dir: outputDir, size: { width: 1600, height: 1300 } }
});
const page = await context.newPage();

try {
  await step("Open dashboard", async () => {
    await page.goto(baseUrl);
    await page.getByText("Expense Intelligence").waitFor();
  });

  await step("Seed demo portfolio", async () => {
    await page.getByRole("button", { name: "Seed demo" }).click();
    await waitForText("Demo data seeded");
  });

  await step("Create a manual transaction", async () => {
    await fillForm("#transactionForm", {
      occurredAt: "2026-05-09",
      accountName: "HDFC Salary",
      merchant: "Cult Fit",
      amount: "-2200",
      description: "Gym membership",
      category: "Health"
    });
    await clickFormButton("#transactionForm", "Create transaction");
    await waitForText("Transaction created");
  });

  await step("Update the created transaction from the table", async () => {
    await page.locator("#transactions").scrollIntoViewIfNeeded();
    const row = page.locator("#transactions tr", { hasText: "Cult Fit" }).first();
    await row.locator('[data-field="category"]').fill("Fitness");
    await row.locator('button[data-action="save"]').click();
    await waitForText("Transaction updated");
  });

  await step("Create another transaction for delete coverage", async () => {
    await page.locator("#transactionForm").scrollIntoViewIfNeeded();
    await fillForm("#transactionForm", {
      occurredAt: "2026-05-10",
      accountName: "HDFC Salary",
      merchant: "Demo Delete",
      amount: "-999",
      description: "Temporary test transaction",
      category: "Misc"
    });
    await clickFormButton("#transactionForm", "Create transaction");
    await waitForText("Transaction created");
  });

  await step("Delete the temporary transaction", async () => {
    await page.locator("#transactions").scrollIntoViewIfNeeded();
    const row = page.locator("#transactions tr", { hasText: "Demo Delete" }).first();
    await row.locator('button[data-action="delete"]').click();
    await waitForText("Transaction deleted");
  });

  await step("Split an expense into two categories", async () => {
    await fillForm("#splitForm", {
      categoryA: "Shopping",
      amountA: "1500",
      categoryB: "Health",
      amountB: "700"
    });
    await clickFormButton("#splitForm", "Save split");
    await waitForText("Transaction split saved");
  });

  await step("Attach receipt evidence to a transaction", async () => {
    await fillForm("#attachmentForm", {
      fileName: "cult-fit-receipt.txt",
      note: "Annual gym receipt",
      content: "Receipt ID CF-2026-0509 for local demo recording."
    });
    await clickFormButton("#attachmentForm", "Save attachment");
    await waitForText("Attachment saved");
  });

  await step("Save a new budget", async () => {
    await fillForm("#budgetForm", {
      category: "Fitness",
      monthlyLimit: "5000",
      alertThreshold: "80"
    });
    await clickFormButton("#budgetForm", "Save budget");
    await waitForText("Budget saved");
  });

  await step("Preview a categorization rule", async () => {
    await fillForm("#ruleForm", {
      pattern: "cult fit",
      category: "Fitness"
    });
    await page.locator("#previewRule").click();
    await waitForText("Rule preview");
  });

  await step("Save the categorization rule", async () => {
    await clickFormButton("#ruleForm", "Save rule");
    await waitForText("Categorization rule saved");
  });

  await step("Stage a CSV import for review", async () => {
    await setCsv([
      "date,account,merchant,description,amount,currency",
      "2026-05-11,HDFC Salary,BookMyShow,Movie tickets,-1450,INR",
      "2026-05-12,HDFC Salary,Oracle,Bonus,15000,INR"
    ].join("\n"));
    await page.locator("#stageCsv").click();
    await waitForText("CSV staged for review");
  });

  await step("Commit the staged import queue", async () => {
    await page.locator("#importQueue").scrollIntoViewIfNeeded();
    await page.locator("#importQueue button[data-batch]").first().click();
    await waitForText("Staged import committed");
  });

  await step("Import another CSV immediately", async () => {
    await page.locator("#csvForm").scrollIntoViewIfNeeded();
    await setCsv([
      "date,account,merchant,description,amount,currency",
      "2026-05-13,HDFC Salary,Amazon,USB cable,-850,INR"
    ].join("\n"));
    await clickFormButton("#csvForm", "Import CSV");
    await waitForText(/Imported \d+ transactions/);
  });

  await step("Preview custom import mapping", async () => {
    await fillForm("#mappingForm", {
      name: "Demo mapped CSV",
      date: "txn_date",
      account: "wallet",
      merchant: "payee",
      description: "memo",
      amount: "",
      debit: "paid",
      credit: "received",
      currency: "currency",
      category: "category"
    });
    await setCsv([
      "txn_date,wallet,payee,memo,paid,received,currency,category",
      "2026-05-14,HDFC Salary,Swiggy,Lunch,650,,INR,Dining"
    ].join("\n"));
    await page.locator("#previewMapping").click();
    await waitForText("Import mapping preview");
  });

  await step("Save custom import mapping", async () => {
    await clickFormButton("#mappingForm", "Save mapping");
    await waitForText("Import mapping saved");
  });

  await step("Add a net worth item", async () => {
    await fillForm("#netWorthForm", {
      name: "Demo Brokerage",
      value: "95000",
      asOf: "2026-05-14"
    });
    await clickFormButton("#netWorthForm", "Save net worth");
    await waitForText("Net worth item saved");
  });

  await step("Reconcile account balance", async () => {
    await fillForm("#reconcileForm", {
      statementBalance: "500000",
      statementDate: "2026-05-14"
    });
    await clickFormButton("#reconcileForm", "Reconcile");
    await waitForText("Account reconciled");
  });

  await step("Run local ML categorizer", async () => {
    await fillForm("#mlForm", {
      merchant: "Zomato",
      description: "Dinner order"
    });
    await clickFormButton("#mlForm", "Predict category");
    await waitForText("ML categorizer");
  });

  await step("Ask a natural language finance question", async () => {
    await fillForm("#queryForm", {
      query: "what changed since last month"
    });
    await clickFormButton("#queryForm", "Ask");
    await waitForText("Answer generated");
  });

  await step("Run savings goal simulator", async () => {
    await fillForm("#simulatorForm", {
      diningReduction: "20",
      shoppingReduction: "15",
      monthlyContribution: "10000"
    });
    await clickFormButton("#simulatorForm", "Simulate goal");
    await waitForText("Simulation complete");
  });

  await step("Run scenario planner", async () => {
    await fillForm("#scenarioForm", {
      salaryDeltaPercent: "12",
      rentChange: "2000",
      cancelMerchants: "netflix",
      oneTimeExpense: "25000",
      investmentContribution: "12000"
    });
    await clickFormButton("#scenarioForm", "Plan scenario");
    await waitForText("Scenario planned");
  });

  await step("Create and open a saved view", async () => {
    await fillForm("#savedViewForm", {
      name: "Demo high value expenses",
      category: "",
      q: "",
      minAmount: "10000"
    });
    await clickFormButton("#savedViewForm", "Save view");
    await waitForText("Saved view created");
    await page.locator("#savedViews").scrollIntoViewIfNeeded();
    await page.locator("#savedViews .list-item", { hasText: "Demo high value expenses" }).locator("button[data-view]").click();
    await waitForText("Saved view: Demo high value expenses");
  });

  await step("Drill into a budget", async () => {
    await page.locator("#budgets").scrollIntoViewIfNeeded();
    await page.locator("#budgets button[data-budget]").first().click();
    await waitForText("transactions");
  });

  await step("Update a subscription decision", async () => {
    await page.locator("#recurring").scrollIntoViewIfNeeded();
    const row = page.locator("#recurring .list-item").first();
    await row.locator("select").selectOption("cancel");
    await row.locator("input").fill("Reviewed during demo");
    await row.locator("button[data-subscription]").click();
    await waitForText("Subscription status saved");
  });

  await step("Toggle privacy mode", async () => {
    await page.locator("#privacyMode").scrollIntoViewIfNeeded();
    await page.locator("#privacyMode").check();
  });

  await step("Generate a monthly report", async () => {
    await page.locator("#monthlyReport").scrollIntoViewIfNeeded();
    await page.locator("#monthlyReport").click();
    await waitForText("Monthly report generated");
  });

  await step("Export JSON snapshot", async () => {
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#exportJson").click();
    const download = await downloadPromise;
    await download.path();
    await waitForText("Export generated");
  });

  await step("Return to overview panels", async () => {
    await page.locator("#insights").scrollIntoViewIfNeeded();
  });
} finally {
  await context.close();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  server.financeStore.close();
}

const latest = await latestVideo(outputDir);
console.log(`Demo recording saved: ${latest || outputDir}`);

async function step(label, action) {
  console.log(`demo: ${label}`);
  await action();
  await pause();
}

async function waitForText(textOrRegex, timeout = 6000) {
  try {
    await page.getByText(textOrRegex).waitFor({ timeout });
  } catch {
    console.warn(`demo: continuing after toast/output wait timed out for ${String(textOrRegex)}`);
  }
}

async function fillForm(selector, values) {
  const form = page.locator(selector);
  await form.scrollIntoViewIfNeeded();
  for (const [name, value] of Object.entries(values)) {
    const field = form.locator(`[name="${name}"]`);
    if (await field.count()) {
      await field.fill(String(value));
    }
  }
}

async function clickFormButton(selector, name) {
  const form = page.locator(selector);
  await form.scrollIntoViewIfNeeded();
  await form.getByRole("button", { name }).click();
}

async function setCsv(text) {
  const textarea = page.locator('#csvForm textarea[name="csv"]');
  await textarea.scrollIntoViewIfNeeded();
  await textarea.fill(text);
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const fallback = path.resolve("../llm-evaluation-harness/node_modules/playwright/index.mjs");
    try {
      return await import(pathToFileURL(fallback));
    } catch {
      return null;
    }
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function pause(ms = 2000) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function latestVideo(dir) {
  const entries = await readdir(dir).catch(() => []);
  const files = [];
  for (const entry of entries) {
    if (!entry.endsWith(".webm")) continue;
    const filePath = path.join(dir, entry);
    const info = await stat(filePath);
    files.push({ filePath, mtimeMs: info.mtimeMs });
  }
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs)[0]?.filePath || "";
}
