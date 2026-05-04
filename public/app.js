const state = {
  data: null,
  transactions: [],
  lastImport: null,
  selectedBudget: "",
  budgetTransactions: [],
  profiles: [],
  privacy: false
};

const $ = (selector) => document.querySelector(selector);
const money = (value) => state.privacy ? "INR ***" : `INR ${Math.round(Number(value || 0)).toLocaleString("en-IN")}`;
const percent = (value) => `${Number(value || 0).toFixed(1)}%`;

document.addEventListener("DOMContentLoaded", () => {
  wireActions();
  loadState();
});

function wireActions() {
  $("#privacyMode").addEventListener("change", (event) => {
    state.privacy = event.target.checked;
    document.body.classList.toggle("privacy", state.privacy);
    render();
  });

  $("#switchProfile").addEventListener("click", async () => {
    const selected = $("#profileName").value.trim() || $("#profileSelect").value || "default";
    const result = await api("/api/profiles/switch", {
      method: "POST",
      body: JSON.stringify({ name: selected })
    });
    state.data = result.state;
    state.transactions = state.data.transactions || [];
    state.profiles = result.profiles || [];
    renderProfiles(result.activeProfile);
    render();
    toast(`Profile switched to ${result.activeProfile}`);
  });

  $("#seedDemo").addEventListener("click", async () => {
    await mutate("/api/demo/seed", {}, "Demo data seeded");
    state.lastImport = null;
  });

  $("#monthlyReport").addEventListener("click", async () => {
    setStatus("Reporting");
    try {
      const month = $("#reportMonth").value;
      const report = await api(`/api/reports/monthly?month=${encodeURIComponent(month)}`);
      $("#monthlyReportOutput").value = report.markdown;
      toast("Monthly report generated");
    } finally {
      setStatus("Ready");
    }
  });

  $("#exportJson").addEventListener("click", async () => {
    const snapshot = await api("/api/export");
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "expense-intelligence-export.json";
    anchor.click();
    URL.revokeObjectURL(url);
    toast("Export generated");
  });

  $("#transactionForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    payload.amount = Number(payload.amount);
    await mutate("/api/transactions", payload, "Transaction created");
    event.currentTarget.reset();
    event.currentTarget.accountName.value = "HDFC Salary";
  });

  $("#splitForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    const splits = [
      { category: payload.categoryA, amount: Number(payload.amountA) },
      { category: payload.categoryB, amount: Number(payload.amountB) }
    ].filter((item) => item.category && item.amount > 0);
    await mutate(`/api/transactions/${payload.transactionId}/splits`, { splits }, "Transaction split saved");
  });

  $("#attachmentForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    await mutate(`/api/transactions/${payload.transactionId}/attachments`, {
      fileName: payload.fileName,
      note: payload.note,
      content: payload.content,
      mimeType: "text/plain"
    }, "Attachment saved");
    event.currentTarget.reset();
  });

  $("#budgetForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    payload.monthlyLimit = Number(payload.monthlyLimit);
    payload.alertThreshold = Number(payload.alertThreshold || 80);
    await mutate("/api/budgets", payload, "Budget saved");
    event.currentTarget.reset();
    event.currentTarget.alertThreshold.value = "80";
  });

  $("#ruleForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await mutate("/api/rules", formPayload(event.currentTarget), "Categorization rule saved");
    event.currentTarget.reset();
  });

  $("#previewRule").addEventListener("click", async () => {
    const result = await api("/api/rules/preview", {
      method: "POST",
      body: JSON.stringify(formPayload($("#ruleForm")))
    });
    renderControlOutput("Rule preview", `${result.count} matches, ${result.changedCount} category changes`, result.matches);
  });

  $("#csvForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    const result = await mutate("/api/import/csv", payload, "CSV imported");
    state.lastImport = result;
    renderDuplicates();
    toast(`Imported ${result.count} transactions, skipped ${result.duplicateCount} duplicates`);
  });

  $("#stageCsv").addEventListener("click", async () => {
    const payload = formPayload($("#csvForm"));
    const result = await mutate("/api/import/stage", payload, "CSV staged for review");
    state.lastImport = result.batch;
    renderImportQueue();
  });

  $("#previewMapping").addEventListener("click", async () => {
    const result = await api("/api/import/mappings/preview", {
      method: "POST",
      body: JSON.stringify({
        csv: $("#csvForm").elements.csv.value,
        mapping: mappingPayload($("#mappingForm"))
      })
    });
    renderControlOutput("Import mapping preview", `${result.count} rows parsed`, result.rows);
  });

  $("#mappingForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    await mutate("/api/import/mappings", {
      name: payload.name,
      mapping: mappingPayload(event.currentTarget)
    }, "Import mapping saved");
  });

  $("#importQueue").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-batch]");
    if (!button) return;
    await mutate(`/api/import/batches/${button.dataset.batch}/commit`, { includeDuplicates: false }, "Staged import committed");
  });

  $("#netWorthForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    payload.value = Number(payload.value);
    await mutate("/api/net-worth/items", payload, "Net worth item saved");
    event.currentTarget.reset();
  });

  $("#reconcileForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    payload.statementBalance = Number(payload.statementBalance);
    const result = await mutate("/api/reconciliation", payload, "Account reconciled");
    renderControlOutput("Reconciliation", `${result.reconciliation.status}: variance ${money(result.reconciliation.variance)}`, [result.reconciliation]);
  });

  $("#mlForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await api("/api/ml/categorize", {
      method: "POST",
      body: JSON.stringify(formPayload(event.currentTarget))
    });
    renderControlOutput("ML categorizer", `${result.category} (${percent(result.confidence * 100)} confidence)`, result.scores || []);
  });

  $("#queryForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await api("/api/query", {
      method: "POST",
      body: JSON.stringify(formPayload(event.currentTarget))
    });
    renderQueryResult(result);
    toast("Answer generated");
  });

  $("#simulatorForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    const result = await api("/api/simulate/goal", {
      method: "POST",
      body: JSON.stringify({
        categoryReductions: {
          Dining: Number(payload.diningReduction || 0),
          Shopping: Number(payload.shoppingReduction || 0)
        },
        monthlyContribution: Number(payload.monthlyContribution || 0)
      })
    });
    renderSimulation(result.simulations);
    toast("Simulation complete");
  });

  $("#scenarioForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    const result = await api("/api/scenario/plan", {
      method: "POST",
      body: JSON.stringify({
        salaryDeltaPercent: Number(payload.salaryDeltaPercent || 0),
        rentChange: Number(payload.rentChange || 0),
        cancelMerchants: payload.cancelMerchants || "",
        oneTimeExpense: Number(payload.oneTimeExpense || 0),
        investmentContribution: Number(payload.investmentContribution || 0)
      })
    });
    renderScenario(result.scenario);
    toast("Scenario planned");
  });

  $("#savedViewForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = formPayload(event.currentTarget);
    await mutate("/api/saved-views", {
      name: payload.name,
      filters: {
        type: payload.type,
        category: payload.category,
        q: payload.q,
        minAmount: Number(payload.minAmount || 0),
        viewKind: "transactions"
      }
    }, "Saved view created");
    event.currentTarget.reset();
  });

  $("#searchBox").addEventListener("input", () => {
    renderTransactions();
  });

  $("#transactions").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const row = button.closest("tr");
    const id = row.dataset.id;
    if (button.dataset.action === "delete") {
      await mutate(`/api/transactions/${id}`, {}, "Transaction deleted", { method: "DELETE" });
      return;
    }
    if (button.dataset.action === "save") {
      const payload = Object.fromEntries([...row.querySelectorAll("[data-field]")].map((input) => [input.dataset.field, input.value]));
      payload.amount = Number(payload.amount);
      const result = await mutate(`/api/transactions/${id}`, payload, "Transaction updated", { method: "PATCH" });
      if (result.suggestedRule) {
        const form = $("#ruleForm");
        form.pattern.value = result.suggestedRule.pattern;
        form.category.value = result.suggestedRule.category;
        toast(`Rule suggested: ${result.suggestedRule.reason}`);
      }
    }
  });

  $("#budgets").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-budget]");
    if (!button) return;
    state.selectedBudget = button.dataset.budget;
    const result = await api(`/api/budgets/${encodeURIComponent(state.selectedBudget)}/transactions`);
    state.budgetTransactions = result.transactions || [];
    renderBudgetDrilldown();
  });

  $("#recurring").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-subscription]");
    if (!button) return;
    const row = button.closest(".list-item");
    const payload = {
      merchantKey: button.dataset.subscription,
      merchant: button.dataset.merchant,
      status: row.querySelector("select").value,
      note: row.querySelector("input").value
    };
    await mutate("/api/subscriptions", payload, "Subscription status saved");
  });

  $("#categoryConflicts").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-conflict]");
    if (!button) return;
    await mutate(`/api/category-conflicts/${button.dataset.conflict}/resolve`, {
      strategy: button.dataset.strategy || "recommended"
    }, "Category conflict resolved");
  });

  $("#savedViews").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button) return;
    const result = await api(`/api/saved-views/${encodeURIComponent(button.dataset.view)}/results`);
    renderControlOutput(`Saved view: ${result.view.name}`, `${result.rows.length} ${result.kind} row${result.rows.length === 1 ? "" : "s"}`, result.rows);
  });
}

