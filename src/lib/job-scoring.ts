import { locationAreasOf } from "@/lib/location-area";
export const RECOMMENDATION_SCORE_THRESHOLD = 12;

const QUANT_OR_RESEARCH_TRACK = /\b(quant(?:itative)?(?:[ -]+[a-z]+)?[ -]+developer|research engineer)\b/;

export type JobScoreResult = {
  score: number;
  reasons: string[];
  excludedReason?: string;
};

export function scoreJob(
  title: string,
  locations: string[],
  departments: string[],
  description: string
): JobScoreResult {
  const titleText = title.toLowerCase();
  const locationText = locations.join(" ").toLowerCase();
  const departmentText = departments.join(" ").toLowerCase();
  const fullText = `${titleText} ${locationText} ${departmentText} ${description.toLowerCase()}`;
  const reasons: string[] = [];
  let score = 0;

  // Internship, degree, location, and experience-requirement gates are hard
  // eligibility rules (eligibility.ts). Scoring only expresses preference.

  const roleGateText = `${titleText} ${departmentText}`;
  const isEngineeringRole =
    /\b(software|swe|sde|backend|back-end|full[- ]?stack|platform|infrastructure|cloud|devops|site reliability|sre|systems?|data engineer|developer tools?)\b/.test(
      roleGateText
    ) ||
    /\b(ai|artificial intelligence|machine learning|ml|llm)[ -]+(engineer(?:ing)?|developer|intern(?:ship)?)\b/.test(roleGateText) ||
    // "LLM Post-training Engineer": a qualifier may sit before engineer/developer.
    /\b(ai|machine learning|ml|llm)(?:[ -]+[a-z]+){1,2}[ -]+(engineer|developer)\b/.test(roleGateText) ||
    /\b(engineering|technology|technical)\b/.test(departmentText) ||
    // Software-heavy internship tracks that name no "software" keyword:
    // "Quantitative Developer Intern", "Research Engineer Intern". Full-time
    // versions usually want years of experience or a PhD, so interns only.
    (/\b(intern|internship|co-?op)\b/.test(titleText) && QUANT_OR_RESEARCH_TRACK.test(titleText));

  if (!isEngineeringRole) {
    return excluded(0, "Non-engineering role", "no engineering role signal");
  }

  const titleExclusions: Array<[RegExp, string]> = [
    [
      /\b(senior|sr\.?|staff|principal|lead|manager|director|head|vp|tlm|[lsp]mts)\b/,
      "Seniority level excluded",
    ],
    [
      /\b(product manager|program manager|project manager)\b/,
      "Manager role excluded",
    ],
    [
      /\b(solutions? architect|solution engineer|solutions engineer|sales engineer|customer engineer|field engineer|enterprise customer engineer|account engineer|partner engineer|pre-?sales)\b/,
      "Customer-facing technical role excluded",
    ],
    [
      /\b(sales|account executive|recruiter|talent|people|marketing|finance|legal|customer success|support|treasury|accounting|accountant|tax|payroll|analyst|high school)\b/,
      "Non-target function excluded",
    ],
  ];

  if (
    !/\bsoftware\b/.test(titleText) &&
    /\b(manufacturing|mechanical|electrical|hardware|technician|procurement|sourcing|business systems?|enterprise systems?)\b/.test(
      titleText
    )
  ) {
    return excluded(
      0,
      "Non-software engineering role excluded",
      "non-software engineering role"
    );
  }

  for (const [pattern, reason] of titleExclusions) {
    if (pattern.test(titleText)) {
      return excluded(0, reason, reason.toLowerCase());
    }
  }

  // Numbered levels: "SDE III", "Engineer 3", "Software Engineer IV". Ranges
  // that start at entry level ("I/II", "1-2") are left alone.
  const level = titleLevel(titleText);
  if (level !== null && level >= 3) {
    return excluded(0, "Mid/senior level excluded", `level ${level} title`);
  }
  if (/\b(architect|distinguished|fellow|expert|mid[- ]level|experienced)\b/.test(titleText)) {
    return excluded(0, "Mid/senior level excluded", "experienced-level title");
  }
  if (level === 2) {
    // Roughly 2-5 years at most employers: outside an internship/new-grad search.
    return excluded(0, "Mid/senior level excluded", "level 2 title");
  }

  if (/\b(ph\.?d|required doctorate|doctorate required|doctoral degree)\b/.test(fullText)) {
    score -= 6;
    reasons.push("PhD signal");
  }

  if (/\b(backend|back-end|api|apis|service|services|distributed systems?|microservices?)\b/.test(fullText)) {
    score += 5;
    reasons.push("Backend/service engineering");
  }

  if (/\b(platform|infrastructure|cloud|kubernetes|docker|terraform|aws|azure|gcp|devops|sre|observability)\b/.test(fullText)) {
    score += 5;
    reasons.push("Platform/cloud infrastructure");
  }

  if (/\b(developer tools?|tooling|sdk|cli|build systems?|ci\/cd|compilers?)\b/.test(fullText)) {
    score += 4;
    reasons.push("Developer tools fit");
  }

  if (locationAreasOf(locations).seattle) {
    score += 4;
    reasons.push("Seattle-area location");
  } else if (/\b(remote[- ]?(?:us|usa|united states)?|washington|wa)\b/.test(locationText)) {
    score += 3;
    reasons.push("Preferred remote or Washington location");
  } else if (/\b(remote)\b/.test(locationText)) {
    score += 1;
    reasons.push("Remote location");
  }

  if (/\b(intern|internship|co-op|coop)\b/.test(titleText)) {
    score += 5;
    reasons.push("Internship role");
    // Their postings rarely use the backend/platform words scored above.
    if (QUANT_OR_RESEARCH_TRACK.test(titleText)) {
      score += 5;
      reasons.push("Quant/research engineering track");
    }
  } else if (/\b(early career|entry[- ]level|new grad|university grad|graduate|software engineer i\b|sde i\b|associate|junior)\b/.test(fullText)) {
    score += 5;
    reasons.push("Early-career level");
  }

  if (/\b(python|go|golang|java|typescript|node\.?js|c\+\+|postgres|redis|kafka)\b/.test(fullText)) {
    score += 2;
    reasons.push("Relevant technical stack");
  }

  if (/\b(frontend|front-end|mobile|ios|android|qa|quality assurance|test engineer|solutions engineer|sales engineer)\b/.test(titleText)) {
    score -= 5;
    reasons.push("Less relevant role focus");
  }

  if (isOutsideUsLocation(`${titleText} ${locationText}`)) {
    score -= 8;
    reasons.push("Location outside target area");
  }

  if (score < RECOMMENDATION_SCORE_THRESHOLD) {
    reasons.push("Below recommendation threshold");
  }

  if (reasons.length === 0) reasons.push("No strong match keywords found");

  return {
    score,
    reasons,
    excludedReason: undefined,
  };
}

