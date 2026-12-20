import { describe, expect, it } from "vitest";
import { assertMonotonicRecalls, computeRecallAtK } from "./metrics.js";

describe("Retrieval Benchmark Recall@K Metric Integrity", () => {
  it("computes monotonic Recall@10 <= Recall@25 <= Recall@50 using a fixed ground-truth denominator", () => {
    const groundTruth = Array.from({ length: 10 }, (_, i) => `gt-${i}`);
    // Suppose approx finds 4 gt items in top-10, 3 more in 11..25, 2 more in 26..50
    const retrieved = [
      ...groundTruth.slice(0, 4),
      ...Array.from({ length: 6 }, (_, i) => `noise-a-${i}`),
      ...groundTruth.slice(4, 7),
      ...Array.from({ length: 12 }, (_, i) => `noise-b-${i}`),
      ...groundTruth.slice(7, 9),
      ...Array.from({ length: 23 }, (_, i) => `noise-c-${i}`),
    ];

    const r10 = computeRecallAtK(retrieved, groundTruth, 10);
    const r25 = computeRecallAtK(retrieved, groundTruth, 25);
    const r50 = computeRecallAtK(retrieved, groundTruth, 50);

    expect(r10).toBe(0.4);
    expect(r25).toBe(0.7);
    expect(r50).toBe(0.9);
    expect(() => assertMonotonicRecalls(r10, r25, r50)).not.toThrow();
  });

  it("rejects empty ground-truth sets and non-monotonic Recall@K values", () => {
    expect(() => computeRecallAtK(["a", "b"], [], 10)).toThrow(/Ground-truth set/);
    expect(() => computeRecallAtK(["a", "b"], ["a"], 0)).toThrow(/positive integer/);
    expect(() => assertMonotonicRecalls(0.465, 0.336, 0.226)).toThrow(/Non-monotonic/);
    expect(() => assertMonotonicRecalls(0.2, 1.2, 1.0)).toThrow(/out of \[0, 1\]/);
  });
});
