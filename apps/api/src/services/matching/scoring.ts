import type {
  MatchComponentScores,
  MatchExplanation,
  ReportCategory,
} from "@lostloop/shared";

export const ALGORITHM_VERSION = "hybrid-v1";

export const DEFAULT_SIGNAL_WEIGHTS = {
  text: 0.45,
  image: 0.2,
  category: 0.15,
  attribute: 0.1,
  geo: 0.05,
  temporal: 0.05,
} as const;

export interface CandidateScoringInput {
  lost: {
    category: ReportCategory;
    itemBrand: string | null;
    itemColor: string | null;
    incidentDate: string;
    locationDescription: string;
  };
  found: {
    category: ReportCategory;
    itemBrand: string | null;
    itemColor: string | null;
    incidentDate: string;
    locationDescription: string;
  };
  textSimilarity: number | null;
  imageSimilarity: number | null;
  distanceMeters: number | null;
}

export interface ScoredCandidate {
  scores: MatchComponentScores;
  relevanceScore: number;
  explanations: MatchExplanation[];
  missingSignals: string[];
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, Math.round(val * 1000) / 1000));
}

function normalizeAttr(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value.trim().toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

function computeCategoryScore(a: ReportCategory, b: ReportCategory): number {
  if (a === b) return 1.0;
  if (a === "OTHER" || b === "OTHER") return 0.4;
  return 0.0;
}

function computeTemporalScore(dateA: string, dateB: string): { score: number; diffDays: number } {
  const msA = new Date(`${dateA.slice(0, 10)}T00:00:00.000Z`).getTime();
  const msB = new Date(`${dateB.slice(0, 10)}T00:00:00.000Z`).getTime();
  if (Number.isNaN(msA) || Number.isNaN(msB)) {
    return { score: 0.5, diffDays: 0 };
  }
  const diffDays = Math.abs(msA - msB) / (1000 * 60 * 60 * 24);
  if (diffDays <= 1) return { score: 1.0, diffDays };
  if (diffDays <= 3) return { score: 0.85, diffDays };
  if (diffDays <= 7) return { score: 0.65, diffDays };
  if (diffDays <= 14) return { score: 0.45, diffDays };
  if (diffDays <= 30) return { score: 0.25, diffDays };
  return { score: 0.1, diffDays };
}

export function scoreMatchCandidate(input: CandidateScoringInput): ScoredCandidate {
  const textScore = input.textSimilarity !== null ? clamp01(input.textSimilarity) : null;
  const imageScore = input.imageSimilarity !== null ? clamp01(input.imageSimilarity) : null;
  const categoryScore = computeCategoryScore(input.lost.category, input.found.category);
  const { score: temporalScore, diffDays } = computeTemporalScore(
    input.lost.incidentDate,
    input.found.incidentDate,
  );

  // Attribute comparison (brand & color)
  const lostBrand = normalizeAttr(input.lost.itemBrand);
  const foundBrand = normalizeAttr(input.found.itemBrand);
  const lostColor = normalizeAttr(input.lost.itemColor);
  const foundColor = normalizeAttr(input.found.itemColor);

  let attrMatches = 0;
  let attrComparable = 0;
  let contradictions = 0;

  if (lostBrand && foundBrand) {
    attrComparable += 1;
    if (lostBrand === foundBrand || lostBrand.includes(foundBrand) || foundBrand.includes(lostBrand)) {
      attrMatches += 1;
    } else {
      contradictions += 1;
    }
  }
  if (lostColor && foundColor) {
    attrComparable += 1;
    if (lostColor === foundColor || lostColor.includes(foundColor) || foundColor.includes(lostColor)) {
      attrMatches += 1;
    } else {
      contradictions += 1;
    }
  }

  const attributeScore = attrComparable > 0 ? clamp01(attrMatches / attrComparable) : null;

  // Geographic compatibility from PostGIS ST_Distance (meters)
  let geoScore: number | null = null;
  if (input.distanceMeters !== null && Number.isFinite(input.distanceMeters)) {
    const km = Math.max(0, input.distanceMeters) / 1000;
    geoScore = clamp01(Math.exp(-km / 2.0));
  }

  // Re-normalize weights across available signals only
  const activeSignals: Array<{
    key: "text" | "image" | "category" | "attribute" | "geo" | "temporal";
    score: number;
    weight: number;
  }> = [
    { key: "category", score: categoryScore, weight: DEFAULT_SIGNAL_WEIGHTS.category },
    { key: "temporal", score: temporalScore, weight: DEFAULT_SIGNAL_WEIGHTS.temporal },
  ];

  const missingSignals: string[] = [];
  if (textScore !== null) {
    activeSignals.push({ key: "text", score: textScore, weight: DEFAULT_SIGNAL_WEIGHTS.text });
  } else {
    missingSignals.push("text_similarity");
  }
  if (imageScore !== null) {
    activeSignals.push({ key: "image", score: imageScore, weight: DEFAULT_SIGNAL_WEIGHTS.image });
  } else {
    missingSignals.push("image_comparison");
  }

  if (attributeScore !== null) {
    activeSignals.push({
      key: "attribute",
      score: attributeScore,
      weight: DEFAULT_SIGNAL_WEIGHTS.attribute,
    });
  } else {
    missingSignals.push("comparable_brand_or_color");
  }

  if (geoScore !== null) {
    activeSignals.push({ key: "geo", score: geoScore, weight: DEFAULT_SIGNAL_WEIGHTS.geo });
  } else {
    missingSignals.push("location_coordinates");
  }

  const totalWeight = activeSignals.reduce((acc, s) => acc + s.weight, 0);
  const weightedSum = activeSignals.reduce((acc, s) => acc + s.score * s.weight, 0);
  const contradictionPenalty = contradictions * 0.12;
  const relevanceScore = clamp01(weightedSum / totalWeight - contradictionPenalty);

  // Build explainable reasons
  const explanations: MatchExplanation[] = [];

  if (textScore !== null && textScore >= 0.45) {
    explanations.push({
      signal: "text",
      reason: "Item titles and descriptions share strong semantic similarity.",
      contribution: clamp01((textScore * DEFAULT_SIGNAL_WEIGHTS.text) / totalWeight),
    });
  }

  if (categoryScore === 1.0) {
    explanations.push({
      signal: "category",
      reason: `Both reports belong to the ${input.lost.category.toLowerCase().replace("_", " ")} category.`,
      contribution: clamp01((categoryScore * DEFAULT_SIGNAL_WEIGHTS.category) / totalWeight),
    });
  }

  if (imageScore !== null && imageScore >= 0.6) {
    explanations.push({
      signal: "image",
      reason: "Uploaded item photographs show strong visual similarity.",
      contribution: clamp01((imageScore * DEFAULT_SIGNAL_WEIGHTS.image) / totalWeight),
    });
  }

  if (attributeScore !== null && attrMatches > 0) {
    explanations.push({
      signal: "attribute",
      reason: "Reported brand or color attributes align.",
      contribution: clamp01((attributeScore * DEFAULT_SIGNAL_WEIGHTS.attribute) / totalWeight),
    });
  } else if (contradictions > 0) {
    explanations.push({
      signal: "attribute",
      reason: "Reported brand or color differs between the two reports (score penalized).",
      contribution: 0,
    });
  }

  if (geoScore !== null && geoScore >= 0.5) {
    explanations.push({
      signal: "geo",
      reason: "Approximate reported locations are geographically close.",
      contribution: clamp01((geoScore * DEFAULT_SIGNAL_WEIGHTS.geo) / totalWeight),
    });
  }

  if (temporalScore >= 0.65) {
    explanations.push({
      signal: "temporal",
      reason:
        diffDays <= 1
          ? "Incident dates are within 1 day of each other."
          : `Incident dates are within ${Math.round(diffDays)} days of each other.`,
      contribution: clamp01((temporalScore * DEFAULT_SIGNAL_WEIGHTS.temporal) / totalWeight),
    });
  }

  return {
    scores: {
      textScore: textScore ?? 0,
      imageScore,
      categoryScore,
      attributeScore,
      geoScore,
      temporalScore,
    },
    relevanceScore,
    explanations,
    missingSignals,
  };
}
