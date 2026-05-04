export function answerFinanceQuery(query, state) {
  const text = String(query || "").trim().toLowerCase();
  if (!text) return { answer: "Ask a finance question to query your local transaction history.", matches: [] };

  const month = inferMonth(text) || currentMonth();
  const category = inferCategory(text, state.categorySpend.map((item) => item.category));
  const transactions = state.transactionsForQuery || state.transactions || [];

  if (/compare|versus| vs /.test(text)) {
    const months = inferMonths(text);
    const compareCategory = category || inferCategory(text, state.categorySpend.map((item) => item.category));
    if (months.length >= 2) {
      const rows = months.slice(0, 2).map((item) => {
        const spent = spendFor(transactions, { month: item, category: compareCategory });
        return { month: item, category: compareCategory || "All", amount: spent };
      });
      const delta = rows[1].amount - rows[0].amount;
      return {
        answer: `${compareCategory || "Total"} spend changed by ${formatMoney(delta)} from ${rows[0].month} to ${rows[1].month}.`,
        matches: rows
      };
    }
  }

  if (/top\s+\d+|top merchants|merchant/.test(text) && /quarter|q[1-4]|top/.test(text)) {
    const limit = Number(text.match(/top\s+(\d+)/)?.[1] || 5);
    const period = inferQuarter(text) || inferMonth(text) || "";
    const filtered = transactions.filter((item) => item.amount < 0 && (!period || item.occurredAt?.startsWith(period) || quarterFor(item.occurredAt) === period));
    const merchants = aggregate(filtered, (item) => item.canonicalMerchant || item.merchant).slice(0, limit);
    return {
      answer: `Top ${limit} merchants${period ? ` for ${period}` : ""}: ${merchants.map((item) => `${item.key} ${formatMoney(item.amount)}`).join(", ")}.`,
      matches: merchants
    };
  }

  if (/over\s*80|above\s*80|over threshold|near limit/.test(text)) {
    const risky = state.budgetHealth.filter((item) => item.usage >= 80);
    return {
      answer: risky.length
        ? `${risky.length} budget categories are over 80%: ${risky.map((item) => `${item.category} ${item.usage}%`).join(", ")}.`
        : "No budget categories are over 80%.",
      matches: risky
    };
  }

  if (/changed since last month|what changed|month over month/.test(text)) {
    const attribution = state.changeAttribution;
    if (attribution?.previousMonth && attribution?.currentMonth) {
      const topCategory = attribution.categories?.[0];
      const topMerchant = attribution.merchants?.[0];
      return {
        answer: `Since ${attribution.previousMonth}, expenses changed by ${formatMoney(attribution.expenseDelta)} and income changed by ${formatMoney(attribution.incomeDelta)}.${topCategory ? ` Biggest category driver: ${topCategory.key} (${formatMoney(topCategory.delta)}).` : ""}${topMerchant ? ` Biggest merchant driver: ${topMerchant.key} (${formatMoney(topMerchant.delta)}).` : ""}`,
        matches: [...(attribution.categories || []).slice(0, 5), ...(attribution.merchants || []).slice(0, 5)]
      };
    }
  }

  if (/unusual|anomal|spike|outlier/.test(text)) {
    return {
      answer: state.anomalies.length
        ? `Found ${state.anomalies.length} unusual expense${state.anomalies.length === 1 ? "" : "s"}. Largest: ${state.anomalies[0].merchant} at ${formatMoney(state.anomalies[0].amount)}.`
        : "No unusual expenses are currently detected.",
      matches: state.anomalies
    };
  }

  if (/subscription|recurring|renew/.test(text)) {
    const total = state.recurring.reduce((sum, item) => sum + item.averageAmount, 0);
    return {
      answer: `${state.recurring.length} recurring expense${state.recurring.length === 1 ? "" : "s"} detected, totaling about ${formatMoney(total)} per cycle.`,
      matches: state.recurring
    };
  }

  if (/budget|limit|over/.test(text)) {
    const risky = state.budgetHealth.filter((item) => item.status !== "ok");
    return {
      answer: risky.length
        ? `${risky.length} budget${risky.length === 1 ? "" : "s"} need attention: ${risky.map((item) => `${item.category} at ${item.usage}%`).join(", ")}.`
        : "All configured budgets are currently within threshold.",
      matches: risky.length ? risky : state.budgetHealth
    };
  }

  if (/save|savings|cash.?flow|runway|forecast/.test(text)) {
    return {
      answer: `Projected monthly savings are ${formatMoney(state.forecast.projectedSavings)} with ${state.forecast.runwayMonths} months of expense runway.`,
      matches: [state.forecast]
    };
  }

  const filtered = transactions.filter((item) => {
    const monthMatches = !month || item.occurredAt?.startsWith(month);
    const categoryMatches = !category || item.category.toLowerCase() === category.toLowerCase();
    const merchantMatches = !category && merchantFromQuery(text)
      ? `${item.merchant} ${item.canonicalMerchant}`.toLowerCase().includes(merchantFromQuery(text))
      : true;
    return monthMatches && categoryMatches && merchantMatches;
  });
  const spent = filtered.filter((item) => item.amount < 0).reduce((total, item) => total + Math.abs(item.amount), 0);
  const earned = filtered.filter((item) => item.amount > 0).reduce((total, item) => total + item.amount, 0);

  if (category) {
    return {
      answer: `You spent ${formatMoney(spent)} on ${category} in ${month || "the selected period"}.`,
      matches: filtered.slice(0, 20)
    };
  }

  if (/income|earn|salary/.test(text)) {
    return {
      answer: `Income for ${month || "the selected period"} is ${formatMoney(earned)}.`,
      matches: filtered.filter((item) => item.amount > 0).slice(0, 20)
    };
  }

  return {
    answer: `For ${month || "the selected period"}, expenses are ${formatMoney(spent)} and income is ${formatMoney(earned)}.`,
    matches: filtered.slice(0, 20)
  };
}