// Employer-level policy, keyed by normalizeEmployerKey(). Applied where the
// employer is known (job-store), since scoreJob only sees the posting text.
const BLOCKED_EMPLOYERS = new Set(["palantir"]);
// Defense and military contractors. Matched as whole-word key prefixes so
// divisions ("general dynamics mission systems") and suffixes ("anduril
// industries") are covered; avoid generic words that would catch others.
const DEFENSE_EMPLOYER_PREFIXES = [
  "aerovironment",
  "amentum",
  "amewas",
  "anduril",
  "astrion",
  "bae systems",
  "booz allen",
  "caci",
  "castelion",
  "dark wolf solutions",
  "edgerunner ai",
  "epirus",
  "firestorm labs",
  "general dynamics",
  "huntington ingalls",
  "innovative defense",
  "intelliforce it solutions",
  "johns hopkins applied physics laboratory",
  "l3harris",
  "leidos",
  "lockheed martin",
  "mach industries",
  "northrop grumman",
  "northslope",
  "overland ai",
  "peraton",
  "raytheon",
  "rtx",
  "saic",
  "saronic",
  "shield ai",
  "steerbridge",
  "the aerospace",
  "true anomaly",
];
// Exact keys only: these names are too generic for prefix matching
// ("integrate" must not catch "integrate io").
const DEFENSE_EMPLOYERS_EXACT = new Set(["integrate"]);
// Boards dominated by unlevelled experienced roles ("Software Development
// Engineer"): keep only titles that name an early-career track or class year.
const EARLY_CAREER_ONLY_EMPLOYERS = new Set(["amazon"]);
const EARLY_CAREER_TITLE =
  /\b(intern|internship|co-?op|early career|new grad|university|entry[- ]level|20\d\d)\b/;

