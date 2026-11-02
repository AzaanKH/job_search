// Structured location normalization. Location strings arrive in many board
// formats ("US-WA-Bellevue", "USA - Remote", "Toronto, ON, Canada", "NYC",
// "13 Locations"); eligibility rules need countries, regions, and remote
// scope rather than keyword hits.

export type NormalizedLocation = {
  raw: string;
  city?: string;
  region?: string;
  /** ISO 3166-1 alpha-2, upper case. */
  country?: string;
  remote: boolean;
  hybrid: boolean;
  /** True when the string carries no usable place (e.g. "3 Locations"). */
  unresolved: boolean;
};

const US_STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI",
  minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY", "puerto rico": "PR",
};
const US_STATE_CODES = new Set(Object.values(US_STATES));

const CA_PROVINCES: Record<string, string> = {
  ontario: "ON", quebec: "QC", "british columbia": "BC", alberta: "AB",
  manitoba: "MB", saskatchewan: "SK", "nova scotia": "NS",
  "new brunswick": "NB", "newfoundland and labrador": "NL",
  "prince edward island": "PE",
};
const CA_PROVINCE_CODES = new Set(Object.values(CA_PROVINCES));

const COUNTRIES: Record<string, string> = {
  "united states": "US", "united states of america": "US", usa: "US", us: "US",
  "u.s.": "US", "u.s.a.": "US", america: "US",
  canada: "CA", can: "CA",
  "united kingdom": "GB", uk: "GB", "great britain": "GB", england: "GB",
  scotland: "GB", gbr: "GB",
  ireland: "IE", germany: "DE", deu: "DE", france: "FR", fra: "FR",
  spain: "ES", italy: "IT", netherlands: "NL", "the netherlands": "NL",
  poland: "PL", sweden: "SE", switzerland: "CH", israel: "IL", isr: "IL",
  india: "IN", ind: "IN", singapore: "SG", sgp: "SG", japan: "JP",
  china: "CN", "hong kong": "HK", taiwan: "TW", "south korea": "KR",
  korea: "KR", australia: "AU", aus: "AU", "new zealand": "NZ",
  mexico: "MX", mex: "MX", brazil: "BR", bra: "BR", argentina: "AR",
  "costa rica": "CR", romania: "RO", czechia: "CZ", "czech republic": "CZ",
  portugal: "PT", denmark: "DK", norway: "NO", finland: "FI",
  belgium: "BE", austria: "AT", turkey: "TR", turkiye: "TR",
  thailand: "TH", malaysia: "MY", philippines: "PH", vietnam: "VN",
  indonesia: "ID", "united arab emirates": "AE", uae: "AE",
  "saudi arabia": "SA", "south africa": "ZA", egypt: "EG", nigeria: "NG",
  colombia: "CO", chile: "CL", peru: "PE", ukraine: "UA", serbia: "RS",
  hungary: "HU", greece: "GR", iceland: "IS", luxembourg: "LU",
  estonia: "EE", lithuania: "LT", latvia: "LV", bulgaria: "BG",
};

