import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { analyzeFinance, planScenario, simulateSavingsGoal } from "./analytics.mjs";
import { categorizeTransaction, defaultRules, normalizeCategory } from "./categorizer.mjs";
import { predictCategory as predictWithModel, trainCategoryClassifier } from "./classifier.mjs";
import { importPresets, parseMappedTransactionCsv, parseTransactionCsv } from "./csv.mjs";
import { canonicalizeMerchant, merchantKey } from "./merchant.mjs";
import { answerFinanceQuery } from "./query.mjs";
import { buildMonthlyReport } from "./reports.mjs";

export class FinanceStore {
  constructor({ dbPath }) {
    this.dbPath = dbPath;
    this.db = null;
  }

  async init() {
    await mkdir(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(SCHEMA);
    this.migrateSchema();
    this.ensureDefaultRules();
    return this;
  }

  close() {
    this.db?.close();
  }

  migrateSchema() {
    const columns = this.db.prepare("PRAGMA table_info(transactions)").all().map((row) => row.name);
    if (!columns.includes("canonical_merchant")) {
      this.db.exec("ALTER TABLE transactions ADD COLUMN canonical_merchant TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.includes("merchant_key")) {
      this.db.exec("ALTER TABLE transactions ADD COLUMN merchant_key TEXT NOT NULL DEFAULT ''");
    }

    const rows = this.db.prepare("SELECT id, merchant, canonical_merchant AS canonicalMerchant, merchant_key AS merchantKey FROM transactions").all();
    const update = this.db.prepare("UPDATE transactions SET canonical_merchant = ?, merchant_key = ? WHERE id = ?");
    for (const row of rows) {
      if (!row.canonicalMerchant || !row.merchantKey) {
        const canonicalMerchant = canonicalizeMerchant(row.merchant);
        update.run(canonicalMerchant, merchantKey(canonicalMerchant), row.id);
      }
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_merchant_key ON transactions(merchant_key)");
  }

  ensureDefaultRules() {
    const count = this.db.prepare("SELECT COUNT(*) AS count FROM category_rules").get().count;
    if (count > 0) return;
    const insert = this.db.prepare("INSERT INTO category_rules (id, pattern, category, priority, created_at) VALUES (?, ?, ?, ?, ?)");
    const now = new Date().toISOString();
    for (const [index, rule] of defaultRules().entries()) {
      insert.run(randomUUID(), rule.pattern, rule.category, index + 1, now);
    }
  }

  reset() {
    this.db.exec(`
      DELETE FROM transactions;
      DELETE FROM accounts;
      DELETE FROM budgets;
      DELETE FROM goals;
      DELETE FROM category_rules;
      DELETE FROM rule_versions;
      DELETE FROM recurring_preferences;
      DELETE FROM transaction_splits;
      DELETE FROM transaction_attachments;
      DELETE FROM import_staged_transactions;
      DELETE FROM import_batches;
      DELETE FROM custom_import_mappings;
      DELETE FROM saved_views;
      DELETE FROM net_worth_items;
      DELETE FROM net_worth_snapshots;
      DELETE FROM account_reconciliations;
      DELETE FROM audit_events;
    `);
    this.ensureDefaultRules();
  }

  seedDemo() {
    this.reset();
    const account = this.upsertAccount({ name: "HDFC Salary", type: "checking", currency: "INR" });
    this.upsertAccount({ name: "Emergency Fund", type: "savings", currency: "INR" });

    for (const budget of [
      ["Rent", 52000, 90],
      ["Groceries", 18000, 80],
      ["Dining", 9000, 75],
      ["Shopping", 25000, 80],
      ["Transport", 7000, 80],
      ["Subscriptions", 3000, 80],
      ["Utilities", 8000, 85],
      ["Travel", 18000, 80],
      ["Entertainment", 6000, 80]
    ]) {
      this.upsertBudget({ category: budget[0], monthlyLimit: budget[1], alertThreshold: budget[2] });
    }

    this.upsertGoal({
      name: "Emergency fund",
      targetAmount: 600000,
      currentAmount: 280000,
      dueDate: "2026-12-31"
    });

    for (const row of demoTransactions()) {
      this.addTransaction({ ...row, accountId: account.id });
    }

    const amazon = this.listTransactions({ q: "Amazon", limit: 10 }).find((item) => item.description.includes("Monitor"));
    if (amazon) {
      this.setTransactionSplits(amazon.id, [
        { category: "Shopping", amount: 26000 },
        { category: "Utilities", amount: 5800 }
      ]);
      this.addAttachment({
        transactionId: amazon.id,
        fileName: "amazon-monitor-receipt.txt",
        mimeType: "text/plain",
        content: "Demo receipt reference for split monitor purchase.",
        note: "Useful for later warranty or reimbursement review."
      });
    }

    this.upsertImportMapping({
      name: "Minimal statement",
      mapping: {
        date: "date",
        account: "account",
        merchant: "merchant",
        description: "description",
        amount: "amount",
        currency: "currency",
        category: "category"
      }
    });
    this.upsertSavedView({
      name: "Large discretionary spend",
      filters: { type: "expense", minAmount: 10000, q: "", viewKind: "transactions" }
    });
    this.upsertRule({ pattern: "cult fit", category: "Health", priority: 8 });

    this.upsertNetWorthItem({ name: "Emergency Fund", type: "asset", value: 280000, asOf: "2026-05-04" });
    this.upsertNetWorthItem({ name: "Index Funds", type: "asset", value: 420000, asOf: "2026-05-04" });
    this.upsertNetWorthItem({ name: "Credit Card", type: "liability", value: 32000, asOf: "2026-05-04" });
    for (const snapshot of [
      ["2026-01", 610000, 48000],
      ["2026-02", 640000, 42000],
      ["2026-03", 680000, 39000],
      ["2026-04", 702000, 45000],
      ["2026-05", 700000, 32000]
    ]) {
      this.upsertNetWorthSnapshot({ month: snapshot[0], assets: snapshot[1], liabilities: snapshot[2] });
    }

    return this.getState();
  }

  getState() {
    const accounts = this.listAccounts();
    const transactions = this.listTransactions({ limit: 5000 });
    const analysisTransactions = this.expandTransactionsForAnalysis(transactions);
    const budgets = this.listBudgets();
    const goals = this.listGoals();
    const rules = this.listRules();
    const subscriptionPreferences = this.listSubscriptionPreferences();
    const analysis = analyzeFinance({ transactions: analysisTransactions, budgets, goals, subscriptionPreferences });
    analysis.summary.transactionCount = transactions.length;
    return {
      generatedAt: new Date().toISOString(),
      accounts,
      transactions: transactions.slice(0, 250),
      budgets,
      goals,
      rules,
      ruleVersions: this.listRuleVersions({ limit: 8 }),
      importPresets,
      customImportMappings: this.listCustomImportMappings(),
      subscriptionPreferences,
      categoryConflicts: this.getCategoryConflicts(transactions),
      duplicateCandidates: this.findDuplicateCandidates(transactions),
      merchantSummary: this.getMerchantSummary(transactions),
      savedViews: this.listSavedViews(),
      dataQuality: this.getDataQuality(transactions),
      attachments: this.listAttachments({ limit: 12 }),
      netWorth: this.getNetWorthState(),
      reconciliations: this.listReconciliations(),
      auditEvents: this.listAuditEvents({ limit: 12 }),
      importBatches: this.listImportBatches({ limit: 8 }),
      classifier: this.getClassifierSummary(),
      ...analysis
    };
  }

  listAccounts() {
    return this.db.prepare(`
      SELECT id, name, type, currency, created_at AS createdAt
      FROM accounts
      ORDER BY name
    `).all();
  }

  upsertAccount({ name, type = "checking", currency = "INR" }) {
    const normalizedName = String(name || "Primary").trim();
    const existing = this.db.prepare("SELECT * FROM accounts WHERE lower(name) = lower(?)").get(normalizedName);
    if (existing) return mapAccount(existing);

    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO accounts (id, name, type, currency, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, normalizedName, type, currency, now);
    return { id, name: normalizedName, type, currency, createdAt: now };
  }

  listTransactions({ limit = 250, category = "", q = "" } = {}) {
    const clauses = [];
    const params = [];
    if (category) {
      clauses.push("t.category = ?");
      params.push(category);
    }
    if (q) {
      clauses.push("(lower(t.merchant) LIKE ? OR lower(t.canonical_merchant) LIKE ? OR lower(t.description) LIKE ?)");
      params.push(`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.prepare(`
      SELECT
        t.id,
        t.account_id AS accountId,
        a.name AS accountName,
        t.occurred_at AS occurredAt,
        t.merchant,
        t.canonical_merchant AS canonicalMerchant,
        t.merchant_key AS merchantKey,
        t.description,
        t.amount,
        t.currency,
        t.category,
        t.tags,
        t.source,
        t.fingerprint,
        t.created_at AS createdAt
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
      ${where}
      ORDER BY t.occurred_at DESC, t.created_at DESC
      LIMIT ?
    `).all(...params, Number(limit)).map(mapTransaction);
    return this.attachSplits(rows);
  }

  addTransaction(input) {
    const account = input.accountId
      ? this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(input.accountId)
      : this.upsertAccount({ name: input.accountName || "Primary", currency: input.currency || "INR" });
    if (!account) throw new ValidationError("Account not found");

    const occurredAt = normalizeDate(input.occurredAt || input.date);
    const amount = Number(input.amount);
    if (!occurredAt) throw new ValidationError("Transaction date is required");
    if (!Number.isFinite(amount) || amount === 0) throw new ValidationError("Transaction amount must be a non-zero number");

    const merchant = String(input.merchant || "Unknown").trim();
    const canonicalMerchant = canonicalizeMerchant(merchant);
    const key = merchantKey(canonicalMerchant);
    const rules = this.listRules();
    let category = input.category ? normalizeCategory(input.category) : normalizeCategory(categorizeTransaction({ ...input, merchant: canonicalMerchant }, rules));
    let mlPrediction = null;
    if (!input.category && category === "Uncategorized") {
      mlPrediction = this.predictCategory({ ...input, merchant: canonicalMerchant });
      if (mlPrediction.confidence >= 0.35 && mlPrediction.category !== "Uncategorized") {
        category = mlPrediction.category;
      }
    }
    const description = String(input.description || "").trim();
    const currency = String(input.currency || account.currency || "INR").trim().toUpperCase();
    const fingerprint = buildFingerprint({ accountId: account.id, occurredAt, merchant: canonicalMerchant, description, amount, currency });
    const existing = this.db.prepare("SELECT id FROM transactions WHERE fingerprint = ?").get(fingerprint);
    if (existing) {
      return { ...this.getTransaction(existing.id), duplicate: true };
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO transactions (
        id, account_id, occurred_at, merchant, canonical_merchant, merchant_key,
        description, amount, currency, category, tags, source, fingerprint, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      account.id,
      occurredAt,
      merchant,
      canonicalMerchant,
      key,
      description,
      amount,
      currency,
      category,
      JSON.stringify(normalizeTags(input.tags)),
      input.source || "manual",
      fingerprint,
      now
    );
    const created = this.getTransaction(id);
    this.recordAudit("transaction.created", "transaction", id, null, { ...created, mlPrediction });
    return created;
  }

  getTransaction(id) {
    const transaction = this.listTransactions({ limit: 10000 }).find((item) => item.id === id);
    if (!transaction) throw new ValidationError("Transaction not found");
    return transaction;
  }

  attachSplits(transactions) {
    if (transactions.length === 0) return transactions;
    const ids = transactions.map((item) => item.id);
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db.prepare(`
      SELECT id, transaction_id AS transactionId, category, amount, created_at AS createdAt
      FROM transaction_splits
      WHERE transaction_id IN (${placeholders})
      ORDER BY created_at ASC
    `).all(...ids).map((item) => ({ ...item, amount: Number(item.amount) }));
    const byTransaction = new Map();
    for (const row of rows) {
      if (!byTransaction.has(row.transactionId)) byTransaction.set(row.transactionId, []);
      byTransaction.get(row.transactionId).push(row);
    }
    return transactions.map((transaction) => ({
      ...transaction,
      splits: byTransaction.get(transaction.id) || []
    }));
  }

  expandTransactionsForAnalysis(transactions) {
    const expanded = [];
    for (const transaction of transactions) {
      if (transaction.amount < 0 && transaction.splits?.length) {
        const splitTotal = transaction.splits.reduce((sum, split) => sum + Math.abs(split.amount), 0);
        for (const split of transaction.splits) {
          expanded.push({
            ...transaction,
            id: `${transaction.id}:${split.id}`,
            amount: -Math.abs(split.amount),
            category: split.category,
            splitOf: transaction.id
          });
        }
        const remainder = Math.abs(transaction.amount) - splitTotal;
        if (remainder > 0.01) {
          expanded.push({
            ...transaction,
            id: `${transaction.id}:remainder`,
            amount: -remainder,
            splitOf: transaction.id
          });
        }
      } else {
        expanded.push(transaction);
      }
    }
    return expanded;
  }

  updateTransaction(id, input) {
    const current = this.getTransaction(id);
    const account = input.accountId
      ? this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(input.accountId)
      : this.upsertAccount({ name: input.accountName || current.accountName, currency: input.currency || current.currency });
    if (!account) throw new ValidationError("Account not found");

    const occurredAt = normalizeDate(input.occurredAt || current.occurredAt);
    const amount = Number(input.amount ?? current.amount);
    if (!occurredAt) throw new ValidationError("Transaction date is required");
    if (!Number.isFinite(amount) || amount === 0) throw new ValidationError("Transaction amount must be a non-zero number");

    const merchant = String(input.merchant ?? current.merchant).trim();
    const canonicalMerchant = canonicalizeMerchant(merchant);
    const key = merchantKey(canonicalMerchant);
    const description = String(input.description ?? current.description ?? "").trim();
    const currency = String(input.currency || current.currency || account.currency || "INR").trim().toUpperCase();
    const category = normalizeCategory(input.category || current.category);
    const fingerprint = buildFingerprint({ accountId: account.id, occurredAt, merchant: canonicalMerchant, description, amount, currency });
    const duplicate = this.db.prepare("SELECT id FROM transactions WHERE fingerprint = ? AND id != ?").get(fingerprint, id);
    if (duplicate) throw new ValidationError("Update would duplicate an existing transaction");

    this.db.prepare(`
      UPDATE transactions
      SET account_id = ?, occurred_at = ?, merchant = ?, canonical_merchant = ?, merchant_key = ?,
          description = ?, amount = ?, currency = ?, category = ?, tags = ?, source = ?, fingerprint = ?
      WHERE id = ?
    `).run(
      account.id,
      occurredAt,
      merchant,
      canonicalMerchant,
      key,
      description,
      amount,
      currency,
      category,
      JSON.stringify(normalizeTags(input.tags ?? current.tags)),
      input.source || current.source || "manual",
      fingerprint,
      id
    );

    const updated = this.getTransaction(id);
    const categoryChanged = input.category && normalizeCategory(input.category) !== current.category;
    this.recordAudit("transaction.updated", "transaction", id, current, updated);
    return {
      transaction: updated,
      suggestedRule: categoryChanged ? this.suggestRuleForTransaction(updated) : null
    };
  }

  deleteTransaction(id) {
    const transaction = this.getTransaction(id);
    this.db.prepare("DELETE FROM transactions WHERE id = ?").run(id);
    this.recordAudit("transaction.deleted", "transaction", id, transaction, null);
    return transaction;
  }

  setTransactionSplits(transactionId, splits = []) {
    const transaction = this.getTransaction(transactionId);
    const normalized = splits.map((split) => ({
      category: normalizeCategory(split.category),
      amount: Math.abs(Number(split.amount))
    })).filter((split) => split.category && Number.isFinite(split.amount) && split.amount > 0);
    const total = normalized.reduce((sum, split) => sum + split.amount, 0);
    if (total > Math.abs(transaction.amount) + 0.01) {
      throw new ValidationError("Split total cannot exceed transaction amount");
    }

    const before = transaction.splits;
    this.db.prepare("DELETE FROM transaction_splits WHERE transaction_id = ?").run(transactionId);
    const insert = this.db.prepare(`
      INSERT INTO transaction_splits (id, transaction_id, category, amount, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();
    for (const split of normalized) {
      insert.run(randomUUID(), transactionId, split.category, split.amount, now);
    }
    const updated = this.getTransaction(transactionId);
    this.recordAudit("transaction.splits.updated", "transaction", transactionId, before, updated.splits);
    return updated;
  }

  importCsv(text, { preset = "generic", mappingId = "" } = {}) {
    const { transactions: parsed, label } = this.parseImportRows(text, { preset, mappingId });
    const imported = [];
    const duplicates = [];
    for (const transaction of parsed) {
      const result = this.addTransaction(transaction);
      if (result.duplicate) duplicates.push(result);
      else imported.push(result);
    }
    return {
      imported,
      duplicates,
      count: imported.length,
      duplicateCount: duplicates.length,
      duplicateCandidates: this.findDuplicateCandidates(this.listTransactions({ limit: 5000 })),
      preset: label
    };
  }

  stageImportCsv(text, { preset = "generic", mappingId = "" } = {}) {
    const { transactions: parsed, label } = this.parseImportRows(text, { preset, mappingId });
    const batchId = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO import_batches (id, preset, status, raw_count, created_at, committed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(batchId, label, "staged", parsed.length, now, "");

    const insert = this.db.prepare(`
      INSERT INTO import_staged_transactions (
        id, batch_id, occurred_at, account_name, merchant, description, amount, currency, category, duplicate_status, selected, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of parsed) {
      const duplicateStatus = this.isLikelyDuplicate(row) ? "possible_duplicate" : "new";
      insert.run(
        randomUUID(),
        batchId,
        row.occurredAt,
        row.accountName || "Primary",
        row.merchant,
        row.description || "",
        row.amount,
        row.currency || "INR",
        row.category || "",
        duplicateStatus,
        duplicateStatus === "new" ? 1 : 0,
        now
      );
    }

    const batch = this.getImportBatch(batchId);
    this.recordAudit("import.staged", "import_batch", batchId, null, batch);
    return batch;
  }

  parseImportRows(text, { preset = "generic", mappingId = "" } = {}) {
    const customId = mappingId || (String(preset).startsWith("mapping:") ? String(preset).slice("mapping:".length) : "");
    if (customId) {
      const mapping = this.getCustomImportMapping(customId);
      return {
        transactions: parseMappedTransactionCsv(text, {
          mapping: mapping.mapping,
          source: `csv:mapping:${mapping.name}`
        }),
        label: `mapping:${mapping.name}`
      };
    }
    return {
      transactions: parseTransactionCsv(text, { preset }),
      label: preset
    };
  }

  listCustomImportMappings() {
    return this.db.prepare(`
      SELECT id, name, mapping_json AS mappingJson, created_at AS createdAt, updated_at AS updatedAt
      FROM custom_import_mappings
      ORDER BY name
    `).all().map((row) => ({
      ...row,
      mapping: safeJson(row.mappingJson, {})
    }));
  }

  getCustomImportMapping(idOrName) {
    const row = this.db.prepare(`
      SELECT id, name, mapping_json AS mappingJson, created_at AS createdAt, updated_at AS updatedAt
      FROM custom_import_mappings
      WHERE id = ? OR lower(name) = lower(?)
    `).get(idOrName, idOrName);
    if (!row) throw new ValidationError("Import mapping not found");
    return {
      ...row,
      mapping: safeJson(row.mappingJson, {})
    };
  }

  upsertImportMapping({ id = "", name, mapping = {} }) {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new ValidationError("Mapping name is required");
    const normalized = normalizeImportMapping(mapping);
    if (!normalized.date || !normalized.merchant) throw new ValidationError("Mapping must include date and merchant columns");
    if (!normalized.amount && !normalized.debit && !normalized.credit) {
      throw new ValidationError("Mapping must include amount or debit/credit columns");
    }

    const now = new Date().toISOString();
    const existing = id
      ? this.db.prepare("SELECT id FROM custom_import_mappings WHERE id = ?").get(id)
      : this.db.prepare("SELECT id FROM custom_import_mappings WHERE lower(name) = lower(?)").get(cleanName);
    if (existing) {
      this.db.prepare(`
        UPDATE custom_import_mappings
        SET name = ?, mapping_json = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanName, JSON.stringify(normalized), now, existing.id);
      const mappingRow = this.getCustomImportMapping(existing.id);
      this.recordAudit("import_mapping.updated", "import_mapping", existing.id, null, mappingRow);
      return mappingRow;
    }

    const mappingId = randomUUID();
    this.db.prepare(`
      INSERT INTO custom_import_mappings (id, name, mapping_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(mappingId, cleanName, JSON.stringify(normalized), now, now);
    const mappingRow = this.getCustomImportMapping(mappingId);
    this.recordAudit("import_mapping.created", "import_mapping", mappingId, null, mappingRow);
    return mappingRow;
  }

  previewImportMapping({ csv = "", mappingId = "", mapping = {} } = {}) {
    const mappingRow = mappingId ? this.getCustomImportMapping(mappingId) : { name: "unsaved", mapping: normalizeImportMapping(mapping) };
    const parsed = parseMappedTransactionCsv(csv, {
      mapping: mappingRow.mapping,
      source: `csv:mapping:${mappingRow.name}`
    });
    return {
      mapping: mappingRow,
      count: parsed.length,
      rows: parsed.slice(0, 8)
    };
  }

  isLikelyDuplicate(row) {
    const canonicalMerchant = canonicalizeMerchant(row.merchant);
    return this.listTransactions({ limit: 10000 }).some((transaction) => {
      const dayGap = Math.abs(daysBetween(row.occurredAt, transaction.occurredAt));
      const amountGap = Math.abs(Math.abs(Number(row.amount)) - Math.abs(transaction.amount));
      return dayGap <= 3
        && transaction.merchantKey === merchantKey(canonicalMerchant)
        && Math.sign(Number(row.amount)) === Math.sign(transaction.amount)
        && amountGap <= Math.max(50, Math.abs(Number(row.amount)) * 0.03);
    });
  }

  commitImportBatch(batchId, { includeDuplicates = false, selectedIds = [] } = {}) {
    const batch = this.getImportBatch(batchId);
    if (batch.status === "committed") throw new ValidationError("Import batch already committed");
    const selected = new Set(selectedIds);
    const imported = [];
    const duplicates = [];
    for (const row of batch.transactions) {
      const shouldImport = selected.size ? selected.has(row.id) : row.selected || includeDuplicates;
      if (!shouldImport) continue;
      if (row.duplicateStatus !== "new" && !includeDuplicates && !selected.has(row.id)) continue;
      const result = this.addTransaction({
        occurredAt: row.occurredAt,
        accountName: row.accountName,
        merchant: row.merchant,
        description: row.description,
        amount: row.amount,
        currency: row.currency,
        category: row.category,
        source: `staged:${batch.preset}`
      });
      if (result.duplicate) duplicates.push(result);
      else imported.push(result);
    }
    const now = new Date().toISOString();
    this.db.prepare("UPDATE import_batches SET status = ?, committed_at = ? WHERE id = ?").run("committed", now, batchId);
    const result = { batchId, imported, duplicates, count: imported.length, duplicateCount: duplicates.length };
    this.recordAudit("import.committed", "import_batch", batchId, batch, result);
    return result;
  }

  listBudgets() {
    return this.db.prepare(`
      SELECT id, category, monthly_limit AS monthlyLimit, alert_threshold AS alertThreshold, created_at AS createdAt
      FROM budgets
      ORDER BY category
    `).all().map((budget) => ({
      ...budget,
      monthlyLimit: Number(budget.monthlyLimit),
      alertThreshold: Number(budget.alertThreshold)
    }));
  }

  upsertBudget({ category, monthlyLimit, alertThreshold = 80 }) {
    const normalizedCategory = normalizeCategory(category);
    const limit = Number(monthlyLimit);
    if (!Number.isFinite(limit) || limit <= 0) throw new ValidationError("Budget limit must be a positive number");

    const existing = this.db.prepare("SELECT id FROM budgets WHERE category = ?").get(normalizedCategory);
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare(`
        UPDATE budgets
        SET monthly_limit = ?, alert_threshold = ?
        WHERE id = ?
      `).run(limit, Number(alertThreshold), existing.id);
      return this.listBudgets().find((budget) => budget.id === existing.id);
    }

    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO budgets (id, category, monthly_limit, alert_threshold, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, normalizedCategory, limit, Number(alertThreshold), now);
    const budget = this.listBudgets().find((item) => item.id === id);
    this.recordAudit("budget.created", "budget", id, null, budget);
    return budget;
  }

  getBudgetTransactions(category) {
    return this.listTransactions({ limit: 5000, category: normalizeCategory(category) });
  }

  listGoals() {
    return this.db.prepare(`
      SELECT id, name, target_amount AS targetAmount, current_amount AS currentAmount, due_date AS dueDate, created_at AS createdAt
      FROM goals
      ORDER BY due_date
    `).all().map((goal) => ({
      ...goal,
      targetAmount: Number(goal.targetAmount),
      currentAmount: Number(goal.currentAmount)
    }));
  }

  upsertGoal({ name, targetAmount, currentAmount = 0, dueDate = "" }) {
    const goalName = String(name || "").trim();
    if (!goalName) throw new ValidationError("Goal name is required");
    const target = Number(targetAmount);
    const current = Number(currentAmount);
    if (!Number.isFinite(target) || target <= 0) throw new ValidationError("Goal target must be a positive number");

    const existing = this.db.prepare("SELECT id FROM goals WHERE lower(name) = lower(?)").get(goalName);
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare(`
        UPDATE goals
        SET target_amount = ?, current_amount = ?, due_date = ?
        WHERE id = ?
      `).run(target, Number.isFinite(current) ? current : 0, dueDate, existing.id);
      return this.listGoals().find((goal) => goal.id === existing.id);
    }

    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO goals (id, name, target_amount, current_amount, due_date, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, goalName, target, Number.isFinite(current) ? current : 0, dueDate, now);
    return this.listGoals().find((goal) => goal.id === id);
  }

  listRules() {
    return this.db.prepare(`
      SELECT id, pattern, category, priority, created_at AS createdAt
      FROM category_rules
      ORDER BY priority ASC, created_at ASC
    `).all();
  }

  upsertRule({ pattern, category, priority = 100 }) {
    const cleanPattern = String(pattern || "").trim();
    if (!cleanPattern) throw new ValidationError("Rule pattern is required");
    const cleanCategory = normalizeCategory(category);
    const existing = this.db.prepare("SELECT id FROM category_rules WHERE lower(pattern) = lower(?)").get(cleanPattern);
    const now = new Date().toISOString();
    if (existing) {
      const before = this.listRules().find((item) => item.id === existing.id);
      const affected = this.previewRule({ pattern: cleanPattern, category: cleanCategory });
      this.db.prepare(`
        UPDATE category_rules
        SET category = ?, priority = ?
        WHERE id = ?
      `).run(cleanCategory, Number(priority), existing.id);
      const rule = this.listRules().find((item) => item.id === existing.id);
      this.recordRuleVersion(existing.id, before, rule, affected);
      this.recordAudit("rule.updated", "rule", existing.id, null, rule);
      return rule;
    }

    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO category_rules (id, pattern, category, priority, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, cleanPattern, cleanCategory, Number(priority), now);
    const rule = this.listRules().find((item) => item.id === id);
    this.recordRuleVersion(id, null, rule, this.previewRule({ pattern: cleanPattern, category: cleanCategory }));
    this.recordAudit("rule.created", "rule", id, null, rule);
    return rule;
  }

  recordRuleVersion(ruleId, before, after, affected) {
    const current = this.db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM rule_versions WHERE rule_id = ?").get(ruleId).version;
    this.db.prepare(`
      INSERT INTO rule_versions (id, rule_id, version, before_json, after_json, affected_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      ruleId,
      Number(current),
      JSON.stringify(before),
      JSON.stringify(after),
      JSON.stringify(affected),
      new Date().toISOString()
    );
  }

  listRuleVersions({ limit = 20, ruleId = "" } = {}) {
    const where = ruleId ? "WHERE rule_id = ?" : "";
    const params = ruleId ? [ruleId, Number(limit)] : [Number(limit)];
    return this.db.prepare(`
      SELECT id, rule_id AS ruleId, version, before_json AS beforeJson, after_json AS afterJson,
             affected_json AS affectedJson, created_at AS createdAt
      FROM rule_versions
      ${where}
      ORDER BY created_at DESC
      LIMIT ?
    `).all(...params).map((row) => ({
      ...row,
      version: Number(row.version),
      before: safeJson(row.beforeJson, null),
      after: safeJson(row.afterJson, null),
      affected: safeJson(row.affectedJson, {})
    }));
  }

  previewRule({ pattern, category }) {
    const cleanPattern = String(pattern || "").trim();
    if (!cleanPattern) throw new ValidationError("Rule pattern is required");
    const targetCategory = normalizeCategory(category);
    const regex = safeRegex(cleanPattern);
    const matches = this.listTransactions({ limit: 10000 }).filter((transaction) => {
      const text = `${transaction.merchant} ${transaction.canonicalMerchant} ${transaction.description}`;
      return regex ? regex.test(text) : text.toLowerCase().includes(cleanPattern.toLowerCase());
    });
    return {
      pattern: cleanPattern,
      category: targetCategory,
      count: matches.length,
      changedCount: matches.filter((item) => item.category !== targetCategory).length,
      matches: matches.slice(0, 30).map((item) => ({
        id: item.id,
        occurredAt: item.occurredAt,
        merchant: item.canonicalMerchant || item.merchant,
        currentCategory: item.category,
        newCategory: targetCategory,
        amount: item.amount
      }))
    };
  }

  suggestRuleForTransaction(transaction) {
    const merchant = transaction.canonicalMerchant || transaction.merchant;
    const existing = this.listRules().find((rule) => {
      try {
        return new RegExp(rule.pattern, "i").test(merchant);
      } catch {
        return merchant.toLowerCase().includes(rule.pattern.toLowerCase());
      }
    });
    if (existing?.category === transaction.category) return null;
    return {
      pattern: escapeRegex(merchant),
      category: transaction.category,
      priority: 10,
      reason: `Future ${merchant} transactions can auto-categorize as ${transaction.category}.`
    };
  }

  listSubscriptionPreferences() {
    return this.db.prepare(`
      SELECT merchant_key AS merchantKey, merchant, status, note, updated_at AS updatedAt
      FROM recurring_preferences
      ORDER BY merchant
    `).all();
  }

  updateSubscriptionPreference({ merchantKey: keyInput, merchant, status = "monitor", note = "" }) {
    const allowed = new Set(["monitor", "keep", "cancel"]);
    const cleanStatus = allowed.has(status) ? status : "monitor";
    const canonicalMerchant = canonicalizeMerchant(merchant || keyInput || "Unknown");
    const key = keyInput || merchantKey(canonicalMerchant);
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO recurring_preferences (merchant_key, merchant, status, note, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(merchant_key) DO UPDATE SET
        merchant = excluded.merchant,
        status = excluded.status,
        note = excluded.note,
        updated_at = excluded.updated_at
    `).run(key, canonicalMerchant, cleanStatus, note, now);
    return this.listSubscriptionPreferences().find((item) => item.merchantKey === key);
  }

  upsertNetWorthItem({ name, type, value, asOf = new Date().toISOString().slice(0, 10) }) {
    const cleanName = String(name || "").trim();
    const cleanType = String(type || "").toLowerCase();
    if (!cleanName) throw new ValidationError("Net worth item name is required");
    if (!["asset", "liability"].includes(cleanType)) throw new ValidationError("Net worth item type must be asset or liability");
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue) || numericValue < 0) throw new ValidationError("Net worth value must be non-negative");
    const existing = this.db.prepare("SELECT id FROM net_worth_items WHERE lower(name) = lower(?)").get(cleanName);
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare("UPDATE net_worth_items SET type = ?, value = ?, as_of = ?, updated_at = ? WHERE id = ?")
        .run(cleanType, numericValue, asOf, now, existing.id);
      const item = this.listNetWorthItems().find((row) => row.id === existing.id);
      this.recordAudit("net_worth.updated", "net_worth_item", existing.id, null, item);
      return item;
    }
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO net_worth_items (id, name, type, value, as_of, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, cleanName, cleanType, numericValue, asOf, now);
    const item = this.listNetWorthItems().find((row) => row.id === id);
    this.recordAudit("net_worth.created", "net_worth_item", id, null, item);
    return item;
  }

  upsertNetWorthSnapshot({ month, assets, liabilities }) {
    const cleanMonth = String(month || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(cleanMonth)) throw new ValidationError("Snapshot month must be YYYY-MM");
    const assetValue = Number(assets);
    const liabilityValue = Number(liabilities);
    if (!Number.isFinite(assetValue) || !Number.isFinite(liabilityValue)) throw new ValidationError("Snapshot values must be numbers");
    this.db.prepare(`
      INSERT INTO net_worth_snapshots (snapshot_month, assets, liabilities, net_worth)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(snapshot_month) DO UPDATE SET
        assets = excluded.assets,
        liabilities = excluded.liabilities,
        net_worth = excluded.net_worth
    `).run(cleanMonth, assetValue, liabilityValue, assetValue - liabilityValue);
    return this.listNetWorthSnapshots().find((item) => item.month === cleanMonth);
  }

  listNetWorthItems() {
    return this.db.prepare(`
      SELECT id, name, type, value, as_of AS asOf, updated_at AS updatedAt
      FROM net_worth_items
      ORDER BY type, name
    `).all().map((item) => ({ ...item, value: Number(item.value) }));
  }

  listNetWorthSnapshots() {
    return this.db.prepare(`
      SELECT snapshot_month AS month, assets, liabilities, net_worth AS netWorth
      FROM net_worth_snapshots
      ORDER BY snapshot_month
    `).all().map((item) => ({
      month: item.month,
      assets: Number(item.assets),
      liabilities: Number(item.liabilities),
      netWorth: Number(item.netWorth)
    }));
  }

  getNetWorthState() {
    const items = this.listNetWorthItems();
    const assets = items.filter((item) => item.type === "asset").reduce((sum, item) => sum + item.value, 0);
    const liabilities = items.filter((item) => item.type === "liability").reduce((sum, item) => sum + item.value, 0);
    return {
      assets: round(assets),
      liabilities: round(liabilities),
      netWorth: round(assets - liabilities),
      items,
      series: this.listNetWorthSnapshots()
    };
  }

  reconcileAccount({ accountId, accountName, statementBalance, statementDate }) {
    const account = accountId
      ? this.listAccounts().find((item) => item.id === accountId)
      : this.upsertAccount({ name: accountName || "Primary" });
    if (!account) throw new ValidationError("Account not found");
    const date = normalizeDate(statementDate || new Date().toISOString().slice(0, 10));
    const expected = this.listTransactions({ limit: 10000 })
      .filter((item) => item.accountId === account.id && item.occurredAt <= date)
      .reduce((sum, item) => sum + item.amount, 0);
    const actual = Number(statementBalance);
    if (!Number.isFinite(actual)) throw new ValidationError("Statement balance must be numeric");
    const variance = round(actual - expected);
    const id = randomUUID();
    const status = Math.abs(variance) <= 1 ? "matched" : Math.abs(variance) <= 1000 ? "minor_variance" : "needs_review";
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO account_reconciliations (id, account_id, statement_date, expected_balance, statement_balance, variance, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, account.id, date, round(expected), actual, variance, status, now);
    const reconciliation = this.listReconciliations().find((item) => item.id === id);
    this.recordAudit("account.reconciled", "reconciliation", id, null, reconciliation);
    return reconciliation;
  }

  listReconciliations() {
    return this.db.prepare(`
      SELECT r.id, r.account_id AS accountId, a.name AS accountName, r.statement_date AS statementDate,
             r.expected_balance AS expectedBalance, r.statement_balance AS statementBalance,
             r.variance, r.status, r.created_at AS createdAt
      FROM account_reconciliations r
      JOIN accounts a ON a.id = r.account_id
      ORDER BY r.created_at DESC
      LIMIT 10
    `).all().map((item) => ({
      ...item,
      expectedBalance: Number(item.expectedBalance),
      statementBalance: Number(item.statementBalance),
      variance: Number(item.variance)
    }));
  }

  predictCategory(input) {
    const model = trainCategoryClassifier(this.listTransactions({ limit: 10000 }));
    return predictWithModel(input, model);
  }

  getClassifierSummary() {
    const transactions = this.listTransactions({ limit: 10000 });
    const trainingRows = transactions.filter((item) => item.category && item.category !== "Uncategorized").length;
    const categories = [...new Set(transactions.map((item) => item.category).filter(Boolean))].sort();
    return { trainingRows, categories };
  }

  getCategoryConflicts(transactions = this.listTransactions({ limit: 5000 })) {
    const rules = this.listRules();
    const model = trainCategoryClassifier(transactions);
    return transactions.filter((transaction) => transaction.amount < 0).map((transaction) => {
      const ruleCategory = normalizeCategory(categorizeTransaction({
        ...transaction,
        merchant: transaction.canonicalMerchant || transaction.merchant
      }, rules));
      const mlPrediction = predictWithModel(transaction, model);
      const mlCategory = normalizeCategory(mlPrediction.category);
      const actualCategory = normalizeCategory(transaction.category);
      const disagreements = [];
      if (ruleCategory !== "Uncategorized" && mlCategory !== "Uncategorized" && mlPrediction.confidence >= 0.35 && ruleCategory !== mlCategory) {
        disagreements.push("rule_ml");
      }
      if (actualCategory !== "Uncategorized" && ruleCategory !== "Uncategorized" && actualCategory !== ruleCategory) {
        disagreements.push("actual_rule");
      }
      if (actualCategory !== "Uncategorized" && mlCategory !== "Uncategorized" && mlPrediction.confidence >= 0.45 && actualCategory !== mlCategory) {
        disagreements.push("actual_ml");
      }
      if (!disagreements.length) return null;
      return {
        transactionId: transaction.id,
        occurredAt: transaction.occurredAt,
        merchant: transaction.canonicalMerchant || transaction.merchant,
        amount: transaction.amount,
        actualCategory,
        ruleCategory,
        mlCategory,
        mlConfidence: round(mlPrediction.confidence),
        disagreements,
        recommendation: mlPrediction.confidence >= 0.65 ? mlCategory : ruleCategory
      };
    }).filter(Boolean).slice(0, 20);
  }

  resolveCategoryConflict(transactionId, { strategy = "recommended", category = "" } = {}) {
    const conflict = this.getCategoryConflicts().find((item) => item.transactionId === transactionId);
    if (!conflict) throw new ValidationError("Category conflict not found");
    const targetCategory = normalizeCategory(
      category
      || (strategy === "ml" ? conflict.mlCategory : "")
      || (strategy === "rule" ? conflict.ruleCategory : "")
      || conflict.recommendation
    );
    if (!targetCategory || targetCategory === "Uncategorized") throw new ValidationError("A concrete category is required");
    return this.updateTransaction(transactionId, {
      ...this.getTransaction(transactionId),
      category: targetCategory
    });
  }

  addAttachment({ transactionId, fileName, mimeType = "text/plain", content = "", note = "" }) {
    this.getTransaction(transactionId);
    const cleanFileName = String(fileName || "attachment.txt").trim();
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO transaction_attachments (id, transaction_id, file_name, mime_type, content, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, transactionId, cleanFileName, String(mimeType || "text/plain"), String(content || ""), String(note || ""), now);
    const attachment = this.listAttachments({ transactionId }).find((item) => item.id === id);
    this.recordAudit("attachment.created", "transaction_attachment", id, null, attachment);
    return attachment;
  }

  listAttachments({ transactionId = "", limit = 50 } = {}) {
    const where = transactionId ? "WHERE a.transaction_id = ?" : "";
    const params = transactionId ? [transactionId, Number(limit)] : [Number(limit)];
    return this.db.prepare(`
      SELECT a.id, a.transaction_id AS transactionId, t.occurred_at AS occurredAt,
             t.merchant, t.canonical_merchant AS canonicalMerchant, a.file_name AS fileName,
             a.mime_type AS mimeType, a.content, a.note, a.created_at AS createdAt
      FROM transaction_attachments a
      JOIN transactions t ON t.id = a.transaction_id
      ${where}
      ORDER BY a.created_at DESC
      LIMIT ?
    `).all(...params);
  }

  listSavedViews() {
    const custom = this.db.prepare(`
      SELECT id, name, filter_json AS filterJson, created_at AS createdAt, updated_at AS updatedAt
      FROM saved_views
      ORDER BY name
    `).all().map((row) => ({
      id: row.id,
      name: row.name,
      type: "custom",
      filters: safeJson(row.filterJson, {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    }));
    return [...builtinSavedViews(), ...custom];
  }

  upsertSavedView({ id = "", name, filters = {} }) {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new ValidationError("Saved view name is required");
    const normalized = normalizeSavedViewFilters(filters);
    const now = new Date().toISOString();
    const existing = id
      ? this.db.prepare("SELECT id FROM saved_views WHERE id = ?").get(id)
      : this.db.prepare("SELECT id FROM saved_views WHERE lower(name) = lower(?)").get(cleanName);
    if (existing) {
      this.db.prepare("UPDATE saved_views SET name = ?, filter_json = ?, updated_at = ? WHERE id = ?")
        .run(cleanName, JSON.stringify(normalized), now, existing.id);
      const view = this.listSavedViews().find((item) => item.id === existing.id);
      this.recordAudit("saved_view.updated", "saved_view", existing.id, null, view);
      return view;
    }
    const viewId = randomUUID();
    this.db.prepare(`
      INSERT INTO saved_views (id, name, filter_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(viewId, cleanName, JSON.stringify(normalized), now, now);
    const view = this.listSavedViews().find((item) => item.id === viewId);
    this.recordAudit("saved_view.created", "saved_view", viewId, null, view);
    return view;
  }

  getSavedViewResults(id) {
    const view = this.listSavedViews().find((item) => item.id === id);
    if (!view) throw new ValidationError("Saved view not found");
    const transactions = this.listTransactions({ limit: 10000 });
    const analysis = analyzeFinance({
      transactions: this.expandTransactionsForAnalysis(transactions),
      budgets: this.listBudgets(),
      goals: this.listGoals(),
      subscriptionPreferences: this.listSubscriptionPreferences()
    });
    const state = {
      transactions,
      budgetHealth: analysis.budgetHealth,
      recurring: analysis.recurring
    };
    const result = applySavedView(view, state);
    return { view, ...result };
  }

  getDataQuality(transactions = this.listTransactions({ limit: 5000 })) {
    const uncategorized = transactions.filter((item) => item.category === "Uncategorized");
    const rules = this.listRules();
    const staleRules = rules.filter((rule) => this.previewRule({ pattern: rule.pattern, category: rule.category }).count === 0);
    const openBatches = this.listImportBatches({ limit: 100 }).filter((batch) => batch.status === "staged");
    const reconciliations = this.listReconciliations();
    const reconciliationVariance = reconciliations.reduce((total, item) => total + Math.abs(item.variance), 0);
    const duplicateCandidates = this.findDuplicateCandidates(transactions);
    const score = Math.max(0, 100
      - uncategorized.length * 2
      - duplicateCandidates.length * 4
      - staleRules.length * 2
      - openBatches.length * 6
      - (reconciliationVariance > 1000 ? 10 : 0));
    return {
      score,
      missingCategoryCount: uncategorized.length,
      duplicateCandidateCount: duplicateCandidates.length,
      staleRuleCount: staleRules.length,
      stagedImportCount: openBatches.length,
      reconciliationVariance: round(reconciliationVariance),
      attachmentCount: this.listAttachments({ limit: 10000 }).length,
      uncategorizedMerchants: this.getMerchantSummary(uncategorized).slice(0, 6),
      staleRules: staleRules.slice(0, 6),
      openImportBatches: openBatches.slice(0, 5)
    };
  }

  findDuplicateCandidates(transactions = this.listTransactions({ limit: 5000 })) {
    const candidates = [];
    const sorted = [...transactions].sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const left = sorted[i];
        const right = sorted[j];
        const dayGap = Math.abs(daysBetween(left.occurredAt, right.occurredAt));
        if (dayGap > 3) break;
        const sameMerchant = left.merchantKey === right.merchantKey;
        const sameDirection = Math.sign(left.amount) === Math.sign(right.amount);
        const amountGap = Math.abs(Math.abs(left.amount) - Math.abs(right.amount));
        const amountClose = amountGap <= Math.max(50, Math.abs(left.amount) * 0.03);
        if (sameMerchant && sameDirection && amountClose) {
          candidates.push({
            ids: [left.id, right.id],
            merchant: left.canonicalMerchant || left.merchant,
            amount: Math.abs(left.amount),
            dates: [left.occurredAt, right.occurredAt],
            reason: `Same merchant, similar amount, ${dayGap} day${dayGap === 1 ? "" : "s"} apart.`
          });
        }
      }
    }
    return candidates.slice(0, 12);
  }

  getMerchantSummary(transactions = this.listTransactions({ limit: 5000 })) {
    const map = new Map();
    for (const transaction of transactions) {
      const key = transaction.merchantKey || merchantKey(transaction.canonicalMerchant || transaction.merchant);
      if (!map.has(key)) {
        map.set(key, {
          merchantKey: key,
          canonicalMerchant: transaction.canonicalMerchant || transaction.merchant,
          rawMerchants: new Set(),
          spend: 0,
          income: 0,
          count: 0
        });
      }
      const bucket = map.get(key);
      bucket.rawMerchants.add(transaction.merchant);
      bucket.count += 1;
      if (transaction.amount < 0) bucket.spend += Math.abs(transaction.amount);
      if (transaction.amount > 0) bucket.income += transaction.amount;
    }
    return [...map.values()].map((item) => ({
      ...item,
      rawMerchants: [...item.rawMerchants].slice(0, 5),
      spend: round(item.spend),
      income: round(item.income)
    })).sort((a, b) => b.spend - a.spend).slice(0, 12);
  }

  answerQuery(query) {
    const state = {
      ...this.getState(),
      transactionsForQuery: this.listTransactions({ limit: 10000 })
    };
    return answerFinanceQuery(query, state);
  }

  simulateGoal(input) {
    return {
      simulations: simulateSavingsGoal({
        transactions: this.listTransactions({ limit: 10000 }),
        goals: this.listGoals(),
        categoryReductions: input.categoryReductions || {},
        monthlyContribution: input.monthlyContribution || 0
      })
    };
  }

  planScenario(input) {
    const transactions = this.listTransactions({ limit: 10000 });
    const analysis = analyzeFinance({
      transactions: this.expandTransactionsForAnalysis(transactions),
      budgets: this.listBudgets(),
      goals: this.listGoals(),
      subscriptionPreferences: this.listSubscriptionPreferences()
    });
    return {
      scenario: planScenario({
        transactions,
        recurring: analysis.recurring,
        input
      })
    };
  }

  generateMonthlyReport({ month } = {}) {
    const reportMonth = month || new Date().toISOString().slice(0, 7);
    const state = {
      ...this.getState(),
      transactionsForQuery: this.listTransactions({ limit: 10000 })
    };
    return {
      month: reportMonth,
      markdown: buildMonthlyReport(state, { month: reportMonth })
    };
  }

  listImportBatches({ limit = 10 } = {}) {
    return this.db.prepare(`
      SELECT id, preset, status, raw_count AS rawCount, created_at AS createdAt, committed_at AS committedAt
      FROM import_batches
      ORDER BY created_at DESC
      LIMIT ?
    `).all(Number(limit)).map((batch) => ({
      ...batch,
      rawCount: Number(batch.rawCount),
      transactions: this.listStagedTransactions(batch.id)
    }));
  }

  getImportBatch(id) {
    const batch = this.db.prepare(`
      SELECT id, preset, status, raw_count AS rawCount, created_at AS createdAt, committed_at AS committedAt
      FROM import_batches
      WHERE id = ?
    `).get(id);
    if (!batch) throw new ValidationError("Import batch not found");
    return {
      ...batch,
      rawCount: Number(batch.rawCount),
      transactions: this.listStagedTransactions(id)
    };
  }

  listStagedTransactions(batchId) {
    return this.db.prepare(`
      SELECT id, batch_id AS batchId, occurred_at AS occurredAt, account_name AS accountName,
             merchant, description, amount, currency, category, duplicate_status AS duplicateStatus,
             selected, created_at AS createdAt
      FROM import_staged_transactions
      WHERE batch_id = ?
      ORDER BY occurred_at DESC, created_at DESC
    `).all(batchId).map((item) => ({
      ...item,
      amount: Number(item.amount),
      selected: Boolean(item.selected)
    }));
  }

  listAuditEvents({ limit = 25 } = {}) {
    return this.db.prepare(`
      SELECT id, action, entity_type AS entityType, entity_id AS entityId, before_json AS beforeJson,
             after_json AS afterJson, created_at AS createdAt
      FROM audit_events
      ORDER BY created_at DESC
      LIMIT ?
    `).all(Number(limit)).map((event) => ({
      ...event,
      before: safeJson(event.beforeJson, null),
      after: safeJson(event.afterJson, null)
    }));
  }

  recordAudit(action, entityType, entityId, before, after) {
    this.db.prepare(`
      INSERT INTO audit_events (id, action, entity_type, entity_id, before_json, after_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      action,
      entityType,
      entityId,
      JSON.stringify(before),
      JSON.stringify(after),
      new Date().toISOString()
    );
  }

  exportSnapshot() {
    return {
      exportedAt: new Date().toISOString(),
      accounts: this.listAccounts(),
      transactions: this.listTransactions({ limit: 10000 }),
      budgets: this.listBudgets(),
      goals: this.listGoals(),
      rules: this.listRules(),
      ruleVersions: this.listRuleVersions({ limit: 100 }),
      customImportMappings: this.listCustomImportMappings(),
      subscriptionPreferences: this.listSubscriptionPreferences(),
      savedViews: this.listSavedViews(),
      attachments: this.listAttachments({ limit: 10000 }),
      netWorth: this.getNetWorthState(),
      reconciliations: this.listReconciliations(),
      auditEvents: this.listAuditEvents({ limit: 100 }),
      importBatches: this.listImportBatches({ limit: 100 })
    };
  }

  getPrometheusMetrics() {
    const state = this.getState();
    const lines = [
      "# HELP finance_transactions_total Total stored transactions.",
      "# TYPE finance_transactions_total gauge",
      `finance_transactions_total ${state.summary.transactionCount}`,
      "# HELP finance_month_expense Current month expense.",
      "# TYPE finance_month_expense gauge",
      `finance_month_expense ${state.summary.monthExpense}`,
      "# HELP finance_anomalies_total Detected unusual transactions.",
      "# TYPE finance_anomalies_total gauge",
      `finance_anomalies_total ${state.summary.anomalyCount}`,
      "# HELP finance_savings_rate_percent Current month savings rate.",
      "# TYPE finance_savings_rate_percent gauge",
      `finance_savings_rate_percent ${state.summary.savingsRate}`
    ];
    return `${lines.join("\n")}\n`;
  }
}

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = 400;
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    currency TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    occurred_at TEXT NOT NULL,
    merchant TEXT NOT NULL,
    canonical_merchant TEXT NOT NULL DEFAULT '',
    merchant_key TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    category TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category);
  CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant);
  CREATE TABLE IF NOT EXISTS budgets (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL UNIQUE,
    monthly_limit REAL NOT NULL,
    alert_threshold REAL NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    target_amount REAL NOT NULL,
    current_amount REAL NOT NULL,
    due_date TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS category_rules (
    id TEXT PRIMARY KEY,
    pattern TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    priority INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rule_versions (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    affected_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_rule_versions_rule ON rule_versions(rule_id, version DESC);

  CREATE TABLE IF NOT EXISTS recurring_preferences (
    merchant_key TEXT PRIMARY KEY,
    merchant TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transaction_splits (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transaction_splits_transaction ON transaction_splits(transaction_id);
  CREATE INDEX IF NOT EXISTS idx_transaction_splits_category ON transaction_splits(category);

  CREATE TABLE IF NOT EXISTS import_batches (
    id TEXT PRIMARY KEY,
    preset TEXT NOT NULL,
    status TEXT NOT NULL,
    raw_count INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    committed_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS import_staged_transactions (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    occurred_at TEXT NOT NULL,
    account_name TEXT NOT NULL,
    merchant TEXT NOT NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    category TEXT NOT NULL,
    duplicate_status TEXT NOT NULL,
    selected INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_import_mappings (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    mapping_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transaction_attachments (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    content TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transaction_attachments_transaction ON transaction_attachments(transaction_id);

  CREATE TABLE IF NOT EXISTS saved_views (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    filter_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS net_worth_items (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    value REAL NOT NULL,
    as_of TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS net_worth_snapshots (
    snapshot_month TEXT PRIMARY KEY,
    assets REAL NOT NULL,
    liabilities REAL NOT NULL,
    net_worth REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_reconciliations (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    statement_date TEXT NOT NULL,
    expected_balance REAL NOT NULL,
    statement_balance REAL NOT NULL,
    variance REAL NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`;

function buildFingerprint(input) {
  return createHash("sha256")
    .update([
      input.accountId,
      input.occurredAt,
      input.merchant.toLowerCase(),
      input.description.toLowerCase(),
      Number(input.amount).toFixed(2),
      input.currency
    ].join("|"))
    .digest("hex");
}

function normalizeDate(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) return tags;
  if (typeof tags === "string" && tags.trim()) return tags.split(",").map((tag) => tag.trim()).filter(Boolean);
  return [];
}

function mapAccount(row) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    createdAt: row.created_at
  };
}

function mapTransaction(row) {
  return {
    ...row,
    amount: Number(row.amount),
    tags: safeJson(row.tags, [])
  };
}

function safeJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeRegex(value) {
  try {
    return new RegExp(value, "i");
  } catch {
    return null;
  }
}

function daysBetween(left, right) {
  return (new Date(`${right}T00:00:00Z`) - new Date(`${left}T00:00:00Z`)) / 86400000;
}

function round(value) {
  return Math.round(Number(value) * 100) / 100;
}

function normalizeImportMapping(mapping) {
  const keys = ["date", "account", "merchant", "description", "amount", "debit", "credit", "currency", "category"];
  return Object.fromEntries(keys.map((key) => [key, String(mapping?.[key] || "").trim().toLowerCase()]));
}

function normalizeSavedViewFilters(filters) {
  return {
    q: String(filters.q || "").trim(),
    category: String(filters.category || "").trim(),
    type: ["income", "expense", "all"].includes(filters.type) ? filters.type : "all",
    minAmount: Number(filters.minAmount || 0),
    needsReview: Boolean(filters.needsReview),
    highValue: Boolean(filters.highValue),
    uncategorized: Boolean(filters.uncategorized),
    viewKind: String(filters.viewKind || "transactions")
  };
}

function builtinSavedViews() {
  return [
    { id: "builtin:high-value", name: "High-value transactions", type: "builtin", filters: { highValue: true, minAmount: 10000, viewKind: "transactions" } },
    { id: "builtin:uncategorized", name: "Uncategorized transactions", type: "builtin", filters: { uncategorized: true, viewKind: "transactions" } },
    { id: "builtin:needs-review", name: "Needs review", type: "builtin", filters: { needsReview: true, viewKind: "transactions" } },
    { id: "builtin:subscriptions", name: "Subscriptions", type: "builtin", filters: { viewKind: "recurring" } },
    { id: "builtin:budget-offenders", name: "Budget offenders", type: "builtin", filters: { viewKind: "budgets" } }
  ];
}

function applySavedView(view, state) {
  const filters = view.filters || {};
  if (filters.viewKind === "recurring") {
    return { kind: "recurring", rows: state.recurring || [] };
  }
  if (filters.viewKind === "budgets") {
    return { kind: "budgets", rows: (state.budgetHealth || []).filter((item) => item.status !== "ok") };
  }

  const rows = (state.transactions || []).filter((item) => {
    const text = `${item.merchant} ${item.canonicalMerchant} ${item.description} ${item.category}`.toLowerCase();
    const queryMatch = !filters.q || text.includes(String(filters.q).toLowerCase());
    const categoryMatch = !filters.category || item.category.toLowerCase() === String(filters.category).toLowerCase();
    const typeMatch = !filters.type || filters.type === "all"
      || (filters.type === "income" && item.amount > 0)
      || (filters.type === "expense" && item.amount < 0);
    const minMatch = !filters.minAmount || Math.abs(item.amount) >= Number(filters.minAmount);
    const uncategorizedMatch = !filters.uncategorized || item.category === "Uncategorized";
    const highValueMatch = !filters.highValue || Math.abs(item.amount) >= Number(filters.minAmount || 10000);
    const needsReviewMatch = !filters.needsReview || item.category === "Uncategorized" || item.splits?.length === 0 && Math.abs(item.amount) >= 25000;
    return queryMatch && categoryMatch && typeMatch && minMatch && uncategorizedMatch && highValueMatch && needsReviewMatch;
  });
  return { kind: "transactions", rows: rows.slice(0, 100) };
}

function demoTransactions() {
  return [
    ["2026-01-01", "Oracle", "Monthly salary", 185000],
    ["2026-01-02", "Rent AutoPay", "Apartment rent", -52000],
    ["2026-01-03", "BigBasket", "Groceries weekly order", -4100],
    ["2026-01-05", "Uber", "Airport ride", -1450],
    ["2026-01-06", "Netflix", "Streaming subscription", -649],
    ["2026-01-08", "Amazon", "Keyboard and desk accessories", -5900],
    ["2026-01-09", "AMZN MKTP", "Desk accessory duplicate candidate", -6000],
    ["2026-01-10", "Zomato", "Dinner order", -1280],
    ["2026-01-15", "Electricity Board", "Power bill", -3900],
    ["2026-02-01", "Oracle", "Monthly salary", 185000],
    ["2026-02-02", "Rent AutoPay", "Apartment rent", -52000],
    ["2026-02-03", "BigBasket", "Groceries weekly order", -4400],
    ["2026-02-05", "Uber", "Office commute", -920],
    ["2026-02-06", "Netflix", "Streaming subscription", -649],
    ["2026-02-10", "Zomato", "Dinner order", -1590],
    ["2026-02-12", "Indigo", "Weekend travel booking", -11200],
    ["2026-03-01", "Oracle", "Monthly salary", 185000],
    ["2026-03-02", "Rent AutoPay", "Apartment rent", -52000],
    ["2026-03-03", "BigBasket", "Groceries weekly order", -4250],
    ["2026-03-06", "Netflix", "Streaming subscription", -649],
    ["2026-03-08", "Apollo Pharmacy", "Medicines", -2400],
    ["2026-03-10", "Zomato", "Dinner order", -1210],
    ["2026-03-18", "Amazon Pay", "Monitor purchase", -31800],
    ["2026-04-01", "Oracle", "Monthly salary", 185000],
    ["2026-04-02", "Rent AutoPay", "Apartment rent", -52000],
    ["2026-04-03", "BigBasket", "Groceries weekly order", -4610],
    ["2026-04-06", "Netflix", "Streaming subscription", -649],
    ["2026-04-09", "UPI-SWIGGY-882922", "Dinner order", -1390],
    ["2026-04-15", "Electricity Board", "Power bill", -4200],
    ["2026-04-22", "Apple Store", "New phone purchase", -86000],
    ["2026-05-01", "Oracle", "Monthly salary", 185000],
    ["2026-05-02", "Rent AutoPay", "Apartment rent", -52000],
    ["2026-05-03", "BigBasket", "Groceries weekly order", -4380],
    ["2026-05-04", "Netflix", "Streaming subscription", -649]
  ].map(([occurredAt, merchant, description, amount]) => ({
    occurredAt,
    merchant,
    description,
    amount,
    currency: "INR",
    source: "demo"
  }));
}
