import { canonicalizeMerchant } from "./merchant.mjs";

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "paid", "payment", "order", "monthly", "weekly",
  "transaction", "purchase", "bill", "auto", "pay"
]);

export function trainCategoryClassifier(transactions) {
  const model = {
    categories: new Map(),
    vocabulary: new Set(),
    totalDocs: 0
  };

  for (const transaction of transactions) {
    if (!transaction.category || transaction.category === "Uncategorized") continue;
    const tokens = tokenizeTransaction(transaction);
    if (tokens.length === 0) continue;
    if (!model.categories.has(transaction.category)) {
      model.categories.set(transaction.category, { docCount: 0, tokenCounts: new Map(), totalTokens: 0 });
    }
    const category = model.categories.get(transaction.category);
    category.docCount += 1;
    model.totalDocs += 1;
    for (const token of tokens) {
      model.vocabulary.add(token);
      category.tokenCounts.set(token, (category.tokenCounts.get(token) || 0) + 1);
      category.totalTokens += 1;
    }
  }

  return model;
}

export function predictCategory(input, model) {
  const tokens = tokenizeTransaction(input);
  if (!model || model.totalDocs === 0 || tokens.length === 0) {
    return { category: "Uncategorized", confidence: 0, scores: [] };
  }

  const vocabularySize = Math.max(model.vocabulary.size, 1);
  const scores = [];
  for (const [categoryName, category] of model.categories.entries()) {
    let logScore = Math.log(category.docCount / model.totalDocs);
    for (const token of tokens) {
      const tokenCount = category.tokenCounts.get(token) || 0;
      logScore += Math.log((tokenCount + 1) / (category.totalTokens + vocabularySize));
    }
    scores.push({ category: categoryName, logScore });
  }

  scores.sort((a, b) => b.logScore - a.logScore);
  const max = scores[0]?.logScore ?? 0;
  const expScores = scores.map((item) => ({ ...item, exp: Math.exp(item.logScore - max) }));
  const total = expScores.reduce((sum, item) => sum + item.exp, 0) || 1;
  const normalized = expScores.map((item) => ({
    category: item.category,
    confidence: Math.round((item.exp / total) * 10000) / 10000
  }));

  return {
    category: normalized[0]?.category || "Uncategorized",
    confidence: normalized[0]?.confidence || 0,
    scores: normalized.slice(0, 5)
  };
}

export function tokenizeTransaction(input) {
  const text = [
    input.canonicalMerchant || canonicalizeMerchant(input.merchant || ""),
    input.merchant || "",
    input.description || ""
  ].join(" ").toLowerCase();

  return text
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}
