import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createApp } from "../src/server/server.mjs";

test("browser dashboard flow", async (t) => {
  const playwright = await loadPlaywright();
  if (!playwright) {
    t.skip("Playwright is not installed; run `yarn add -D playwright` to enable browser e2e locally.");
    return;
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), "finance-browser-"));
  const server = await createApp({ dbPath: path.join(dir, "browser.sqlite") });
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
  const browser = await playwright.chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });

  try {
    await page.goto(baseUrl);
    await page.getByText("Expense Intelligence").waitFor();
    await page.getByRole("button", { name: "Seed demo" }).click();
    await page.getByText("Merchant intelligence").waitFor();

    const transactionForm = page.locator("#transactionForm");
    await transactionForm.locator('input[name="merchant"]').fill("Amazon Pay");
    await transactionForm.locator('input[name="amount"]').fill("-2500");
    await transactionForm.locator('input[name="occurredAt"]').fill("2026-05-08");
    await transactionForm.locator('input[name="description"]').fill("USB hub");
    await page.getByRole("button", { name: "Create transaction" }).click();
    await page.getByText("Transaction created").waitFor();

    await page.locator('input[placeholder="How much did I spend on food in April?"]').fill("show unusual shopping expenses");
    await page.getByRole("button", { name: "Ask" }).click();
    await page.getByText("supporting item").waitFor();

    await page.getByRole("button", { name: "Monthly report" }).click();
    await expectTextareaValue(page, "#monthlyReportOutput", "Finance Report");

    const text = await page.locator("body").innerText();
    assert.match(text, /Duplicate review/);
    assert.match(text, /Subscription manager/);
    assert.match(text, /Goal simulation/);
    assert.match(text, /Conflict resolver/);
    assert.match(text, /Data quality/);
    assert.match(text, /Forecast backtest/);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    server.financeStore.close();
  }
});

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const localFallback = path.resolve("../llm-evaluation-harness/node_modules/playwright/index.mjs");
    try {
      return await import(pathToFileURL(localFallback));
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

async function expectTextareaValue(page, selector, expected) {
  await page.waitForFunction(
    ({ selector, expected }) => document.querySelector(selector)?.value.includes(expected),
    { selector, expected },
    { timeout: 5000 }
  );
}
