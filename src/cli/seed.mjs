#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceStore } from "../core/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const dbPath = process.env.FINANCE_DB || path.join(repoRoot, "data", "finance.sqlite");

const store = await new FinanceStore({ dbPath }).init();
const state = store.seedDemo();
store.close();

console.log(`Seeded ${state.summary.transactionCount} transactions, ${state.summary.activeBudgetCount} budgets, and ${state.summary.recurringCount} recurring patterns.`);