async function loadState() {
  setStatus("Loading");
  const profiles = await api("/api/profiles");
  state.profiles = profiles.profiles || [];
  state.data = await api("/api/state");
  state.transactions = state.data.transactions || [];
  renderProfiles(profiles.activeProfile);
  render();
  setStatus("Ready");
}

async function mutate(url, payload, message, options = {}) {
  setStatus("Saving");
  try {
    const result = await api(url, {
      method: options.method || "POST",
      body: JSON.stringify(payload)
    });
    state.data = result.state || result;
    state.transactions = state.data.transactions || [];
    render();
    toast(message);
    return result;
  } finally {
    setStatus("Ready");
  }
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { "content-type": "application/json" },
    ...options
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || `Request failed: ${response.status}`);
  }
  return data;
}

function render() {
  const data = state.data;
  if (!data) return;

  $("#netBalance").textContent = money(data.summary.totalBalance);
  $("#monthIncome").textContent = money(data.summary.monthIncome);
  $("#monthSpend").textContent = money(data.summary.monthExpense);
  $("#savingsRate").textContent = percent(data.summary.savingsRate);
  $("#anomalyCount").textContent = data.summary.anomalyCount;
  $("#generatedAt").textContent = new Date(data.generatedAt).toLocaleString();

  renderImportPresets();
  renderFormOptions();
  renderInsights(data.insights);
  renderCategoryConflicts();
  renderCashFlowRisk();
  renderChangeAttribution();
  renderDataQuality();
  renderForecastBacktest();
  renderSavedViews();
  renderAttachments();
  renderRuleVersions();
  renderCharts();
  renderMerchantSummary();
  renderDuplicates();
  renderCategorySpend(data.categorySpend);
  renderMonthlySeries(data.monthlySeries);
  renderBudgets(data.budgetHealth);
  renderRecurring(data.recurring);
  renderAnomalies(data.anomalies);
  renderForecast(data.forecast);
  renderBillCalendar();
  renderNetWorth();
  renderImportQueue();
  renderReconciliations();
  renderAuditTrail();
  renderTransactions();
}

