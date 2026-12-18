import { describe, expect, it } from "vitest";
import { BRAND } from "./constants.js";

describe("@lostloop/shared constants", () => {
  it("exposes expected brand identity", () => {
    expect(BRAND.name).toBe("LostLoop");
    expect(BRAND.tagline).toBe("Find what was lost. Return what was found.");
    expect(BRAND.apiVersion).toBe("v1");
  });
});
