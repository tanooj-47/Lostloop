import { describe, expect, it } from "vitest";
import { scoreMatchCandidate } from "./scoring.js";

describe("Hybrid Matching Scoring Engine", () => {
  it("ranks matching wallet with aligned attributes and dates highly", () => {
    const result = scoreMatchCandidate({
      lost: {
        category: "WALLET_BAG",
        itemBrand: "Bellroy",
        itemColor: "Black",
        incidentDate: "2026-12-16",
        locationDescription: "Main Library",
      },
      found: {
        category: "WALLET_BAG",
        itemBrand: "Bellroy",
        itemColor: "Black",
        incidentDate: "2026-12-16",
        locationDescription: "Main Library",
      },
      textSimilarity: 0.9,
      imageSimilarity: 0.85,
      distanceMeters: 150,
    });

    expect(result.relevanceScore).toBeGreaterThan(0.85);
    expect(result.missingSignals).toEqual([]);
    expect(result.explanations.some((e) => e.signal === "text")).toBe(true);
    expect(result.explanations.some((e) => e.signal === "image")).toBe(true);
  });

  it("penalizes contradictory brand/color attributes", () => {
    const aligned = scoreMatchCandidate({
      lost: {
        category: "ELECTRONICS",
        itemBrand: "Apple",
        itemColor: "Silver",
        incidentDate: "2026-12-16",
        locationDescription: "Lab",
      },
      found: {
        category: "ELECTRONICS",
        itemBrand: "Apple",
        itemColor: "Silver",
        incidentDate: "2026-12-16",
        locationDescription: "Lab",
      },
      textSimilarity: 0.8,
      imageSimilarity: null,
      distanceMeters: null,
    });

    const contradictory = scoreMatchCandidate({
      lost: {
        category: "ELECTRONICS",
        itemBrand: "Apple",
        itemColor: "Silver",
        incidentDate: "2026-12-16",
        locationDescription: "Lab",
      },
      found: {
        category: "ELECTRONICS",
        itemBrand: "Samsung",
        itemColor: "Red",
        incidentDate: "2026-12-16",
        locationDescription: "Lab",
      },
      textSimilarity: 0.8,
      imageSimilarity: null,
      distanceMeters: null,
    });

    expect(contradictory.relevanceScore).toBeLessThan(aligned.relevanceScore - 0.2);
    expect(
      contradictory.explanations.some((e) => e.reason.includes("penalized")),
    ).toBe(true);
  });

  it("re-normalizes weights cleanly when image, coordinates, and attributes are missing", () => {
    const result = scoreMatchCandidate({
      lost: {
        category: "KEYS",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-16",
        locationDescription: "Cafeteria",
      },
      found: {
        category: "KEYS",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-17",
        locationDescription: "Cafeteria",
      },
      textSimilarity: 0.85,
      imageSimilarity: null,
      distanceMeters: null,
    });

    expect(result.relevanceScore).toBeGreaterThan(0.8);
    expect(result.missingSignals).toEqual([
      "image_comparison",
      "comparable_brand_or_color",
      "location_coordinates",
    ]);
  });

  it("distinguishes IMAGE_ONLY with textSimilarity=null (missing) from measured textSimilarity=0", () => {
    const baseLost = {
      category: "WALLET_BAG" as const,
      itemBrand: null,
      itemColor: "Black",
      incidentDate: "2026-12-18",
      locationDescription: "Library",
    };
    const baseFound = {
      category: "WALLET_BAG" as const,
      itemBrand: null,
      itemColor: "Black",
      incidentDate: "2026-12-18",
      locationDescription: "South Gate",
    };

    // Case A: textSimilarity = null (text embedding unavailable)
    const missingText = scoreMatchCandidate({
      lost: baseLost,
      found: baseFound,
      textSimilarity: null,
      imageSimilarity: 1.0,
      distanceMeters: null,
    });
    expect(missingText.missingSignals).toContain("text_similarity");
    expect(missingText.scores.textScore).toBe(0);
    // Active weights: image(0.20) + category(0.15) + attr(0.10) + temporal(0.05) = 0.50 -> 0.50 / 0.50 = 1.0
    expect(missingText.relevanceScore).toBe(1);

    // Case B: textSimilarity = 0 (measured orthogonal text vectors)
    const zeroText = scoreMatchCandidate({
      lost: baseLost,
      found: baseFound,
      textSimilarity: 0,
      imageSimilarity: 1.0,
      distanceMeters: null,
    });
    expect(zeroText.missingSignals).not.toContain("text_similarity");
    expect(zeroText.scores.textScore).toBe(0);
    // Active weights: text(0.45) + image(0.20) + category(0.15) + attr(0.10) + temporal(0.05) = 0.95 -> 0.50 / 0.95 = 0.526
    expect(zeroText.relevanceScore).toBeCloseTo(0.526, 3);
  });

  it("handles OTHER category fallback and incompatible categories accurately", () => {
    const withOther = scoreMatchCandidate({
      lost: {
        category: "OTHER",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Gym",
      },
      found: {
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Gym",
      },
      textSimilarity: 0.7,
      imageSimilarity: null,
      distanceMeters: null,
    });
    expect(withOther.scores.categoryScore).toBe(0.4);

    const mismatch = scoreMatchCandidate({
      lost: {
        category: "KEYS",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Gym",
      },
      found: {
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Gym",
      },
      textSimilarity: 0.7,
      imageSimilarity: null,
      distanceMeters: null,
    });
    expect(mismatch.scores.categoryScore).toBe(0);
    expect(mismatch.relevanceScore).toBeLessThan(withOther.relevanceScore);
  });

  it("re-normalizes safely when multiple signals (text, image, attributes, geo) are all missing", () => {
    const result = scoreMatchCandidate({
      lost: {
        category: "BOOKS",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Library",
      },
      found: {
        category: "BOOKS",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Library",
      },
      textSimilarity: null,
      imageSimilarity: null,
      distanceMeters: null,
    });
    expect(result.missingSignals).toEqual([
      "text_similarity",
      "image_comparison",
      "comparable_brand_or_color",
      "location_coordinates",
    ]);
    // Only category(0.15) + temporal(0.05) active -> (1*0.15 + 1*0.05)/0.20 = 1.0
    expect(result.relevanceScore).toBe(1);
    expect(result.explanations.some((e) => e.signal === "category")).toBe(true);
    expect(result.explanations.some((e) => e.signal === "temporal")).toBe(true);
  });
});
