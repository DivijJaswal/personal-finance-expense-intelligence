#!/usr/bin/env node
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceStore, ValidationError } from "../core/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const publicDir = path.join(repoRoot, "public");
const dataDir = path.join(repoRoot, "data");

export async function createApp({
  store = null,
  dbPath = process.env.FINANCE_DB || path.join(dataDir, "finance.sqlite")
} = {}) {
  await mkdir(dataDir, { recursive: true });
  let activeProfile = "default";
  let financeStore = store ?? await new FinanceStore({ dbPath }).init();

  async function openProfile(profileName) {
    if (store) throw new ValidationError("Profile switching is disabled for injected test stores");
    const cleanName = sanitizeProfile(profileName || "default");
    const nextPath = cleanName === "default" ? dbPath : path.join(dataDir, "profiles", `${cleanName}.sqlite`);
    await mkdir(path.dirname(nextPath), { recursive: true });
    financeStore.close();
    financeStore = await new FinanceStore({ dbPath: nextPath }).init();
    activeProfile = cleanName;
    return { activeProfile, dbPath: path.relative(repoRoot, financeStore.dbPath) };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
      const route = routeParts(url.pathname);

      if (req.method === "GET" && url.pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "personal-finance-expense-intelligence",
          profile: activeProfile,
          dbPath: path.relative(repoRoot, financeStore.dbPath)
        });
      }

      if (req.method === "GET" && url.pathname === "/api/profiles") {
        return sendJson(res, 200, {
          activeProfile,
          profiles: await listProfiles(dbPath)
        });
      }

      if (req.method === "POST" && url.pathname === "/api/profiles") {
        const body = await readJson(req);
        const profile = await openProfile(body.name || "default");
        return sendJson(res, 201, {
          ...profile,
          profiles: await listProfiles(dbPath),
          state: financeStore.getState()
        });
      }

      if (req.method === "POST" && url.pathname === "/api/profiles/switch") {
        const body = await readJson(req);
        const profile = await openProfile(body.name || "default");
        return sendJson(res, 200, {
          ...profile,
          profiles: await listProfiles(dbPath),
          state: financeStore.getState()
        });
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        return sendJson(res, 200, financeStore.getState());
      }

      if (req.method === "GET" && url.pathname === "/api/transactions") {
        return sendJson(res, 200, {
          transactions: financeStore.listTransactions({
            limit: Number(url.searchParams.get("limit") || 250),
            category: url.searchParams.get("category") || "",
            q: url.searchParams.get("q") || ""
          })
        });
      }

      if (req.method === "POST" && url.pathname === "/api/transactions") {
        const transaction = financeStore.addTransaction(await readJson(req));
        return sendJson(res, transaction.duplicate ? 200 : 201, {
          transaction,
          state: financeStore.getState()
        });
      }

      if (route[0] === "api" && route[1] === "transactions" && route[2]) {
        if (req.method === "PATCH") {
          const result = financeStore.updateTransaction(route[2], await readJson(req));
          return sendJson(res, 200, {
            ...result,
            state: financeStore.getState()
          });
        }

        if (req.method === "DELETE") {
          const transaction = financeStore.deleteTransaction(route[2]);
          return sendJson(res, 200, {
            transaction,
            state: financeStore.getState()
          });
        }

        if (req.method === "POST" && route[3] === "splits") {
          const transaction = financeStore.setTransactionSplits(route[2], (await readJson(req)).splits || []);
          return sendJson(res, 200, {
            transaction,
            state: financeStore.getState()
          });
        }

        if (req.method === "POST" && route[3] === "attachments") {
          const attachment = financeStore.addAttachment({
            transactionId: route[2],
            ...await readJson(req)
          });
          return sendJson(res, 201, {
            attachment,
            state: financeStore.getState()
          });
        }
      }

      if (req.method === "POST" && url.pathname === "/api/import/csv") {
        const body = await readJson(req);
        const result = financeStore.importCsv(body.csv || "", {
          preset: body.preset || "generic",
          mappingId: body.mappingId || ""
        });
        return sendJson(res, 201, {
          ...result,
          state: financeStore.getState()
        });
      }

      if (req.method === "POST" && url.pathname === "/api/import/stage") {
        const body = await readJson(req);
        const batch = financeStore.stageImportCsv(body.csv || "", {
          preset: body.preset || "generic",
          mappingId: body.mappingId || ""
        });
        return sendJson(res, 201, { batch, state: financeStore.getState() });
      }

      if (req.method === "GET" && url.pathname === "/api/import/mappings") {
        return sendJson(res, 200, { mappings: financeStore.listCustomImportMappings() });
      }

      if (req.method === "POST" && url.pathname === "/api/import/mappings") {
        const mapping = financeStore.upsertImportMapping(await readJson(req));
        return sendJson(res, 201, { mapping, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/import/mappings/preview") {
        return sendJson(res, 200, financeStore.previewImportMapping(await readJson(req)));
      }

      if (route[0] === "api" && route[1] === "import" && route[2] === "batches" && route[3]) {
        if (req.method === "POST" && route[4] === "commit") {
          const result = financeStore.commitImportBatch(route[3], await readJson(req));
          return sendJson(res, 200, { ...result, state: financeStore.getState() });
        }
      }

      if (req.method === "POST" && url.pathname === "/api/budgets") {
        const budget = financeStore.upsertBudget(await readJson(req));
        return sendJson(res, 201, { budget, state: financeStore.getState() });
      }

      if (route[0] === "api" && route[1] === "budgets" && route[2] && route[3] === "transactions" && req.method === "GET") {
        return sendJson(res, 200, {
          category: route[2],
          transactions: financeStore.getBudgetTransactions(route[2])
        });
      }

      if (req.method === "POST" && url.pathname === "/api/goals") {
        const goal = financeStore.upsertGoal(await readJson(req));
        return sendJson(res, 201, { goal, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/rules") {
        const rule = financeStore.upsertRule(await readJson(req));
        return sendJson(res, 201, { rule, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/rules/preview") {
        return sendJson(res, 200, financeStore.previewRule(await readJson(req)));
      }

      if (route[0] === "api" && route[1] === "rules" && route[2] && route[3] === "versions" && req.method === "GET") {
        return sendJson(res, 200, {
          versions: financeStore.listRuleVersions({
            ruleId: route[2],
            limit: Number(url.searchParams.get("limit") || 20)
          })
        });
      }

      if (req.method === "POST" && url.pathname === "/api/net-worth/items") {
        const item = financeStore.upsertNetWorthItem(await readJson(req));
        return sendJson(res, 201, { item, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/net-worth/snapshots") {
        const snapshot = financeStore.upsertNetWorthSnapshot(await readJson(req));
        return sendJson(res, 201, { snapshot, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/reconciliation") {
        const reconciliation = financeStore.reconcileAccount(await readJson(req));
        return sendJson(res, 201, { reconciliation, state: financeStore.getState() });
      }

      if (req.method === "POST" && url.pathname === "/api/ml/categorize") {
        return sendJson(res, 200, financeStore.predictCategory(await readJson(req)));
      }

      if (req.method === "GET" && url.pathname === "/api/audit") {
        return sendJson(res, 200, {
          events: financeStore.listAuditEvents({ limit: Number(url.searchParams.get("limit") || 50) })
        });
      }

      if (req.method === "POST" && url.pathname === "/api/subscriptions") {
        const preference = financeStore.updateSubscriptionPreference(await readJson(req));
        return sendJson(res, 200, { preference, state: financeStore.getState() });
      }

      if (route[0] === "api" && route[1] === "category-conflicts" && route[2] && route[3] === "resolve" && req.method === "POST") {
        const result = financeStore.resolveCategoryConflict(route[2], await readJson(req));
        return sendJson(res, 200, { ...result, state: financeStore.getState() });
      }

      if (req.method === "GET" && url.pathname === "/api/attachments") {
        return sendJson(res, 200, {
          attachments: financeStore.listAttachments({
            transactionId: url.searchParams.get("transactionId") || "",
            limit: Number(url.searchParams.get("limit") || 50)
          })
        });
      }

      if (req.method === "GET" && url.pathname === "/api/saved-views") {
        return sendJson(res, 200, { views: financeStore.listSavedViews() });
      }

      if (req.method === "POST" && url.pathname === "/api/saved-views") {
        const view = financeStore.upsertSavedView(await readJson(req));
        return sendJson(res, 201, { view, state: financeStore.getState() });
      }

      if (route[0] === "api" && route[1] === "saved-views" && route[2] && route[3] === "results" && req.method === "GET") {
        return sendJson(res, 200, financeStore.getSavedViewResults(route[2]));
      }

      if (req.method === "POST" && url.pathname === "/api/query") {
        return sendJson(res, 200, financeStore.answerQuery((await readJson(req)).query || ""));
      }

      if (req.method === "POST" && url.pathname === "/api/simulate/goal") {
        return sendJson(res, 200, financeStore.simulateGoal(await readJson(req)));
      }

      if (req.method === "POST" && url.pathname === "/api/scenario/plan") {
        return sendJson(res, 200, financeStore.planScenario(await readJson(req)));
      }

      if (req.method === "GET" && url.pathname === "/api/reports/monthly") {
        return sendJson(res, 200, financeStore.generateMonthlyReport({
          month: url.searchParams.get("month") || undefined
        }));
      }

      if (req.method === "POST" && url.pathname === "/api/demo/seed") {
        return sendJson(res, 201, financeStore.seedDemo());
      }

      if (req.method === "GET" && url.pathname === "/api/export") {
        return sendJson(res, 200, financeStore.exportSnapshot());
      }

      if (req.method === "GET" && url.pathname === "/metrics") {
        return sendText(res, 200, financeStore.getPrometheusMetrics(), "text/plain; version=0.0.4; charset=utf-8");
      }

      if (req.method === "GET") {
        return serveStatic(url.pathname, res);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const status = error.statusCode || (error instanceof ValidationError ? 400 : 500);
      return sendJson(res, status, {
        error: status >= 500 ? "Internal server error" : error.message,
        detail: process.env.NODE_ENV === "test" ? error.stack : undefined
      });
    }
  });

  Object.defineProperty(server, "financeStore", {
    get() {
      return financeStore;
    }
  });
  return server;
}

async function listProfiles(defaultDbPath) {
  const profiles = [{ name: "default", dbPath: path.relative(repoRoot, defaultDbPath) }];
  const profileDir = path.join(dataDir, "profiles");
  try {
    const entries = await readdir(profileDir);
    for (const entry of entries.filter((item) => item.endsWith(".sqlite")).sort()) {
      profiles.push({
        name: entry.replace(/\.sqlite$/, ""),
        dbPath: path.relative(repoRoot, path.join(profileDir, entry))
      });
    }
  } catch {
    // No profiles directory yet.
  }
  return profiles;
}

function sanitizeProfile(value) {
  const clean = String(value || "default").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
  return clean || "default";
}

function serveStatic(requestPath, res) {
  const normalized = requestPath === "/" ? "/index.html" : requestPath;
  const requested = path.normalize(normalized).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, requested);
  if (!filePath.startsWith(publicDir) || !existsSync(filePath)) {
    return sendJson(res, 404, { error: "Not found" });
  }

  res.writeHead(200, { "content-type": contentType(filePath) });
  createReadStream(filePath).pipe(res);
}

function contentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function routeParts(pathname) {
  return pathname.split("/").filter(Boolean).map(decodeURIComponent);
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (!body.trim()) return {};
  return JSON.parse(body);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload, null, 2));
}

function sendText(res, status, payload, contentTypeHeader) {
  res.writeHead(status, { "content-type": contentTypeHeader });
  res.end(payload);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4200);
  const host = process.env.HOST || "127.0.0.1";
  const server = await createApp();
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`personal-finance-expense-intelligence listening on http://${address.address}:${address.port}`);
  });
}