// City aliases resolved to (city, region, country). Only unambiguous or
// overwhelmingly common board spellings belong here.
const CITY_ALIASES: Record<string, [string, string | undefined, string]> = {
  nyc: ["New York", "NY", "US"], "new york city": ["New York", "NY", "US"],
  sf: ["San Francisco", "CA", "US"], "san francisco": ["San Francisco", "CA", "US"],
  "bay area": ["San Francisco", "CA", "US"], "sf bay area": ["San Francisco", "CA", "US"],
  la: ["Los Angeles", "CA", "US"], "los angeles": ["Los Angeles", "CA", "US"],
  seattle: ["Seattle", "WA", "US"], bellevue: ["Bellevue", "WA", "US"],
  redmond: ["Redmond", "WA", "US"], kirkland: ["Kirkland", "WA", "US"],
  everett: ["Everett", "WA", "US"], bothell: ["Bothell", "WA", "US"],
  "palo alto": ["Palo Alto", "CA", "US"], "mountain view": ["Mountain View", "CA", "US"],
  "menlo park": ["Menlo Park", "CA", "US"], sunnyvale: ["Sunnyvale", "CA", "US"],
  "santa clara": ["Santa Clara", "CA", "US"], "san jose": ["San Jose", "CA", "US"],
  austin: ["Austin", "TX", "US"], boston: ["Boston", "MA", "US"],
  chicago: ["Chicago", "IL", "US"], denver: ["Denver", "CO", "US"],
  atlanta: ["Atlanta", "GA", "US"], hawthorne: ["Hawthorne", "CA", "US"],
  starbase: ["Starbase", "TX", "US"], "washington dc": ["Washington", "DC", "US"],
  "washington d.c.": ["Washington", "DC", "US"],
  london: ["London", undefined, "GB"], dublin: ["Dublin", undefined, "IE"],
  toronto: ["Toronto", "ON", "CA"], vancouver: ["Vancouver", "BC", "CA"],
  montreal: ["Montreal", "QC", "CA"], ottawa: ["Ottawa", "ON", "CA"],
  waterloo: ["Waterloo", "ON", "CA"], bangalore: ["Bengaluru", undefined, "IN"],
  bengaluru: ["Bengaluru", undefined, "IN"], hyderabad: ["Hyderabad", undefined, "IN"],
  gurugram: ["Gurugram", undefined, "IN"], gurgaon: ["Gurugram", undefined, "IN"],
  pune: ["Pune", undefined, "IN"], singapore: ["Singapore", undefined, "SG"],
  paris: ["Paris", undefined, "FR"], berlin: ["Berlin", undefined, "DE"],
  munich: ["Munich", undefined, "DE"], amsterdam: ["Amsterdam", undefined, "NL"],
  tokyo: ["Tokyo", undefined, "JP"], sydney: ["Sydney", undefined, "AU"],
  "tel aviv": ["Tel Aviv", undefined, "IL"], warsaw: ["Warsaw", undefined, "PL"],
  "mexico city": ["Mexico City", undefined, "MX"], "sao paulo": ["Sao Paulo", undefined, "BR"],
  istanbul: ["Istanbul", undefined, "TR"], prague: ["Prague", undefined, "CZ"],
  zurich: ["Zurich", undefined, "CH"], stockholm: ["Stockholm", undefined, "SE"],
  madrid: ["Madrid", undefined, "ES"], barcelona: ["Barcelona", undefined, "ES"],
  shanghai: ["Shanghai", undefined, "CN"], beijing: ["Beijing", undefined, "CN"],
  seoul: ["Seoul", undefined, "KR"], taipei: ["Taipei", undefined, "TW"],
};

const REGION_KEYWORDS: Record<string, string[]> = {
  emea: [], apac: [], europe: [], latam: [], "north america": ["US", "CA"],
};