function renderProfiles(activeProfile = "default") {
  $("#profileSelect").innerHTML = (state.profiles || []).map((profile) => `
    <option value="${escapeHtml(profile.name)}" ${profile.name === activeProfile ? "selected" : ""}>${escapeHtml(profile.name)}</option>
  `).join("");
}

function renderImportPresets() {
  const select = $("#importPreset");
  const current = select.value;
  const builtIns = (state.data.importPresets || []).map((preset) => `
    <option value="${escapeHtml(preset.id)}">${escapeHtml(preset.label)}</option>
  `);
  const mappings = (state.data.customImportMappings || []).map((mapping) => `
    <option value="mapping:${escapeHtml(mapping.id)}">Mapping: ${escapeHtml(mapping.name)}</option>
  `);
  select.innerHTML = [...builtIns, ...mappings].join("");
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

function renderFormOptions() {
  $("#splitTransaction").innerHTML = state.transactions
    .filter((item) => item.amount < 0)
    .slice(0, 50)
    .map((item) => `
      <option value="${escapeHtml(item.id)}">${escapeHtml(mask(item.canonicalMerchant || item.merchant))} ${money(item.amount)}</option>
    `).join("");

  $("#reconcileAccount").innerHTML = (state.data.accounts || []).map((account) => `
    <option value="${escapeHtml(account.id)}">${escapeHtml(mask(account.name))}</option>
  `).join("");

  $("#attachmentTransaction").innerHTML = state.transactions
    .slice(0, 80)
    .map((item) => `
      <option value="${escapeHtml(item.id)}">${escapeHtml(item.occurredAt)} ${escapeHtml(mask(item.canonicalMerchant || item.merchant))} ${money(item.amount)}</option>
    `).join("");
}

function renderInsights(insights) {
  $("#insights").innerHTML = insights.length ? insights.map((item) => `
    <article class="insight ${escapeHtml(item.severity)}">
      <strong>${escapeHtml(item.title)}</strong>
      <p>${escapeHtml(item.body)}</p>
    </article>
  `).join("") : `<p class="empty">No insights yet. Add transactions or seed demo data.</p>`;
}

function renderCategoryConflicts() {
  const items = state.data.categoryConflicts || [];
  $("#categoryConflicts").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.merchant))} - ${money(item.amount)}</strong>
      <p>Actual ${escapeHtml(item.actualCategory)}, rule ${escapeHtml(item.ruleCategory)}, ML ${escapeHtml(item.mlCategory)} (${percent(item.mlConfidence * 100)}).</p>
      <div class="row-actions">
        <button type="button" class="tiny" data-conflict="${escapeHtml(item.transactionId)}" data-strategy="recommended">Use ${escapeHtml(item.recommendation)}</button>
        <button type="button" class="tiny secondary" data-conflict="${escapeHtml(item.transactionId)}" data-strategy="rule">Use rule</button>
        <button type="button" class="tiny secondary" data-conflict="${escapeHtml(item.transactionId)}" data-strategy="ml">Use ML</button>
      </div>
    </article>
  `).join("") : `<p class="empty">No rule/ML conflicts detected.</p>`;
}

function renderCashFlowRisk() {
  const item = state.data.cashFlowRisk;
  if (!item) return;
  $("#cashFlowRisk").innerHTML = `
    <article class="list-item ${escapeHtml(item.severity)}">
      <strong>${escapeHtml(item.severity.toUpperCase())} - ${escapeHtml(item.message)}</strong>
      <p>Projected ${money(item.projectedBalance)} after ${item.horizonDays} days. Upcoming bills ${money(item.upcomingBillTotal)}. Buffer target ${money(item.minimumBuffer)}.</p>
      ${(item.upcomingBills || []).slice(0, 4).map((bill) => `
        <div class="mini-row">
          <span>${escapeHtml(bill.expectedDate)} ${escapeHtml(mask(bill.merchant))}</span>
          <strong>${money(bill.expectedAmount)}</strong>
        </div>
      `).join("")}
    </article>
  `;
}

function renderChangeAttribution() {
  const item = state.data.changeAttribution || {};
  if (!item.currentMonth) {
    $("#changeAttribution").innerHTML = `<p class="empty">Need at least two months of data.</p>`;
    return;
  }
  $("#changeAttribution").innerHTML = `
    <article class="list-item">
      <strong>${escapeHtml(item.previousMonth)} to ${escapeHtml(item.currentMonth)}</strong>
      <p>Expense delta ${money(item.expenseDelta)}, income delta ${money(item.incomeDelta)}.</p>
    </article>
    ${(item.categories || []).slice(0, 4).map((row) => `
      <div class="mini-row">
        <span>${escapeHtml(row.key)}: ${money(row.previous)} to ${money(row.current)}</span>
        <strong>${money(row.delta)}</strong>
      </div>
    `).join("")}
    ${(item.merchants || []).slice(0, 3).map((row) => `
      <div class="mini-row">
        <span>${escapeHtml(mask(row.key))}: merchant delta</span>
        <strong>${money(row.delta)}</strong>
      </div>
    `).join("")}
  `;
}

function renderDataQuality() {
  const item = state.data.dataQuality;
  if (!item) return;
  $("#dataQuality").innerHTML = `
    <article class="list-item">
      <strong>Quality score ${item.score}/100</strong>
      <p>${item.missingCategoryCount} uncategorized, ${item.duplicateCandidateCount} duplicate candidates, ${item.staleRuleCount} stale rules, ${item.stagedImportCount} staged imports.</p>
      <p>Reconciliation variance ${money(item.reconciliationVariance)}. Attachments stored: ${item.attachmentCount}.</p>
    </article>
    ${(item.uncategorizedMerchants || []).slice(0, 4).map((merchant) => `
      <div class="mini-row">
        <span>${escapeHtml(mask(merchant.canonicalMerchant))} uncategorized</span>
        <strong>${merchant.count}</strong>
      </div>
    `).join("")}
  `;
}

function renderForecastBacktest() {
  const item = state.data.forecastBacktest;
  if (!item?.sampleSize) {
    $("#forecastBacktest").innerHTML = `<p class="empty">Need four months of data for backtesting.</p>`;
    return;
  }
  $("#forecastBacktest").innerHTML = `
    <article class="list-item">
      <strong>${item.sampleSize} historical forecast checks</strong>
      <p>Mean income error ${money(item.meanIncomeError)}. Mean expense error ${money(item.meanExpenseError)}.</p>
    </article>
    ${(item.rows || []).slice(-4).map((row) => `
      <div class="mini-row">
        <span>${escapeHtml(row.month)} expense projected ${money(row.projectedExpense)} vs actual ${money(row.actualExpense)}</span>
        <strong>${money(row.expenseError)}</strong>
      </div>
    `).join("")}
  `;
}

function renderSavedViews() {
  const items = state.data.savedViews || [];
  $("#savedViews").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(item.name)}</strong>
      <p>${escapeHtml(item.type)} view - ${escapeHtml(item.filters?.viewKind || "transactions")}</p>
      <button type="button" class="tiny" data-view="${escapeHtml(item.id)}">Open view</button>
    </article>
  `).join("") : `<p class="empty">No saved views yet.</p>`;
}