/** Exclusion reason imposed by employer policy, or undefined. */
export function employerExclusion(employerKey: string | null | undefined, title: string) {
  if (!employerKey) return undefined;
  if (BLOCKED_EMPLOYERS.has(employerKey)) return "Employer blocked";
  if (
    DEFENSE_EMPLOYERS_EXACT.has(employerKey) ||
    DEFENSE_EMPLOYER_PREFIXES.some((prefix) => employerKey === prefix || employerKey.startsWith(`${prefix} `))
  ) {
    return "Defense employer";
  }
  if (EARLY_CAREER_ONLY_EMPLOYERS.has(employerKey) && !EARLY_CAREER_TITLE.test(title.toLowerCase())) {
    return "No early-career signal for this employer";
  }
  return undefined;
}

export function withEmployerPolicy(
  result: JobScoreResult,
  employerKey: string | null | undefined,
  title: string
): JobScoreResult {
  if (result.excludedReason) return result;
  const excludedReason = employerExclusion(employerKey, title);
  return excludedReason ? { ...result, excludedReason } : result;
}

export function isOutsideUsLocation(text: string) {
  const normalized = text.toLowerCase();
  if (
    !normalized ||
    /\b(united states|usa|u\.s\.|remote[- ]?us|seattle|bellevue|redmond|kirkland|washington|wa|california|ca|illinois|il|new york|ny|texas|tx|florida|fl|colorado|co|massachusetts|ma)\b/.test(
      normalized
    )
  ) {
    return false;
  }

  return /\b(thailand|bangkok|malaysia|kuala lumpur|penang|singapore|france|paris|italy|rome|spain|madrid|czechia|czech republic|prague|romania|iasi|seoul|south korea|korea|costa rica|london|united kingdom|uk|ireland|dublin|germany|berlin|netherlands|amsterdam|india|bangalore|bengaluru|canada|toronto|vancouver|mexico|brazil|argentina|buenos aires|australia|sydney|japan|tokyo|china|beijing|poland|warsaw|sweden|stockholm|iceland|reykjanesbaer|emea|apac|europe|pl-)\b/.test(
    normalized
  );
}

const ROMAN_LEVELS: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

/** Lowest level named in a title, or null when it names none. */
export function titleLevel(title: string): number | null {
  const normalized = title.toLowerCase();
  const range = normalized.match(/\b(i{1,3}|iv|[1-6])\s*(?:\/|-|–|or)\s*(i{1,3}|iv|v|[1-6])\b/);
  if (range) return parseLevel(range[1]);
  const roman = normalized.match(/\b(engineer|developer|sde|swe|sdet|programmer|scientist|analyst)\b[^,(]*?\b(iii|ii|iv|vi?|i)\b/);
  if (roman) return parseLevel(roman[2]);
  const anywhereRoman = normalized.match(/\b(iii|iv)\b/);
  if (anywhereRoman) return parseLevel(anywhereRoman[1]);
  const numeric = normalized.match(/\b(?:engineer|developer|sde|swe|sdet|programmer)\s*,?\s*([1-6])\b/);
  return numeric ? parseLevel(numeric[1]) : null;
}

function parseLevel(value: string) {
  return ROMAN_LEVELS[value] ?? Number(value);
}

function excluded(score: number, excludedReason: string, scoringReason: string) {
  return {
    score,
    reasons: [`Skipped scoring: ${scoringReason}`],
    excludedReason,
  };
}
