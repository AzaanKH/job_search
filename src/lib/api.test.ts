import { describe, expect, it } from "vitest";
import { parseRequiredBoolean, parseSearchProfileInput } from "./api";

describe("API validation", () => {
  it("rejects string booleans", () => {
    expect(() => parseRequiredBoolean("false", "active")).toThrow("active must be a boolean");
  });

  it("parses a valid search profile", () => {
    const profile = parseSearchProfileInput({
      name: "Seattle",
      enabled: true,
      priority: 1,
      queries: ["software engineer"],
      locations: ["Seattle, WA"],
      negativeKeywords: ["senior"],
      sourceTypes: ["adzuna", "unknown"],
      maximumAgeHours: 72,
      minimumScore: 12,
      remoteOnly: false,
    });
    expect(profile.sourceTypes).toEqual(["adzuna"]);
    expect(profile.queries).toEqual(["software engineer"]);
  });
});
