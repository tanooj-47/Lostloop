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
});
