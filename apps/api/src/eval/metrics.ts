export function computeRecallAtK(
  retrievedIds: readonly string[],
  groundTruthIds: readonly string[],
  k: number,
): number {
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`k must be a positive integer, got ${k}`);
  }
  if (groundTruthIds.length === 0) {
    throw new Error("Ground-truth set must not be empty when computing Recall@K");
  }

  const groundTruthSet = new Set(groundTruthIds);
  const topK = new Set(retrievedIds.slice(0, k));
  let hits = 0;
  for (const id of groundTruthSet) {
    if (topK.has(id)) {
      hits += 1;
    }
  }
  return hits / groundTruthSet.size;
}

export function assertMonotonicRecalls(
  recallAt10: number,
  recallAt25: number,
  recallAt50: number,
): void {
  for (const [label, val] of [
    ["Recall@10", recallAt10],
    ["Recall@25", recallAt25],
    ["Recall@50", recallAt50],
  ] as const) {
    if (!Number.isFinite(val) || val < 0 || val > 1) {
      throw new Error(`${label} out of [0, 1] bounds: ${val}`);
    }
  }
  if (recallAt10 > recallAt25 + 1e-9 || recallAt25 > recallAt50 + 1e-9) {
    throw new Error(
      `Non-monotonic Recall@K detected: R@10=${recallAt10}, R@25=${recallAt25}, R@50=${recallAt50}`,
    );
  }
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx]!.toFixed(2));
}