function renderAttachments() {
  const items = state.data.attachments || [];
  $("#attachments").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(item.fileName)} - ${escapeHtml(mask(item.canonicalMerchant || item.merchant))}</strong>
      <p>${escapeHtml(item.note || "No note")} ${item.content ? `Content: ${escapeHtml(item.content).slice(0, 120)}` : ""}</p>
    </article>
  `).join("") : `<p class="empty">No attachments stored.</p>`;
}

function renderRuleVersions() {
  const items = state.data.ruleVersions || [];
  $("#ruleVersions").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>v${item.version} ${escapeHtml(item.after?.pattern || "rule")}</strong>
      <p>${escapeHtml(item.after?.category || "")}; affected ${item.affected?.count || 0}, changed ${item.affected?.changedCount || 0}.</p>
    </article>
  `).join("") : `<p class="empty">No rule changes yet.</p>`;
}

function renderMerchantSummary() {
  const items = state.data.merchantSummary || [];
  $("#merchantSummary").innerHTML = items.length ? items.slice(0, 6).map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.canonicalMerchant))} - ${money(item.spend)}</strong>
      <p>${item.count} transaction${item.count === 1 ? "" : "s"} grouped from ${escapeHtml(mask(item.rawMerchants.join(", ")))}.</p>
    </article>
  `).join("") : `<p class="empty">No merchant groups yet.</p>`;
}

function renderDuplicates() {
  const exact = state.lastImport?.duplicates || [];
  const fuzzy = state.data?.duplicateCandidates || [];
  const exactHtml = exact.map((item) => `
    <article class="list-item">
      <strong>Exact duplicate skipped</strong>
      <p>${escapeHtml(item.occurredAt)} ${escapeHtml(mask(item.merchant))} ${money(item.amount)}</p>
    </article>
  `);
  const fuzzyHtml = fuzzy.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.merchant))} - ${money(item.amount)}</strong>
      <p>${escapeHtml(item.reason)} Dates: ${escapeHtml(item.dates.join(", "))}</p>
    </article>
  `);
  $("#duplicates").innerHTML = [...exactHtml, ...fuzzyHtml].join("") || `<p class="empty">No duplicates found.</p>`;
}

