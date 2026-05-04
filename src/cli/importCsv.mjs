#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceStore } from "../core/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const dbPath = process.env.FINANCE_DB || path.join(repoRoot, "data", "finance.sqlite");
const csvPath = process.argv[2];

if (!csvPath) {
  console.error("Usage: yarn import:csv <path-to-csv>");
  process.exit(1);
}

const store = await new FinanceStore({ dbPath }).init();
const csv = await readFile(path.resolve(csvPath), "utf8");
const result = store.importCsv(csv);
store.close();

console.log(`Imported ${result.count} transactions. Skipped ${result.duplicateCount} duplicates.`);
