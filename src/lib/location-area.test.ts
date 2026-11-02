import { describe, expect, it } from "vitest";
import { countLocationAreas, inLocationArea, locationAreasOf, parseLocationArea } from "./location-area";

describe("location areas", () => {
  it.each([
    ["Seattle, WA"],
    ["US-WA-Bellevue"],
    ["Redmond, WA, USA"],
    ["Seattle (hybrid)"],
    ["Remote Home Office - Greater Seattle"],
    ["San Francisco, CA | New York City, NY | Seattle, WA"],
    ["San Francisco, Seattle, New York"],
    ["Seattle / San Francisco"],
  ])("puts %j in the Seattle area", (location) => {
    expect(locationAreasOf([location])).toEqual({ seattle: true, washington: true });
  });

  it("counts the rest of Washington State but not other Washingtons or Bellevues", () => {
    expect(locationAreasOf(["Spokane, WA"])).toEqual({ seattle: false, washington: true });
    expect(locationAreasOf(["Vancouver, WA"])).toEqual({ seattle: false, washington: true });
    expect(locationAreasOf(["Washington, USA"])).toEqual({ seattle: false, washington: true });
    expect(locationAreasOf(["Washington, DC"])).toEqual({ seattle: false, washington: false });
    expect(locationAreasOf(["Bellevue, NE"])).toEqual({ seattle: false, washington: false });
    expect(locationAreasOf(["Everett, MA"])).toEqual({ seattle: false, washington: false });
    expect(locationAreasOf(["Remote - US"])).toEqual({ seattle: false, washington: false });
  });

  it("matches a posting when any of its locations is in the area", () => {
    expect(inLocationArea(["Austin, TX", "Kirkland, WA"], "seattle")).toBe(true);
    expect(inLocationArea(["Austin, TX"], "washington")).toBe(false);
    expect(inLocationArea(["Austin, TX"], "all")).toBe(true);
  });

  it("counts roles per area", () => {
    expect(countLocationAreas([["Seattle, WA"], ["Spokane, WA"], ["Austin, TX"]])).toEqual({
      all: 3,
      washington: 2,
      seattle: 1,
    });
  });

  it("parses the query value", () => {
    expect(parseLocationArea(null)).toBe("all");
    expect(parseLocationArea("seattle")).toBe("seattle");
    expect(() => parseLocationArea("mars")).toThrow("Invalid location area");
  });
});
