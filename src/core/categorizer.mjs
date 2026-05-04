const DEFAULT_RULES = [
  ["salary|payroll|oracle|stipend|interest", "Income"],
  ["rent|autopay|apartment|landlord", "Rent"],
  ["bigbasket|grocery|groceries|dmart|blinkit|zepto", "Groceries"],
  ["zomato|swiggy|restaurant|cafe|coffee|dinner|lunch", "Dining"],
  ["uber|ola|metro|fuel|parking|commute|airport ride", "Transport"],
  ["electricity|water|gas|broadband|internet|mobile|utility", "Utilities"],
  ["netflix|spotify|prime|subscription|icloud|youtube", "Subscriptions"],
  ["amazon|flipkart|store|shopping|accessories|phone|monitor|keyboard", "Shopping"],
  ["apollo|pharmacy|doctor|clinic|medicine|health", "Health"],
  ["indigo|airbnb|hotel|travel|flight|booking", "Travel"],
  ["sip|mutual fund|stocks|zerodha|investment", "Investments"],
  ["transfer|upi|atm|withdrawal", "Transfer"]
];

export function defaultRules() {
  return DEFAULT_RULES.map(([pattern, category]) => ({ pattern, category }));
}

export function categorizeTransaction(input, rules = defaultRules()) {
  const text = `${input.merchant ?? ""} ${input.description ?? ""}`.toLowerCase();
  const amount = Number(input.amount ?? 0);

  if (amount > 0) {
    const incomeRule = rules.find((rule) => rule.category === "Income" && matches(rule.pattern, text));
    return incomeRule?.category ?? "Income";
  }

  for (const rule of rules) {
    if (rule.category === "Income") continue;
    if (matches(rule.pattern, text)) return rule.category;
  }

  return amount < 0 ? "Uncategorized" : "Income";
}

function matches(pattern, text) {
  try {
    return new RegExp(pattern, "i").test(text);
  } catch {
    return text.includes(String(pattern).toLowerCase());
  }
}

export function normalizeCategory(category) {
  const value = String(category ?? "").trim();
  if (!value) return "Uncategorized";
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}
