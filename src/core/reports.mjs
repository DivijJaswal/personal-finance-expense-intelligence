export function buildMonthlyReport(state, { month = currentMonth() } = {}) {
  const monthTransactions = (state.transactionsForQuery || state.transactions || []).filter((item) => item.occurredAt?.startsWith(month));
  const income = monthTransactions.filter((item) => item.amount > 0).reduce((total, item) => total + item.amount, 0);
  const expense = monthTransactions.filter((item) => item.amount < 0).reduce((total, item) => total + Math.abs(item.amount), 0);
  const net = income - expense;
  const categories = groupByCategory(monthTransactions.filter((item) => item.amount < 0));
  const anomalies = state.anomalies.filter((item) => item.occurredAt?.startsWith(month));
  const budgetAlerts = state.budgetHealth.filter((item) => item.status !== "ok");

  const lines = [
    `# Finance Report - ${month}`,
    "",
    "## Summary",
    "",
    `- Income: ${formatMoney(income)}`,
    `- Expenses: ${formatMoney(expense)}`,
    `- Net cash flow: ${formatMoney(net)}`,
    `- Savings rate: ${income > 0 ? `${(((income - expense) / income) * 100).toFixed(1)}%` : "0.0%"}`,
    "",
    "## Category Spend",
    "",
    ...categories.map((item) => `- ${item.category}: ${formatMoney(item.amount)}`),
    "",
    "## Budget Alerts",
    "",
    ...(budgetAlerts.length ? budgetAlerts.map((item) => `- ${item.category}: ${formatMoney(item.spent)} of ${formatMoney(item.monthlyLimit)} (${item.usage}%, ${item.status})`) : ["- No budget alerts."]),
    "",
    "## Anomalies",
    "",
    ...(anomalies.length ? anomalies.map((item) => `- ${item.merchant}: ${formatMoney(item.amount)}. ${item.reason}`) : ["- No anomalies detected for this month."]),
    "",
    "## Recurring Expenses",
    "",
    ...(state.recurring.length ? state.recurring.map((item) => `- ${item.canonicalMerchant || item.merchant}: ${formatMoney(item.averageAmount)} every ${item.cadenceDays} days, status ${item.status}.`) : ["- No recurring expenses detected."]),
    "",
    "## Recommendations",
    "",
    ...state.insights.map((item) => `- ${item.title}: ${item.body}`)
  ];

  return lines.join("\n");
}

function groupByCategory(transactions) {
  const map = new Map();
  for (const item of transactions) {
    map.set(item.category, (map.get(item.category) || 0) + Math.abs(item.amount));
  }
  return [...map.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function formatMoney(value) {
  return `INR ${Math.round(Number(value || 0)).toLocaleString("en-IN")}`;
}
