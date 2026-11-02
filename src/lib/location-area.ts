// Home-area filter for review: Seattle area (Bellevue, Redmond, ...) and the
// rest of Washington State. Board location strings are messy, so a posting
// is split into its listed places and each one is checked by structured
// region (normalizeLocation) and by Seattle-area city names, which catch
// strings like "San Francisco, Seattle, New York" or "Remote - Greater Seattle".

import { normalizeLocation } from "@/lib/locations";

export type LocationArea = "all" | "washington" | "seattle";

export const LOCATION_AREAS: LocationArea[] = ["all", "washington", "seattle"];

export type LocationAreaCounts = Record<LocationArea, number>;

const SEATTLE_AREA = [
  "seattle",
  "bellevue",
  "redmond",
  "kirkland",
  "bothell",
  "issaquah",
  "renton",
  "tukwila",
  "kent",
  "everett",
  "lynnwood",
  "sammamish",
  "woodinville",
  "mercer island",
  "shoreline",
  "king county",
  "puget sound",
];

// A city name counts unless a different state follows it ("Bellevue, NE",
// "Everett, MA").
const SEATTLE_AREA_PATTERN = new RegExp(
  String.raw`\b(?:${SEATTLE_AREA.join("|")})\b(?!,\s*(?!wa\b|washington\b|usa?\b|united states\b)[a-z]{2}\b)`,
  "i"
);

export function parseLocationArea(value: string | null): LocationArea {
  if (!value) return "all";
  if (!LOCATION_AREAS.includes(value as LocationArea)) throw new Error("Invalid location area");
  return value as LocationArea;
}

function places(locations: string[]) {
  return locations
    .flatMap((location) => location.split(/\s*(?:[;|/]|\s+or\s+)\s*/i))
    .map((place) => place.trim())
    .filter(Boolean);
}

export function locationAreasOf(locations: string[]) {
  let seattle = false;
  let washington = false;
  for (const place of places(locations)) {
    const inSeattleArea = SEATTLE_AREA_PATTERN.test(place);
    seattle ||= inSeattleArea;
    washington ||= inSeattleArea || normalizeLocation(place).region === "WA" || /\bwashington state\b/i.test(place);
  }
  return { seattle, washington };
}

export function inLocationArea(locations: string[], area: LocationArea) {
  if (area === "all") return true;
  return locationAreasOf(locations)[area];
}

export function countLocationAreas(roles: string[][]): LocationAreaCounts {
  const counts: LocationAreaCounts = { all: roles.length, washington: 0, seattle: 0 };
  for (const locations of roles) {
    const areas = locationAreasOf(locations);
    if (areas.washington) counts.washington++;
    if (areas.seattle) counts.seattle++;
  }
  return counts;
}