function renderCategorySpend(items) {
  const max = Math.max(...items.map((item) => item.amount), 1);
  $("#categorySpend").innerHTML = items.length ? items.slice(0, 8).map((item) => `
    <div class="bar-row">
      <div class="bar-meta">
        <strong>${escapeHtml(item.category)}</strong>
        <span>${money(item.amount)}</span>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.max(5, (item.amount / max) * 100)}%"></div></div>
    </div>
  `).join("") : `<p class="empty">No expenses available.</p>`;
}

function renderCharts() {
  drawDonut($("#categoryChart"), state.data.categorySpend || []);
  drawTrend($("#trendChart"), state.data.monthlySeries || []);
  drawBudgetBurn($("#budgetChart"), state.data.budgetHealth || []);
  drawNetWorth($("#netWorthChart"), state.data.netWorth?.series || []);
}

function renderMonthlySeries(items) {
  const max = Math.max(...items.flatMap((item) => [item.income, item.expense]), 1);
  $("#monthlySeries").innerHTML = items.slice(-5).map((item) => `
    <div class="trend-month">
      <div class="trend-bars">
        <div class="trend-bar income" title="Income ${money(item.income)}" style="height:${Math.max(4, (item.income / max) * 130)}px"></div>
        <div class="trend-bar expense" title="Expense ${money(item.expense)}" style="height:${Math.max(4, (item.expense / max) * 130)}px"></div>
      </div>
      <span>${escapeHtml(item.month)}</span>
      <strong>${money(item.net)}</strong>
    </div>
  `).join("");
}

function renderBudgets(items) {
  $("#budgets").innerHTML = items.length ? items.map((item) => `
    <div class="budget-row">
      <div class="budget-meta">
        <strong>${escapeHtml(item.category)}</strong>
        <span>${money(item.spent)} / ${money(item.monthlyLimit)}</span>
      </div>
      <div class="budget-track">
        <div class="budget-fill ${escapeHtml(item.status)}" style="width:${Math.min(100, Math.max(3, item.usage))}%"></div>
      </div>
      <div class="budget-actions">
        <span class="muted">${percent(item.usage)} used, ${money(item.remaining)} remaining</span>
        <button type="button" class="tiny" data-budget="${escapeHtml(item.category)}">Drill down</button>
      </div>
    </div>
  `).join("") : `<p class="empty">No budgets configured.</p>`;
}