export function normalizeLocation(raw: string): NormalizedLocation {
  const text = raw.trim();
  const lower = text.toLowerCase();
  const remote = /\bremote\b|\bwork from home\b|\bwfh\b|\banywhere\b/.test(lower);
  const hybrid = /\bhybrid\b/.test(lower);
  const result: NormalizedLocation = { raw: text, remote, hybrid, unresolved: false };

  if (!text || /^\d+\s+locations?$/i.test(text) || /^(multiple|various) locations?$/i.test(text)) {
    return { ...result, unresolved: true };
  }

  if (/\bwashington,?\s*d\.?\s?c\.?\b/.test(lower)) {
    return { ...result, city: "Washington", region: "DC", country: "US" };
  }

  const cleaned = lower
    .replace(/\((?:hq|headquarters|hybrid|remote|on-?site|in[- ]office)\)/g, " ")
    .replace(/\b(remote|hybrid)\s+in\b/g, " ")
    .replace(/\b(remote|hybrid|on-?site|in[- ]office|work from home|wfh|campus|office|hq)\b/g, " ")
    // Workday/Ashby style "US-WA-Bellevue" → "Bellevue, WA, US".
    .replace(/^\s*(us|usa)-([a-z]{2})-(.+)$/, "$3, $2, $1")
    .trim();

  // A city alias only supplies region and country the string does not name
  // itself ("Bellevue, NE" is Nebraska, "Vancouver, WA" is Washington).
  let aliasPlace: [string | undefined, string] | undefined;

  // Split on the separators boards use between city/region/country parts.
  const parts = cleaned
    .split(/\s*(?:,|\s-\s|\s–\s|\/|\||;)\s*/)
    .map((part) => part.replace(/[^a-z0-9.' ]+/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  for (const part of parts) {
    const country = COUNTRIES[part];
    if (country && !result.country) {
      // "CA"/"IN" as two-letter tokens are ambiguous with state codes; they
      // are only countries when not followed by context that says otherwise.
      if ((part === "us" || part.length > 2) || parts.length === 1) {
        result.country = country;
        continue;
      }
    }
    const upper = part.toUpperCase();
    if (!result.region && US_STATES[part]) {
      // "Washington" alone is ambiguous with the city of Washington, DC.
      result.region = US_STATES[part];
      result.country ??= "US";
      continue;
    }
    if (!result.region && part.length === 2 && US_STATE_CODES.has(upper) && result.country !== "CA") {
      result.region = upper;
      continue;
    }
    if (!result.region && part.length === 2 && CA_PROVINCE_CODES.has(upper)) {
      result.region = upper;
      continue;
    }
    if (!result.region && CA_PROVINCES[part]) {
      result.region = CA_PROVINCES[part];
      result.country ??= "CA";
      continue;
    }
    const alias = CITY_ALIASES[part];
    if (alias && !result.city) {
      result.city = alias[0];
      aliasPlace = [alias[1], alias[2]];
      continue;
    }
    if (!result.city && part.length > 2 && !REGION_KEYWORDS[part]) {
      result.city = titleCase(part);
    }
  }

  if (aliasPlace && !result.region) {
    result.region = aliasPlace[0];
    result.country ??= aliasPlace[1];
  }

  // Disambiguate two-letter codes once the full string is known.
  if (result.region && !result.country) {
    if (CA_PROVINCE_CODES.has(result.region) && !US_STATE_CODES.has(result.region)) {
      result.country = "CA";
    } else if (US_STATE_CODES.has(result.region)) {
      result.country = "US";
    }
  }
  if (result.region && result.country === "CA" && !CA_PROVINCE_CODES.has(result.region)) {
    result.region = undefined;
  }
  if (result.region && result.country && result.country !== "US" && result.country !== "CA") {
    // e.g. "IN - Bengaluru, India": the leading IN is a country code, not Indiana.
    result.region = undefined;
  }
  if (!result.country && result.city) {
    const alias = CITY_ALIASES[result.city.toLowerCase()];
    if (alias) result.country = alias[2];
  }

  if (!result.country && !result.region && !result.city) {
    result.unresolved = !remote;
  } else if (!result.country) {
    // A city without a resolvable country cannot support a hard decision.
    result.unresolved = true;
  }
  return result;
}

/**
 * Normalizes a posting's location list. Bare "Remote"/"Hybrid" markers are
 * folded into the other entries so "Seattle, WA" + "Hybrid" stays one place.
 */
export function normalizeLocations(rawLocations: string[]) {
  const values = rawLocations
    .flatMap((value) => value.split(/\s*;\s*|\s+or\s+/i))
    .map((value) => value.trim())
    .filter(Boolean);
  const normalized = values.map(normalizeLocation);
  const markersOnly = normalized.filter((location) => isBareMarker(location.raw));
  const places = normalized.filter((location) => !isBareMarker(location.raw));
  if (places.length === 0) return normalized;
  const anyRemote = markersOnly.some((location) => location.remote);
  const anyHybrid = markersOnly.some((location) => location.hybrid);
  return places.map((location) => ({
    ...location,
    remote: location.remote || (anyRemote && places.length === 1 ? true : location.remote),
    hybrid: location.hybrid || anyHybrid,
  }));
}

export function summarizeCountries(locations: NormalizedLocation[]) {
  return Array.from(new Set(locations.map((location) => location.country).filter(Boolean))) as string[];
}

function isBareMarker(raw: string) {
  return /^(remote|hybrid|on-?site|in[- ]office)$/i.test(raw.trim());
}

function titleCase(value: string) {
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}