function spendFor(transactions, { month, category }) {
  return transactions
    .filter((item) => item.amount < 0)
    .filter((item) => !month || item.occurredAt?.startsWith(month))
    .filter((item) => !category || item.category.toLowerCase() === category.toLowerCase())
    .reduce((total, item) => total + Math.abs(item.amount), 0);
}

function aggregate(transactions, keyFn) {
  const map = new Map();
  for (const item of transactions) {
    const key = keyFn(item);
    map.set(key, (map.get(key) || 0) + Math.abs(item.amount));
  }
  return [...map.entries()].map(([key, amount]) => ({ key, amount })).sort((a, b) => b.amount - a.amount);
}

function inferCategory(text, categories) {
  return categories.find((category) => {
    const normalized = category.toLowerCase();
    return text.includes(normalized) || (normalized === "dining" && /food|restaurant|zomato|swiggy/.test(text));
  });
}

function inferMonth(text) {
  const year = text.match(/\b(20\d{2})\b/)?.[1] || String(new Date().getFullYear());
  const monthNames = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"
  ];
  const index = monthNames.findIndex((month) => text.includes(month) || text.includes(month.slice(0, 3)));
  if (index >= 0) return `${year}-${String(index + 1).padStart(2, "0")}`;
  const direct = text.match(/\b(20\d{2}-\d{2})\b/)?.[1];
  return direct || "";
}

function inferMonths(text) {
  const year = text.match(/\b(20\d{2})\b/)?.[1] || String(new Date().getFullYear());
  const monthNames = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"
  ];
  const months = [];
  for (let index = 0; index < monthNames.length; index += 1) {
    const name = monthNames[index];
    if (text.includes(name) || text.includes(name.slice(0, 3))) {
      months.push(`${year}-${String(index + 1).padStart(2, "0")}`);
    }
  }
  const direct = [...text.matchAll(/\b(20\d{2}-\d{2})\b/g)].map((match) => match[1]);
  return [...new Set([...months, ...direct])];
}

function inferQuarter(text) {
  const quarter = text.match(/\bq([1-4])\b/)?.[1];
  const year = text.match(/\b(20\d{2})\b/)?.[1] || String(new Date().getFullYear());
  return quarter ? `${year}-Q${quarter}` : "";
}

function quarterFor(date) {
  const [year, month] = String(date || "").split("-");
  if (!year || !month) return "";
  return `${year}-Q${Math.ceil(Number(month) / 3)}`;
}

function merchantFromQuery(text) {
  const merchant = text.match(/(?:at|from|merchant)\s+([a-z0-9 ]{3,})/)?.[1];
  return merchant?.trim() || "";
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function formatMoney(value) {
  return `INR ${Math.round(Number(value || 0)).toLocaleString("en-IN")}`;
}