function renderBudgetDrilldown() {
  $("#budgetDrilldown").innerHTML = state.selectedBudget ? `
    <h3>${escapeHtml(state.selectedBudget)} transactions</h3>
    ${state.budgetTransactions.slice(0, 6).map((item) => `
      <div class="mini-row">
        <span>${escapeHtml(item.occurredAt)} ${escapeHtml(item.canonicalMerchant || item.merchant)}</span>
        <strong>${money(item.amount)}</strong>
      </div>
    `).join("") || `<p class="empty">No transactions for this budget.</p>`}
  ` : "";
}

function renderRecurring(items) {
  $("#recurring").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.canonicalMerchant || item.merchant))} - ${money(item.averageAmount)}</strong>
      <p>${escapeHtml(item.category)} every ${item.cadenceDays} days. Next expected ${escapeHtml(item.nextExpected)}. Confidence ${item.confidenceScore || 0}/100.</p>
      <div class="subscription-actions">
        <select>
          ${["monitor", "keep", "cancel"].map((status) => `<option value="${status}" ${item.status === status ? "selected" : ""}>${status}</option>`).join("")}
        </select>
        <input value="${escapeHtml(item.note || "")}" placeholder="note">
        <button type="button" class="tiny" data-subscription="${escapeHtml(item.merchantKey)}" data-merchant="${escapeHtml(item.canonicalMerchant || item.merchant)}">Save</button>
      </div>
    </article>
  `).join("") : `<p class="empty">No recurring patterns detected yet.</p>`;
}

function renderAnomalies(items) {
  $("#anomalies").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.merchant))} - ${money(item.amount)}</strong>
      <p>${escapeHtml(item.reason)}</p>
      <p>Baseline ${money(item.baseline)} across ${item.explanation?.sampleSize || 0} comparable transactions. Threshold ${money(item.explanation?.threshold || 0)}.</p>
      ${(item.explanation?.comparableTransactions || []).map((match) => `
        <div class="mini-row">
          <span>${escapeHtml(match.occurredAt)} ${escapeHtml(mask(match.merchant))}</span>
          <strong>${money(match.amount)}</strong>
        </div>
      `).join("")}
    </article>
  `).join("") : `<p class="empty">No unusual expenses detected.</p>`;
}

function renderBillCalendar() {
  const items = state.data.billCalendar || [];
  $("#billCalendar").innerHTML = items.length ? items.slice(0, 10).map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(item.expectedDate)} - ${escapeHtml(mask(item.merchant))}</strong>
      <p>${money(item.expectedAmount)} in ${escapeHtml(item.category)}. Confidence ${escapeHtml(item.confidence)} (${item.confidenceScore || 0}/100). Status ${escapeHtml(item.status)}.</p>
    </article>
  `).join("") : `<p class="empty">No predicted bills yet.</p>`;
}

function renderNetWorth() {
  const netWorth = state.data.netWorth;
  if (!netWorth) return;
  $("#netWorth").innerHTML = `
    <article class="list-item">
      <strong>Net worth ${money(netWorth.netWorth)}</strong>
      <p>Assets ${money(netWorth.assets)} minus liabilities ${money(netWorth.liabilities)}.</p>
    </article>
    ${netWorth.items.slice(0, 6).map((item) => `
      <div class="mini-row">
        <span>${escapeHtml(mask(item.name))} (${escapeHtml(item.type)})</span>
        <strong>${money(item.value)}</strong>
      </div>
    `).join("")}
  `;
}

function renderImportQueue() {
  const batches = state.data?.importBatches || [];
  $("#importQueue").innerHTML = batches.length ? batches.map((batch) => `
    <article class="list-item">
      <strong>${escapeHtml(batch.preset)} - ${escapeHtml(batch.status)} - ${batch.rawCount} rows</strong>
      <p>${batch.transactions.filter((item) => item.duplicateStatus !== "new").length} possible duplicates.</p>
      ${batch.transactions.slice(0, 4).map((item) => `
        <div class="mini-row">
          <span>${escapeHtml(item.occurredAt)} ${escapeHtml(mask(item.merchant))} ${escapeHtml(item.duplicateStatus)}</span>
          <strong>${money(item.amount)}</strong>
        </div>
      `).join("")}
      ${batch.status === "staged" ? `<button type="button" class="tiny" data-batch="${escapeHtml(batch.id)}">Commit selected</button>` : ""}
    </article>
  `).join("") : `<p class="empty">No staged imports.</p>`;
}

function renderReconciliations() {
  const rows = state.data.reconciliations || [];
  $("#reconciliations").innerHTML = rows.length ? rows.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(mask(item.accountName))} - ${escapeHtml(item.status)}</strong>
      <p>Expected ${money(item.expectedBalance)}, statement ${money(item.statementBalance)}, variance ${money(item.variance)}.</p>
    </article>
  `).join("") : `<p class="empty">No reconciliations yet.</p>`;
}

