export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (char === '"' && quoted && next === '"') {
      cell += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  row.push(cell);
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  if (rows.length === 0) return [];

  const headers = rows.shift().map((header) => header.trim().toLowerCase());
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index]?.trim() ?? ""])));
}

export function parseTransactionCsv(text, { preset = "generic" } = {}) {
  const rows = parseCsv(text);
  const parser = PRESETS[preset] || PRESETS.generic;
  return rows.map((row) => parser(row)).filter((transaction) => transaction.occurredAt && Number.isFinite(transaction.amount));
}

export function parseMappedTransactionCsv(text, { mapping = {}, source = "csv:mapping" } = {}) {
  const rows = parseCsv(text);
  return rows.map((row) => normalize({
    occurredAt: mapped(row, mapping.date),
    accountName: mapped(row, mapping.account) || "Primary",
    merchant: mapped(row, mapping.merchant) || mapped(row, mapping.description) || "Unknown",
    description: mapped(row, mapping.description) || "",
    amount: signedAmount({
      amount: mapped(row, mapping.amount),
      debit: mapped(row, mapping.debit),
      credit: mapped(row, mapping.credit)
    }),
    currency: mapped(row, mapping.currency) || "INR",
    category: mapped(row, mapping.category) || "",
    source
  })).filter((transaction) => transaction.occurredAt && Number.isFinite(transaction.amount));
}

export const importPresets = [
  { id: "generic", label: "Generic CSV" },
  { id: "hdfc", label: "HDFC statement" },
  { id: "icici", label: "ICICI statement" },
  { id: "sbi", label: "SBI statement" },
  { id: "amex", label: "Amex card" },
  { id: "upi", label: "Generic UPI export" }
];

const PRESETS = {
  generic(row) {
    return normalize({
      occurredAt: pick(row, ["date", "occurred_at", "occurredat", "transaction date"]),
      accountName: pick(row, ["account", "account_name", "account name"]) || "Primary",
      merchant: pick(row, ["merchant", "payee", "vendor", "narration"]) || "Unknown",
      description: pick(row, ["description", "memo", "narration", "remarks"]) || "",
      amount: pick(row, ["amount"]),
      currency: pick(row, ["currency"]) || "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:generic"
    });
  },

  hdfc(row) {
    const description = pick(row, ["narration", "description", "particulars"]);
    return normalize({
      occurredAt: pick(row, ["date", "transaction date", "value date"]),
      accountName: pick(row, ["account", "account no", "account number"]) || "HDFC",
      merchant: inferMerchant(description),
      description,
      amount: signedAmount({
        amount: pick(row, ["amount"]),
        debit: pick(row, ["withdrawal amt.", "withdrawal amount", "debit"]),
        credit: pick(row, ["deposit amt.", "deposit amount", "credit"])
      }),
      currency: "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:hdfc"
    });
  },

  icici(row) {
    const description = pick(row, ["transaction remarks", "remarks", "description", "narration"]);
    return normalize({
      occurredAt: pick(row, ["transaction date", "date", "value date"]),
      accountName: pick(row, ["account", "account number"]) || "ICICI",
      merchant: inferMerchant(description),
      description,
      amount: signedAmount({
        amount: pick(row, ["amount"]),
        debit: pick(row, ["withdrawal amount", "debit"]),
        credit: pick(row, ["deposit amount", "credit"])
      }),
      currency: "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:icici"
    });
  },

  sbi(row) {
    const description = pick(row, ["description", "narration", "details"]);
    return normalize({
      occurredAt: pick(row, ["txn date", "transaction date", "date", "value date"]),
      accountName: pick(row, ["account", "account no"]) || "SBI",
      merchant: inferMerchant(description),
      description,
      amount: signedAmount({
        amount: pick(row, ["amount"]),
        debit: pick(row, ["debit"]),
        credit: pick(row, ["credit"])
      }),
      currency: "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:sbi"
    });
  },

  amex(row) {
    const merchant = pick(row, ["description", "merchant", "name"]);
    const amount = Number(toNumber(pick(row, ["amount", "charge amount"])));
    return normalize({
      occurredAt: pick(row, ["date", "transaction date"]),
      accountName: pick(row, ["account", "card"]) || "Amex",
      merchant,
      description: merchant,
      amount: amount > 0 ? -amount : amount,
      currency: pick(row, ["currency"]) || "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:amex"
    });
  },

  upi(row) {
    const description = pick(row, ["description", "narration", "remarks", "payee"]);
    return normalize({
      occurredAt: pick(row, ["date", "transaction date", "txn date"]),
      accountName: pick(row, ["account", "bank"]) || "UPI",
      merchant: inferMerchant(description || pick(row, ["payee", "merchant"])),
      description,
      amount: signedAmount({
        amount: pick(row, ["amount"]),
        debit: pick(row, ["paid", "debit", "withdrawal"]),
        credit: pick(row, ["received", "credit", "deposit"])
      }),
      currency: "INR",
      category: pick(row, ["category"]) || "",
      source: "csv:upi"
    });
  }
};

function normalize(input) {
  return {
    occurredAt: input.occurredAt,
    accountName: input.accountName,
    merchant: input.merchant || "Unknown",
    description: input.description || "",
    amount: Number(input.amount),
    currency: input.currency || "INR",
    category: input.category || "",
    source: input.source || "csv"
  };
}

function pick(row, keys) {
  for (const key of keys) {
    const value = row[key] ?? row[key.toLowerCase()];
    if (String(value ?? "").trim()) return String(value).trim();
  }
  return "";
}

function mapped(row, key) {
  const cleanKey = String(key || "").trim().toLowerCase();
  if (!cleanKey) return "";
  return String(row[cleanKey] ?? "").trim();
}

function signedAmount({ amount, debit, credit }) {
  if (String(debit ?? "").trim()) return -Math.abs(toNumber(debit));
  if (String(credit ?? "").trim()) return Math.abs(toNumber(credit));
  return toNumber(amount);
}

function toNumber(value) {
  const text = String(value ?? "").replace(/[₹,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  return Number(text);
}

function inferMerchant(description) {
  const text = String(description ?? "").trim();
  if (!text) return "Unknown";
  const parts = text.split(/[/-]/).map((part) => part.trim()).filter(Boolean);
  const useful = parts.find((part) => !/^(upi|imps|neft|rtgs|pos|card|to|from|payment|txn|ref|\d+)$/i.test(part));
  return useful || text;
}
