import { merchantKey } from "./merchant.mjs";

export function analyzeFinance({ transactions, budgets, goals, subscriptionPreferences = [] }) {
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  const expenses = transactions.filter((item) => item.amount < 0);
  const income = transactions.filter((item) => item.amount > 0);
  const monthTransactions = transactions.filter((item) => item.occurredAt?.startsWith(currentMonth));
  const monthExpense = sumAbs(monthTransactions.filter((item) => item.amount < 0));
  const monthIncome = sum(monthTransactions.filter((item) => item.amount > 0));
  const totalBalance = sum(transactions);
  const categorySpend = groupSpendByCategory(expenses);
  const budgetHealth = buildBudgetHealth({ budgets, expenses, month: currentMonth });
  const anomalies = detectAnomalies(expenses);
  const recurring = detectRecurring(expenses, subscriptionPreferences);
  const billCalendar = buildBillCalendar(recurring);
  const forecast = forecastCashflow(transactions);
  const monthlySeries = buildMonthlySeries(transactions);
  const cashFlowRisk = buildCashFlowRisk({ transactions, recurring, forecast });
  const forecastBacktest = buildForecastBacktest(monthlySeries);
  const changeAttribution = buildChangeAttribution(transactions, monthlySeries);
  const insights = buildInsights({
    monthExpense,
    monthIncome,
    categorySpend,
    budgetHealth,
    anomalies,
    recurring,
    billCalendar,
    forecast,
    cashFlowRisk,
    changeAttribution,
    goals
  });

  return {
    summary: {
      totalBalance,
      monthIncome,
      monthExpense,
      savingsRate: monthIncome > 0 ? round(((monthIncome - monthExpense) / monthIncome) * 100) : 0,
      transactionCount: transactions.length,
      anomalyCount: anomalies.length,
      recurringCount: recurring.length,
      activeBudgetCount: budgets.length
    },
    categorySpend,
    budgetHealth,
    anomalies,
    recurring,
    forecast,
    cashFlowRisk,
    forecastBacktest,
    changeAttribution,
    monthlySeries,
    insights
  };
}

export function groupSpendByCategory(expenses) {
  const map = new Map();
  for (const item of expenses) {
    const category = item.category || "Uncategorized";
    map.set(category, (map.get(category) ?? 0) + Math.abs(item.amount));
  }
  return [...map.entries()]
    .map(([category, amount]) => ({ category, amount: round(amount) }))
    .sort((a, b) => b.amount - a.amount);
}

export function detectAnomalies(expenses) {
  const byCategory = new Map();
  for (const item of expenses) {
    if (!byCategory.has(item.category)) byCategory.set(item.category, []);
    byCategory.get(item.category).push(item);
  }

  const anomalies = [];
  for (const [category, items] of byCategory.entries()) {
    const sorted = [...items].sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
    for (let index = 0; index < sorted.length; index += 1) {
      const current = sorted[index];
      const comparableTransactions = sorted.slice(Math.max(0, index - 8), index);
      const history = comparableTransactions.map((item) => Math.abs(item.amount));
      if (history.length < 2) continue;
      const avg = average(history);
      const stdDev = standardDeviation(history);
      const amount = Math.abs(current.amount);
      const threshold = Math.max(avg * 2.25, avg + stdDev * 2.5, 5000);
      if (amount > threshold) {
        anomalies.push({
          id: current.id,
          occurredAt: current.occurredAt,
          merchant: current.merchant,
          category,
          amount: round(amount),
          baseline: round(avg),
          severity: amount > threshold * 1.7 ? "high" : "medium",
          reason: `${current.merchant} is ${round(amount / avg)}x the recent ${category} average.`,
          explanation: {
            average: round(avg),
            standardDeviation: round(stdDev),
            threshold: round(threshold),
            sampleSize: history.length,
            comparableTransactions: comparableTransactions.slice(-5).map((item) => ({
              id: item.id,
              occurredAt: item.occurredAt,
              merchant: item.merchant,
              amount: round(Math.abs(item.amount)),
              description: item.description
            }))
          }
        });
      }
    }
  }

  return anomalies.sort((a, b) => b.amount - a.amount).slice(0, 10);
}