function renderAuditTrail() {
  const rows = state.data.auditEvents || [];
  $("#auditTrail").innerHTML = rows.length ? rows.slice(0, 10).map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(item.action)}</strong>
      <p>${escapeHtml(item.entityType)} ${escapeHtml(item.entityId)} at ${new Date(item.createdAt).toLocaleString()}.</p>
    </article>
  `).join("") : `<p class="empty">No audit events yet.</p>`;
}

function renderForecast(item) {
  const cards = [
    ["Avg income", money(item.averageMonthlyIncome)],
    ["Avg expense", money(item.averageMonthlyExpense)],
    ["Projected savings", money(item.projectedSavings)],
    ["Runway", `${item.runwayMonths} months`]
  ];
  $("#forecast").innerHTML = cards.map(([label, value]) => `
    <div class="forecast-card">
      <span>${label}</span>
      <strong>${value}</strong>
    </div>
  `).join("");
}

function renderQueryResult(result) {
  $("#queryResult").innerHTML = `
    <article class="list-item">
      <strong>${escapeHtml(result.answer)}</strong>
      <p>${(result.matches || []).length} supporting item${(result.matches || []).length === 1 ? "" : "s"} returned.</p>
    </article>
    ${(result.matches || []).slice(0, 5).map((item) => `
      <div class="mini-row">
        <span>${escapeHtml(item.occurredAt || item.category || item.merchant || item.canonicalMerchant || item.name || "match")}</span>
        <strong>${money(item.amount || item.averageAmount || item.spent || item.projectedSavings || 0)}</strong>
      </div>
    `).join("")}
  `;
}

function renderSimulation(items) {
  $("#simulationResult").innerHTML = items.length ? items.map((item) => `
    <article class="list-item">
      <strong>${escapeHtml(item.name)} - ${item.monthsToGoal || "no"} months</strong>
      <p>${money(item.remaining)} remaining. Projected monthly savings ${money(item.projectedMonthlySavings)}. Estimated reduction ${money(item.estimatedReduction)}.</p>
    </article>
  `).join("") : `<p class="empty">No goals configured.</p>`;
}

function renderScenario(item) {
  $("#simulationResult").innerHTML = `
    <article class="list-item">
      <strong>Scenario monthly net ${money(item.scenarioMonthlyNet)}</strong>
      <p>Baseline ${money(item.baselineMonthlyNet)}. Monthly delta ${money(item.monthlyDelta)}. 3-month projected balance ${money(item.projectedBalance3Months)}.</p>
      <p>Cancelled recurring savings ${money(item.cancelledSavings)}. One-time expense ${money(item.oneTimeExpense)}.</p>
    </article>
    ${(item.changes || []).map((change) => `
      <div class="mini-row">
        <span>${escapeHtml(change.label)}</span>
        <strong>${money(change.amount)}</strong>
      </div>
    `).join("")}
  `;
}

function renderTransactions() {
  const query = $("#searchBox").value.trim().toLowerCase();
  const transactions = state.transactions.filter((item) => {
    if (!query) return true;
    return `${item.merchant} ${item.canonicalMerchant} ${item.description} ${item.category}`.toLowerCase().includes(query);
  });
  $("#transactions").innerHTML = transactions.map((item) => `
    <tr data-id="${escapeHtml(item.id)}">
      <td><input class="inline-input date" data-field="occurredAt" value="${escapeHtml(item.occurredAt)}"></td>
      <td>
        <input class="inline-input" data-field="merchant" value="${escapeHtml(item.merchant)}">
        <span class="muted">Canonical: ${escapeHtml(mask(item.canonicalMerchant || item.merchant))}</span>
        ${(item.splits || []).length ? `<span class="muted">Splits: ${item.splits.map((split) => `${escapeHtml(split.category)} ${money(split.amount)}`).join(", ")}</span>` : ""}
      </td>
      <td><input class="inline-input category" data-field="category" value="${escapeHtml(item.category)}"></td>
      <td><input class="inline-input" data-field="description" value="${escapeHtml(item.description)}"></td>
      <td class="right"><input class="inline-input amount" data-field="amount" value="${escapeHtml(item.amount)}"></td>
      <td>
        <div class="row-actions">
          <button type="button" class="tiny" data-action="save">Save</button>
          <button type="button" class="tiny danger" data-action="delete">Delete</button>
        </div>
      </td>
    </tr>
  `).join("");
}

function renderControlOutput(title, body, rows = []) {
  $("#controlOutput").innerHTML = `
    <article class="list-item">
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(body)}</p>
    </article>
    ${rows.slice(0, 8).map((item) => `
      <div class="mini-row">
        <span>${escapeHtml(mask(item.merchant || item.key || item.category || item.name || item.currentCategory || "item"))}</span>
        <strong>${money(item.amount || item.value || item.variance || 0)}</strong>
      </div>
    `).join("")}
  `;
}

function drawDonut(canvas, items) {
  const context = canvas.getContext("2d");
  clearCanvas(canvas);
  const total = items.reduce((sum, item) => sum + item.amount, 0) || 1;
  const colors = ["#0f766e", "#2563eb", "#b45309", "#b91c1c", "#7c3aed", "#15803d", "#db2777", "#475569"];
  let start = -Math.PI / 2;
  items.slice(0, 8).forEach((item, index) => {
    const angle = (item.amount / total) * Math.PI * 2;
    context.beginPath();
    context.moveTo(120, 120);
    context.arc(120, 120, 88, start, start + angle);
    context.closePath();
    context.fillStyle = colors[index % colors.length];
    context.fill();
    start += angle;
  });
  context.globalCompositeOperation = "destination-out";
  context.beginPath();
  context.arc(120, 120, 48, 0, Math.PI * 2);
  context.fill();
  context.globalCompositeOperation = "source-over";
  context.fillStyle = "#17202f";
  context.font = "700 14px system-ui";
  context.fillText("Spend", 102, 116);
  context.fillText(money(total).replace("INR ", ""), 86, 136);
}

function drawTrend(canvas, items) {
  const context = canvas.getContext("2d");
  clearCanvas(canvas);
  const max = Math.max(...items.flatMap((item) => [item.income, item.expense]), 1);
  const width = canvas.width;
  const height = canvas.height;
  const step = width / Math.max(items.length, 1);
  items.forEach((item, index) => {
    const x = index * step + 24;
    const incomeHeight = (item.income / max) * 150;
    const expenseHeight = (item.expense / max) * 150;
    context.fillStyle = "#15803d";
    context.fillRect(x, height - incomeHeight - 38, 18, incomeHeight);
    context.fillStyle = "#b91c1c";
    context.fillRect(x + 22, height - expenseHeight - 38, 18, expenseHeight);
    context.fillStyle = "#657085";
    context.font = "11px system-ui";
    context.fillText(item.month.slice(5), x, height - 12);
  });
}

function drawBudgetBurn(canvas, items) {
  const context = canvas.getContext("2d");
  clearCanvas(canvas);
  items.slice(0, 6).forEach((item, index) => {
    const y = 18 + index * 24;
    context.fillStyle = "#e9eef6";
    context.fillRect(120, y, 250, 12);
    context.fillStyle = item.status === "over" ? "#b91c1c" : item.status === "watch" ? "#b45309" : "#0f766e";
    context.fillRect(120, y, Math.min(250, (item.usage / 100) * 250), 12);
    context.fillStyle = "#17202f";
    context.font = "12px system-ui";
    context.fillText(mask(item.category), 8, y + 10);
  });
}

function drawNetWorth(canvas, items) {
  const context = canvas.getContext("2d");
  clearCanvas(canvas);
  if (!items.length) return;
  const max = Math.max(...items.map((item) => item.netWorth), 1);
  const min = Math.min(...items.map((item) => item.netWorth), 0);
  const range = Math.max(max - min, 1);
  context.strokeStyle = "#2563eb";
  context.lineWidth = 3;
  context.beginPath();
  items.forEach((item, index) => {
    const x = 24 + index * ((canvas.width - 48) / Math.max(items.length - 1, 1));
    const y = canvas.height - 30 - ((item.netWorth - min) / range) * (canvas.height - 58);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.stroke();
  context.fillStyle = "#657085";
  context.font = "11px system-ui";
  items.forEach((item, index) => {
    const x = 18 + index * ((canvas.width - 48) / Math.max(items.length - 1, 1));
    context.fillText(item.month.slice(5), x, canvas.height - 9);
  });
}

function clearCanvas(canvas) {
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
}

function mask(value) {
  if (!state.privacy) return String(value ?? "");
  const text = String(value ?? "");
  if (!text) return "";
  return text.split(/\s+/).map((part) => part ? `${part[0]}***` : "").join(" ");
}

function formPayload(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function mappingPayload(form) {
  const payload = formPayload(form);
  return {
    date: payload.date,
    account: payload.account,
    merchant: payload.merchant,
    description: payload.description,
    amount: payload.amount,
    debit: payload.debit,
    credit: payload.credit,
    currency: payload.currency,
    category: payload.category
  };
}

function setStatus(status) {
  $("#statusPill").textContent = status;
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("visible");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove("visible"), 2600);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