export function detectRecurring(expenses, subscriptionPreferences = []) {
  const groups = new Map();
  const preferenceMap = new Map(subscriptionPreferences.map((item) => [item.merchantKey, item]));
  for (const item of expenses) {
    const key = item.merchantKey || merchantKey(item.canonicalMerchant || item.merchant);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const recurring = [];
  for (const [merchantKey, items] of groups.entries()) {
    const sorted = [...items].sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
    if (sorted.length < 3) continue;

    const amounts = sorted.map((item) => Math.abs(item.amount));
    const dates = sorted.map((item) => new Date(`${item.occurredAt}T00:00:00Z`));
    const intervals = [];
    for (let index = 1; index < dates.length; index += 1) {
      intervals.push((dates[index] - dates[index - 1]) / 86400000);
    }

    const avgInterval = average(intervals);
    const avgAmount = average(amounts);
    const amountSpread = (Math.max(...amounts) - Math.min(...amounts)) / Math.max(avgAmount, 1);
    const intervalStdDev = standardDeviation(intervals);
    const amountStdDev = standardDeviation(amounts);
    const recentnessDays = (new Date() - dates.at(-1)) / 86400000;
    const missedCycles = avgInterval > 0 ? Math.max(0, Math.floor((recentnessDays - avgInterval * 1.35) / avgInterval)) : 0;
    const confidenceScore = recurringConfidenceScore({
      occurrences: sorted.length,
      avgInterval,
      intervalStdDev,
      avgAmount,
      amountStdDev,
      recentnessDays,
      missedCycles
    });
    const likelyRecurring = (avgInterval >= 25 && avgInterval <= 35 && amountSpread <= 0.25)
      || /netflix|spotify|rent|subscription|broadband|electricity/.test(merchantKey);

    if (likelyRecurring) {
      const preference = preferenceMap.get(merchantKey);
      const lastDate = dates.at(-1);
      const next = new Date(lastDate);
      next.setUTCDate(next.getUTCDate() + Math.round(avgInterval || 30));
      recurring.push({
        merchantKey,
        merchant: sorted.at(-1).merchant,
        canonicalMerchant: sorted.at(-1).canonicalMerchant || sorted.at(-1).merchant,
        category: sorted.at(-1).category,
        averageAmount: round(avgAmount),
        cadenceDays: Math.round(avgInterval || 30),
        lastSeen: sorted.at(-1).occurredAt,
        nextExpected: next.toISOString().slice(0, 10),
        occurrences: sorted.length,
        intervalStdDev: round(intervalStdDev),
        amountStdDev: round(amountStdDev),
        missedCycles,
        confidenceScore,
        confidence: confidenceScore >= 80 ? "high" : confidenceScore >= 55 ? "medium" : "low",
        status: preference?.status || "monitor",
        note: preference?.note || ""
      });
    }
  }

  return recurring.sort((a, b) => b.averageAmount - a.averageAmount);
}

export function buildBillCalendar(recurring, { months = 2 } = {}) {
  const today = new Date();
  const horizon = new Date(today);
  horizon.setUTCMonth(horizon.getUTCMonth() + months);
  const events = [];

  for (const item of recurring) {
    let next = new Date(`${item.nextExpected}T00:00:00Z`);
    let guard = 0;
    while (next <= horizon && guard < 8) {
      events.push({
        merchantKey: item.merchantKey,
        merchant: item.canonicalMerchant || item.merchant,
        category: item.category,
        expectedDate: next.toISOString().slice(0, 10),
        expectedAmount: item.averageAmount,
        confidence: item.confidence,
        confidenceScore: item.confidenceScore,
        status: item.status
      });
      next = new Date(next);
      next.setUTCDate(next.getUTCDate() + Math.max(1, item.cadenceDays || 30));
      guard += 1;
    }
  }

  return events.sort((a, b) => a.expectedDate.localeCompare(b.expectedDate));
}

export function forecastCashflow(transactions) {
  const monthly = buildMonthlySeries(transactions);
  const completeMonths = monthly.slice(-4);
  const avgIncome = average(completeMonths.map((item) => item.income));
  const avgExpense = average(completeMonths.map((item) => item.expense));
  const projectedSavings = avgIncome - avgExpense;
  const currentBalance = sum(transactions);
  const runwayMonths = avgExpense > 0 ? currentBalance / avgExpense : 0;

  return {
    averageMonthlyIncome: round(avgIncome),
    averageMonthlyExpense: round(avgExpense),
    projectedSavings: round(projectedSavings),
    projectedBalanceNextMonth: round(currentBalance + projectedSavings),
    runwayMonths: round(runwayMonths)
  };
}

export function buildCashFlowRisk({ transactions, recurring, forecast, days = 45 }) {
  const currentBalance = sum(transactions);
  const dailyExpense = Math.max(0, Number(forecast.averageMonthlyExpense || 0) / 30);
  const dailyIncome = Math.max(0, Number(forecast.averageMonthlyIncome || 0) / 30);
  const horizon = new Date();
  horizon.setUTCDate(horizon.getUTCDate() + days);
  const upcomingBills = buildBillCalendar(recurring, { months: 2 })
    .filter((item) => new Date(`${item.expectedDate}T00:00:00Z`) <= horizon)
    .slice(0, 20);
  const upcomingBillTotal = upcomingBills.reduce((total, item) => total + Number(item.expectedAmount || 0), 0);
  const projectedBalance = currentBalance + dailyIncome * days - dailyExpense * days - upcomingBillTotal;
  const minimumBuffer = Math.max(Number(forecast.averageMonthlyExpense || 0) * 0.15, 10000);
  const severity = projectedBalance < 0 ? "high" : projectedBalance < minimumBuffer ? "medium" : "low";

  return {
    horizonDays: days,
    currentBalance: round(currentBalance),
    projectedBalance: round(projectedBalance),
    minimumBuffer: round(minimumBuffer),
    upcomingBillTotal: round(upcomingBillTotal),
    upcomingBills: upcomingBills.slice(0, 8),
    severity,
    message: severity === "high"
      ? "Projected balance can turn negative before the next bill cycle."
      : severity === "medium"
        ? "Projected balance stays positive but falls below the recommended buffer."
        : "Projected cash flow stays above the recommended buffer."
  };
}

export function buildChangeAttribution(transactions, monthlySeries = buildMonthlySeries(transactions)) {
  const previous = monthlySeries.at(-2);
  const current = monthlySeries.at(-1);
  if (!previous || !current) {
    return {
      previousMonth: "",
      currentMonth: "",
      expenseDelta: 0,
      incomeDelta: 0,
      categories: [],
      merchants: []
    };
  }

  const categoryDeltas = compareSpendBuckets(transactions, previous.month, current.month, (item) => item.category || "Uncategorized");
  const merchantDeltas = compareSpendBuckets(transactions, previous.month, current.month, (item) => item.canonicalMerchant || item.merchant);
  return {
    previousMonth: previous.month,
    currentMonth: current.month,
    expenseDelta: round(current.expense - previous.expense),
    incomeDelta: round(current.income - previous.income),
    categories: categoryDeltas.slice(0, 8),
    merchants: merchantDeltas.slice(0, 8)
  };
}

export function buildForecastBacktest(monthlySeries) {
  const rows = [];
  for (let index = 3; index < monthlySeries.length; index += 1) {
    const history = monthlySeries.slice(index - 3, index);
    const actual = monthlySeries[index];
    const projectedIncome = average(history.map((item) => item.income));
    const projectedExpense = average(history.map((item) => item.expense));
    rows.push({
      month: actual.month,
      projectedIncome: round(projectedIncome),
      actualIncome: actual.income,
      incomeError: round(actual.income - projectedIncome),
      projectedExpense: round(projectedExpense),
      actualExpense: actual.expense,
      expenseError: round(actual.expense - projectedExpense),
      netError: round(actual.net - (projectedIncome - projectedExpense))
    });
  }
  const meanExpenseError = average(rows.map((row) => Math.abs(row.expenseError)));
  const meanIncomeError = average(rows.map((row) => Math.abs(row.incomeError)));
  return {
    sampleSize: rows.length,
    meanIncomeError: round(meanIncomeError),
    meanExpenseError: round(meanExpenseError),
    rows: rows.slice(-6)
  };
}

export function planScenario({ transactions, recurring = [], input = {} }) {
  const monthly = buildMonthlySeries(transactions);
  const recent = monthly.slice(-4);
  const baselineIncome = average(recent.map((item) => item.income));
  const baselineExpense = average(recent.map((item) => item.expense));
  const currentBalance = sum(transactions);
  const salaryDeltaPercent = Number(input.salaryDeltaPercent || 0);
  const rentChange = Number(input.rentChange || 0);
  const oneTimeExpense = Number(input.oneTimeExpense || 0);
  const investmentContribution = Number(input.investmentContribution || 0);
  const cancelTerms = String(input.cancelMerchants || "")
    .toLowerCase()
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const cancelledRecurring = recurring.filter((item) => {
    const haystack = `${item.merchantKey} ${item.canonicalMerchant} ${item.merchant}`.toLowerCase();
    return cancelTerms.some((term) => haystack.includes(term));
  });
  const cancelledSavings = cancelledRecurring.reduce((total, item) => total + Number(item.averageAmount || 0), 0);
  const scenarioIncome = baselineIncome * (1 + salaryDeltaPercent / 100);
  const scenarioExpense = Math.max(0, baselineExpense + rentChange - cancelledSavings + investmentContribution);
  const baselineMonthlyNet = baselineIncome - baselineExpense;
  const scenarioMonthlyNet = scenarioIncome - scenarioExpense;

  return {
    baselineMonthlyIncome: round(baselineIncome),
    baselineMonthlyExpense: round(baselineExpense),
    baselineMonthlyNet: round(baselineMonthlyNet),
    scenarioMonthlyIncome: round(scenarioIncome),
    scenarioMonthlyExpense: round(scenarioExpense),
    scenarioMonthlyNet: round(scenarioMonthlyNet),
    monthlyDelta: round(scenarioMonthlyNet - baselineMonthlyNet),
    projectedBalance3Months: round(currentBalance + scenarioMonthlyNet * 3 - oneTimeExpense),
    oneTimeExpense: round(oneTimeExpense),
    cancelledSavings: round(cancelledSavings),
    cancelledRecurring: cancelledRecurring.map((item) => ({
      merchant: item.canonicalMerchant || item.merchant,
      amount: item.averageAmount
    })),
    changes: [
      { label: "Salary change", amount: round(scenarioIncome - baselineIncome) },
      { label: "Rent change", amount: round(-rentChange) },
      { label: "Cancelled recurring", amount: round(cancelledSavings) },
      { label: "Investment contribution", amount: round(-investmentContribution) },
      { label: "One-time expense", amount: round(-oneTimeExpense) }
    ]
  };
}

export function simulateSavingsGoal({ transactions, goals, categoryReductions = {}, monthlyContribution = 0 }) {
  const monthly = buildMonthlySeries(transactions);
  const recentMonths = monthly.slice(-4);
  const averageIncome = average(recentMonths.map((item) => item.income));
  const averageExpense = average(recentMonths.map((item) => item.expense));
  const expenses = transactions.filter((item) => item.amount < 0);
  const categorySpend = groupSpendByCategory(expenses);
  const estimatedReduction = categorySpend.reduce((total, item) => {
    const reduction = Number(categoryReductions[item.category] ?? 0);
    return total + (item.amount / Math.max(monthly.length, 1)) * Math.max(0, reduction) / 100;
  }, 0);
  const projectedMonthlySavings = averageIncome - averageExpense + estimatedReduction + Number(monthlyContribution || 0);

  return goals.map((goal) => {
    const remaining = Math.max(0, Number(goal.targetAmount) - Number(goal.currentAmount));
    const monthsToGoal = projectedMonthlySavings > 0 ? Math.ceil(remaining / projectedMonthlySavings) : null;
    const projectedDate = monthsToGoal ? addMonths(new Date(), monthsToGoal).toISOString().slice(0, 10) : "";
    return {
      goalId: goal.id,
      name: goal.name,
      remaining: round(remaining),
      projectedMonthlySavings: round(projectedMonthlySavings),
      estimatedReduction: round(estimatedReduction),
      monthsToGoal,
      projectedDate
    };
  });
}

export function buildMonthlySeries(transactions) {
  const map = new Map();
  for (const item of transactions) {
    const month = String(item.occurredAt ?? "").slice(0, 7);
    if (!month) continue;
    if (!map.has(month)) map.set(month, { month, income: 0, expense: 0, net: 0 });
    const bucket = map.get(month);
    if (item.amount >= 0) bucket.income += item.amount;
    if (item.amount < 0) bucket.expense += Math.abs(item.amount);
    bucket.net += item.amount;
  }

  return [...map.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((item) => ({
      month: item.month,
      income: round(item.income),
      expense: round(item.expense),
      net: round(item.net)
    }));
}

function buildBudgetHealth({ budgets, expenses, month }) {
  return budgets.map((budget) => {
    const spent = sumAbs(expenses.filter((item) => item.category === budget.category && item.occurredAt?.startsWith(month)));
    const limit = Number(budget.monthlyLimit);
    const usage = limit > 0 ? (spent / limit) * 100 : 0;
    return {
      ...budget,
      spent: round(spent),
      remaining: round(limit - spent),
      usage: round(usage),
      status: usage >= 100 ? "over" : usage >= Number(budget.alertThreshold ?? 80) ? "watch" : "ok"
    };
  }).sort((a, b) => b.usage - a.usage);
}

function buildInsights({ monthExpense, monthIncome, categorySpend, budgetHealth, anomalies, recurring, forecast, cashFlowRisk, changeAttribution, goals }) {
  const insights = [];
  const topCategory = categorySpend[0];
  if (topCategory) {
    insights.push({
      type: "category",
      severity: "info",
      title: `${topCategory.category} is your largest spend category`,
      body: `${formatMoney(topCategory.amount)} spent in ${topCategory.category}. Review merchants in this category before optimizing smaller buckets.`
    });
  }

  for (const budget of budgetHealth.filter((item) => item.status !== "ok").slice(0, 3)) {
    insights.push({
      type: "budget",
      severity: budget.status === "over" ? "high" : "medium",
      title: `${budget.category} budget is ${budget.status === "over" ? "over limit" : "near limit"}`,
      body: `${formatMoney(budget.spent)} used out of ${formatMoney(budget.monthlyLimit)} (${budget.usage}%).`
    });
  }

  for (const anomaly of anomalies.slice(0, 2)) {
    insights.push({
      type: "anomaly",
      severity: anomaly.severity,
      title: `Unusual ${anomaly.category} spend at ${anomaly.merchant}`,
      body: `${formatMoney(anomaly.amount)} vs recent baseline of ${formatMoney(anomaly.baseline)}.`
    });
  }

  if (monthIncome > 0 && monthExpense / monthIncome > 0.75) {
    insights.push({
      type: "cashflow",
      severity: "medium",
      title: "Monthly expense ratio is elevated",
      body: `Expenses are ${round((monthExpense / monthIncome) * 100)}% of income this month.`
    });
  }

  if (forecast.projectedSavings > 0) {
    insights.push({
      type: "forecast",
      severity: "info",
      title: "Positive projected savings",
      body: `Current trend projects ${formatMoney(forecast.projectedSavings)} saved next month.`
    });
  }

  if (cashFlowRisk?.severity && cashFlowRisk.severity !== "low") {
    insights.push({
      type: "cashflow-risk",
      severity: cashFlowRisk.severity,
      title: "Cash-flow buffer needs attention",
      body: `${cashFlowRisk.message} Projected balance: ${formatMoney(cashFlowRisk.projectedBalance)}.`
    });
  }

  if (Math.abs(changeAttribution?.expenseDelta || 0) > 5000) {
    const topDriver = changeAttribution.categories[0];
    insights.push({
      type: "change",
      severity: changeAttribution.expenseDelta > 0 ? "medium" : "info",
      title: "Month-over-month spend changed",
      body: `${formatMoney(changeAttribution.expenseDelta)} expense delta since ${changeAttribution.previousMonth}${topDriver ? `, led by ${topDriver.key}` : ""}.`
    });
  }

  for (const goal of goals) {
    const progress = Number(goal.targetAmount) > 0 ? (Number(goal.currentAmount) / Number(goal.targetAmount)) * 100 : 0;
    if (progress < 75) {
      insights.push({
        type: "goal",
        severity: "info",
        title: `${goal.name} is ${round(progress)}% funded`,
        body: `${formatMoney(Number(goal.targetAmount) - Number(goal.currentAmount))} remaining by ${goal.dueDate || "target date"}.`
      });
    }
  }

  if (recurring.length > 0) {
    const recurringTotal = recurring.reduce((total, item) => total + item.averageAmount, 0);
    insights.push({
      type: "recurring",
      severity: "info",
      title: "Recurring commitments detected",
      body: `${recurring.length} recurring merchants represent roughly ${formatMoney(recurringTotal)} per cycle.`
    });
  }

  return insights.slice(0, 8);
}

function sum(items) {
  return round(items.reduce((total, item) => total + Number(item.amount ?? 0), 0));
}

function sumAbs(items) {
  return round(items.reduce((total, item) => total + Math.abs(Number(item.amount ?? 0)), 0));
}

function average(values) {
  const numeric = values.filter((value) => Number.isFinite(value));
  if (numeric.length === 0) return 0;
  return numeric.reduce((total, value) => total + value, 0) / numeric.length;
}

function recurringConfidenceScore({ occurrences, avgInterval, intervalStdDev, avgAmount, amountStdDev, recentnessDays, missedCycles }) {
  const occurrenceScore = Math.min(30, occurrences * 6);
  const cadenceScore = Math.max(0, 30 - (intervalStdDev / Math.max(avgInterval, 1)) * 70);
  const amountScore = Math.max(0, 25 - (amountStdDev / Math.max(avgAmount, 1)) * 80);
  const recencyScore = Math.max(0, 15 - Math.max(0, recentnessDays - avgInterval * 1.4) / 3);
  const missedPenalty = missedCycles * 12;
  return Math.max(0, Math.min(100, Math.round(occurrenceScore + cadenceScore + amountScore + recencyScore - missedPenalty)));
}

function compareSpendBuckets(transactions, previousMonth, currentMonth, keyFn) {
  const previous = aggregateExpense(transactions, previousMonth, keyFn);
  const current = aggregateExpense(transactions, currentMonth, keyFn);
  const keys = new Set([...previous.keys(), ...current.keys()]);
  return [...keys].map((key) => {
    const before = previous.get(key) || 0;
    const after = current.get(key) || 0;
    return {
      key,
      previous: round(before),
      current: round(after),
      delta: round(after - before)
    };
  }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

function aggregateExpense(transactions, month, keyFn) {
  const map = new Map();
  for (const item of transactions) {
    if (item.amount >= 0 || !item.occurredAt?.startsWith(month)) continue;
    const key = keyFn(item);
    map.set(key, (map.get(key) || 0) + Math.abs(item.amount));
  }
  return map;
}

function standardDeviation(values) {
  const avg = average(values);
  return Math.sqrt(average(values.map((value) => (value - avg) ** 2)));
}

function formatMoney(value) {
  return `INR ${Math.round(value).toLocaleString("en-IN")}`;
}

function round(value) {
  return Math.round(Number(value) * 100) / 100;
}

function addMonths(date, months) {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}
