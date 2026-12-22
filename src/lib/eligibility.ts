// Hard eligibility rules. These are evaluated separately from preference
// scoring (job-scoring.ts): a strong fit score never overrides a finding here.
// Each rule only emits a finding when it applies to the posting, so
// `unknown` always means "a requirement exists that could not be confirmed".

import {
  normalizeTerm,
  type CandidateProfile,
  type DegreeLevel,
  type RoleType,
} from "@/lib/candidate-profile";
import { normalizeLocations, type NormalizedLocation } from "@/lib/locations";

export type EligibilityStatus = "eligible" | "ineligible" | "unknown";

export type EligibilityFinding = {
  rule:
    | "location"
    | "work_authorization"
    | "citizenship"
    | "clearance"
    | "sponsorship"
    | "enrollment"
    | "graduation"
    | "term"
    | "degree"
    | "experience";
  status: EligibilityStatus;
  reason: string;
  /** Supporting posting text or structured source field. */
  evidence?: string;
};

export type EligibilityResult = {
  status: EligibilityStatus;
  findings: EligibilityFinding[];
  roleType: RoleType;
  seasons: string[];
};

export type EligibilityPosting = {
  title: string;
  description?: string;
  locations: string[];
  /** Terms supplied by a structured source (e.g. Simplify `terms`). */
  seasons?: string[];
  /** Structured hints from an aggregator listing. */
  sourceHints?: {
    sponsorship?: string;
    degrees?: string[];
  };
};

const DEGREE_RANK: Record<DegreeLevel, number> = {
  unknown: -1,
  none: 0,
  associate: 1,
  bachelors: 2,
  masters: 3,
  phd: 4,
};

export function detectRoleType(title: string, seasons: string[] = []): RoleType {
  const text = title.toLowerCase();
  if (/\b(co-?op)\b/.test(text)) return "co_op";
  if (/\b(intern|internships?|apprentice(ships?)?)\b/.test(text)) return "internship";
  if (seasons.length > 0 && /\b(summer|fall|spring|winter)\b/.test(text)) return "internship";
  if (/\b(contract|contractor|temporary|temp)\b/.test(text)) return "contract";
  if (/\bpart[- ]time\b/.test(text)) return "part_time";
  return "full_time";
}

export function extractSeasons(title: string, description = "", supplied: string[] = []) {
  const terms = new Set<string>();
  for (const value of supplied) {
    const term = normalizeTerm(value);
    if (term) terms.add(term);
  }
  if (terms.size === 0) {
    const pattern = /\b(spring|summer|fall|autumn|winter)\s*'?(20\d{2}|\d{2})\b/gi;
    for (const text of [title, description.slice(0, 4000)]) {
      for (const match of text.matchAll(pattern)) {
        const term = normalizeTerm(`${match[1]} ${match[2]}`);
        if (term) terms.add(term);
      }
      if (terms.size > 0) break;
    }
  }
  return [...terms];
}

export function evaluateEligibility(
  posting: EligibilityPosting,
  profile: CandidateProfile
): EligibilityResult {
  const description = posting.description ?? "";
  const text = `${posting.title}\n${description}`;
  const seasons = extractSeasons(posting.title, description, posting.seasons ?? []);
  const roleType = detectRoleType(posting.title, seasons);
  const isInternship = roleType === "internship" || roleType === "co_op";

  const findings: EligibilityFinding[] = [
    locationFinding(normalizeLocations(posting.locations), profile),
    ...authorizationFindings(text, posting.sourceHints, profile),
    clearanceFinding(posting.title, description, profile),
    ...(isInternship ? enrollmentFindings(text, profile) : []),
    ...(isInternship ? [termFinding(seasons, profile)] : []),
    ...degreeFindings(text, posting.sourceHints, profile, isInternship),
    ...experienceFindings(text, profile, isInternship),
  ].filter((finding): finding is EligibilityFinding => !!finding);

  return { status: aggregateEligibility(findings), findings, roleType, seasons };
}

export function aggregateEligibility(findings: Array<{ status: EligibilityStatus }>): EligibilityStatus {
  if (findings.some((finding) => finding.status === "ineligible")) return "ineligible";
  if (findings.some((finding) => finding.status === "unknown")) return "unknown";
  return "eligible";
}

function locationFinding(
  locations: NormalizedLocation[],
  profile: CandidateProfile
): EligibilityFinding {
  const allowed = new Set(profile.location.allowedCountries);
  const preferredRegions = new Set(profile.location.preferredRegions);
  const raw = locations.map((location) => location.raw).join("; ");
  const compatible: string[] = [];
  const uncertain: string[] = [];
  const incompatible: string[] = [];

  for (const location of locations) {
    if (location.remote && !location.country) {
      if (profile.location.workModes.includes("remote")) uncertain.push(location.raw);
      else incompatible.push(location.raw);
      continue;
    }
    if (location.unresolved || !location.country) {
      uncertain.push(location.raw);
      continue;
    }
    if (!allowed.has(location.country)) {
      incompatible.push(location.raw);
      continue;
    }
    if (location.remote && !profile.location.workModes.includes("remote")) {
      incompatible.push(location.raw);
      continue;
    }
    if (
      !location.remote &&
      !profile.location.willingToRelocate &&
      preferredRegions.size > 0 &&
      !(location.region && preferredRegions.has(location.region))
    ) {
      incompatible.push(location.raw);
      continue;
    }
    compatible.push(location.raw);
  }

  if (compatible.length > 0) {
    return {
      rule: "location",
      status: "eligible",
      reason: `Compatible location: ${compatible.slice(0, 3).join("; ")}`,
      evidence: raw,
    };
  }
  if (uncertain.length > 0 || locations.length === 0) {
    return {
      rule: "location",
      status: "unknown",
      reason: locations.length
        ? `Location could not be resolved to an allowed country: ${uncertain.slice(0, 3).join("; ")}`
        : "Posting does not list a location",
      evidence: raw || undefined,
    };
  }
  return {
    rule: "location",
    status: "ineligible",
    reason: `No location in allowed countries (${[...allowed].join(", ") || "none set"})`,
    evidence: raw,
  };
}

function authorizationFindings(
  text: string,
  hints: EligibilityPosting["sourceHints"],
  profile: CandidateProfile
) {
  const findings: EligibilityFinding[] = [];
  const auth = profile.workAuthorization;

  const citizenship =
    excerpt(text, /\b(?:u\.?s\.?|united states) citizenship (?:is )?required\b/i) ??
    excerpt(text, /\bmust (?:be|hold) (?:a )?(?:u\.?s\.?|united states) citizen(?:ship)?\b/i) ??
    excerpt(text, /\brequires? (?:u\.?s\.?|united states) citizenship\b/i) ??
    excerpt(text, /\b(?:only )?(?:u\.?s\.?|united states) citizens only\b/i) ??
    (hints?.sponsorship === "U.S. Citizenship is Required" ? "Source listing: U.S. Citizenship is Required" : undefined);
  if (citizenship) {
    findings.push({
      rule: "citizenship",
      status: auth.usCitizen === null ? "unknown" : auth.usCitizen ? "eligible" : "ineligible",
      reason:
        auth.usCitizen === null
          ? "Posting requires U.S. citizenship; citizenship is not set in your profile"
          : auth.usCitizen
            ? "U.S. citizenship required; you are a U.S. citizen"
            : "U.S. citizenship required",
      evidence: citizenship,
    });
  }

  const noSponsorship =
    excerpt(text, /\b(?:not|unable to|cannot|can't|will not|won't|does not|do not) (?:provide |offer |support )?(?:visa |immigration |employment )?sponsor(?:ship)?\b/i) ??
    excerpt(text, /\bwithout (?:the need for )?(?:current or future )?(?:visa )?sponsorship\b/i) ??
    (hints?.sponsorship === "Does Not Offer Sponsorship" ? "Source listing: Does Not Offer Sponsorship" : undefined);
  if (noSponsorship) {
    findings.push({
      rule: "sponsorship",
      status:
        auth.requiresSponsorship === null ? "unknown" : auth.requiresSponsorship ? "ineligible" : "eligible",
      reason: auth.requiresSponsorship
        ? "Employer does not sponsor visas"
        : auth.requiresSponsorship === false
          ? "No sponsorship offered; you do not require sponsorship"
          : "Employer does not sponsor; sponsorship need is not set in your profile",
      evidence: noSponsorship,
    });
  }

  return findings;
}

// "CTJ" is Microsoft's "cleared to join": the clearance must already be held.
const TITLE_CLEARED_TO_JOIN = /\bCTJ\b|\(cleared\)/i;
const TITLE_CLEARANCE = /\bTS\/SCI\b|\b(?:top secret|secret|ts|security) clearance\b|\bpolygraph\b|\bw(?:ith|\/) (?:ci |fs |full[- ]scope )?poly\b/i;
const CLEARANCE_LEVEL = /\btop[- ]secret\b|\bTS\/SCI\b|\bTS clearance\b|\bsecret (?:security )?clearance\b|\bpolygraph\b/i;
const CLEARANCE_TOPIC = /\bclearances?\b|\bTS\/SCI\b|\bpolygraph\b/i;
const HELD_NOW = /\b(?:active(?:ly)?|current(?:ly)?|existing)\b/i;
const MUST_HOLD =
  /\bmust (?:already |currently )?(?:have|possess|hold)\b|\bmust be\b|\brequire[sd]?\b|\brequirement\b|\bwill not be considered\b|\bmandatory\b/i;
const OBTAINABLE =
  /\bobtain(?:ing|ed)?\b|\bacquir(?:e|ing)\b|\beligib(?:le|ility)\b|\bsponsor(?:ed)?\b|\bapply for\b|\bpost[- ]start\b|\bclearable\b|\bnot (?:be )?(?:immediately )?(?:necessary|required|needed)\b/i;
/** "Active clearance, or the ability to obtain one": either will do. */
const OBTAIN_INSTEAD = /\bor\b[^.]{0,50}\b(?:ability|able|willing(?:ness)?|eligible|obtain)\b|\bnot (?:be )?(?:immediately )?(?:necessary|required|needed)\b/i;
/** Boilerplate, perks and preferences that name a clearance without asking for one. */
const CLEARANCE_ASIDE =
  /\bfailure to\b|\bpolygraph protection\b|\bprefer(?:red|ably)?\b|\bdesired\b|\bnice to have\b|\ba plus\b|\bdifferential\b|\bmay (?:provide|be)\b|\bcompensation\b/i;

/**
 * Whether the posting needs a clearance the candidate must already hold.
 * Many roles only ask for the ability to get one after an offer, so the
 * title alone does not decide: each sentence that mentions a clearance is
 * read for whether it must be held now or can be obtained. A posting that
 * names a level without saying which stays unconfirmed, not hidden.
 */
function clearanceFinding(title: string, description: string, profile: CandidateProfile): EligibilityFinding | null {
  const { hasSecurityClearance, usCitizen } = profile.workAuthorization;
  let required: string | undefined;
  let named: string | undefined;
  let obtainable: string | undefined;

  for (const raw of description.split(/(?<=[.;!?])\s+|[\n\r•·]+/)) {
    const sentence = raw.replace(/\s+/g, " ").trim();
    if (!CLEARANCE_TOPIC.test(sentence) || CLEARANCE_ASIDE.test(sentence)) continue;
    const held = HELD_NOW.test(sentence);
    if (OBTAINABLE.test(sentence) && (!held || OBTAIN_INSTEAD.test(sentence))) obtainable ??= sentence;
    else if ((held && MUST_HOLD.test(sentence)) || /\b(?:must|not) (?:already |currently )?(?:have|possess|hold)\b/i.test(sentence)) required ??= sentence;
    else if (held || CLEARANCE_LEVEL.test(sentence)) named ??= sentence;
  }
  if (TITLE_CLEARED_TO_JOIN.test(title)) required ??= title;
  if (!obtainable && TITLE_CLEARANCE.test(title)) required ??= title;

  if (required) {
    return {
      rule: "clearance",
      status: hasSecurityClearance === null ? "unknown" : hasSecurityClearance ? "eligible" : "ineligible",
      reason: hasSecurityClearance ? "Active clearance required; you hold one" : "Posting requires an existing security clearance",
      evidence: clip(required),
    };
  }
  if (obtainable) {
    return {
      rule: "clearance",
      status: hasSecurityClearance || usCitizen ? "eligible" : "unknown",
      reason: "Asks for a clearance you can get after an offer; you do not need one to apply",
      evidence: clip(obtainable),
    };
  }
  if (named) {
    return {
      rule: "clearance",
      status: hasSecurityClearance ? "eligible" : "unknown",
      reason: hasSecurityClearance ? "Names a security clearance; you hold one" : "Names a security clearance; check whether you must already hold it",
      evidence: clip(named),
    };
  }
  return null;
}

function clip(sentence: string) {
  return sentence.length > 240 ? `${sentence.slice(0, 237)}...` : sentence;
}

function enrollmentFindings(text: string, profile: CandidateProfile) {
  const findings: EligibilityFinding[] = [];
  const education = profile.education;

  const enrolled =
    excerpt(text, /\b(?:must be |be )?currently enrolled\b/i) ??
    excerpt(text, /\bmust be (?:actively )?(?:enrolled|pursuing)\b/i) ??
    excerpt(text, /\b(?:currently |actively )pursuing an? (?:bachelor|master|undergraduate|graduate|ph\.?d|degree)/i) ??
    excerpt(text, /\bcurrent (?:undergraduate|graduate|university|college) students?\b/i);
  const returning =
    excerpt(text, /\breturning to (?:school|university|college|your studies|an academic program)\b/i) ??
    excerpt(text, /\breturn(?:ing)? to (?:school|university|college) (?:after|following)\b/i) ??
    excerpt(text, /\bat least one (?:semester|quarter|term) (?:of school )?(?:remaining|left)\b/i);

  if (education.enrollmentStatus === "unknown") {
    findings.push({
      rule: "enrollment",
      status: "unknown",
      reason: enrolled || returning
        ? "Posting requires current enrollment; enrollment status is not set in your profile"
        : "Internships usually require enrollment; enrollment status is not set in your profile",
      evidence: enrolled ?? returning,
    });
  } else if (enrolled || returning) {
    const isEnrolled = education.enrollmentStatus === "enrolled";
    findings.push({
      rule: "enrollment",
      status: isEnrolled ? "eligible" : "ineligible",
      reason: isEnrolled ? "Requires current enrollment; you are enrolled" : "Requires current enrollment",
      evidence: enrolled ?? returning,
    });
    if (returning && isEnrolled) {
      findings.push({
        rule: "enrollment",
        status:
          education.returningToSchool === null ? "unknown" : education.returningToSchool ? "eligible" : "ineligible",
        reason:
          education.returningToSchool === null
            ? "Requires returning to school after the internship; not set in your profile"
            : education.returningToSchool
              ? "Requires returning to school; you are returning"
              : "Requires returning to school after the internship",
        evidence: returning,
      });
    }
  } else {
    findings.push({
      rule: "enrollment",
      status: education.enrollmentStatus === "enrolled" ? "eligible" : "unknown",
      reason:
        education.enrollmentStatus === "enrolled"
          ? "Internship; you are enrolled and no further enrollment rule is stated"
          : "Internship enrollment requirement is not stated in the posting",
    });
  }

  const window = graduationWindow(text);
  if (window) {
    if (!education.graduationDate) {
      findings.push({
        rule: "graduation",
        status: "unknown",
        reason: `Posting targets graduation ${window.label}; graduation date is not set in your profile`,
        evidence: window.evidence,
      });
    } else {
      const earliest = Number(education.graduationDate.slice(0, 4));
      const latest = Number((education.latestGraduationDate ?? education.graduationDate).slice(0, 4));
      const inWindow = earliest <= window.to && latest >= window.from;
      const yours = education.latestGraduationDate
        ? `${education.graduationDate} to ${education.latestGraduationDate}`
        : education.graduationDate;
      findings.push({
        rule: "graduation",
        status: inWindow ? "eligible" : "ineligible",
        reason: inWindow
          ? `Graduation ${yours} fits ${window.label}`
          : `Graduation ${yours} is outside ${window.label}`,
        evidence: window.evidence,
      });
    }
  }

  return findings;
}

function termFinding(seasons: string[], profile: CandidateProfile): EligibilityFinding {
  const available = profile.internship.availableTerms;
  if (seasons.length === 0) {
    // A candidate available in every season fits whatever term it turns out to be.
    const seasonsCovered = new Set(available.map((term) => term.split(" ")[0]));
    return seasonsCovered.size >= 4
      ? { rule: "term", status: "eligible", reason: "Internship term is not stated; you are available in any season" }
      : { rule: "term", status: "unknown", reason: "Internship term is not stated" };
  }
  if (available.length === 0) {
    return {
      rule: "term",
      status: "unknown",
      reason: `Internship term ${seasons.join(", ")}; internship availability is not set in your profile`,
      evidence: seasons.join(", "),
    };
  }
  const overlap = seasons.filter((season) => available.includes(season));
  return overlap.length
    ? { rule: "term", status: "eligible", reason: `Available for ${overlap.join(", ")}`, evidence: seasons.join(", ") }
    : {
        rule: "term",
        status: "ineligible",
        reason: `Term ${seasons.join(", ")} does not match your availability (${available.join(", ")})`,
        evidence: seasons.join(", "),
      };
}

function degreeFindings(
  text: string,
  hints: EligibilityPosting["sourceHints"],
  profile: CandidateProfile,
  isInternship: boolean
) {
  const findings: EligibilityFinding[] = [];
  const level = profile.education.degreeLevel;

  const phd =
    excerpt(text, /\b(?:ph\.?d\.?|doctoral|doctorate) (?:degree )?(?:is )?required\b/i) ??
    excerpt(text, /\b(?:currently )?(?:pursuing|enrolled in) a (?:ph\.?d|doctorate|doctoral)/i) ??
    excerpt(text, /\bph\.?d\.? (?:students?|candidates?|interns?|residents?)\b/i) ??
    excerpt(text.split("\n")[0], /\bph\.?d\b/i);
  const masters =
    !phd
      ? excerpt(text, /\b(?:currently )?pursuing a master'?s\b/i) ??
        excerpt(text, /\bmaster'?s (?:degree )?(?:is )?required\b/i)
      : undefined;

  const required: DegreeLevel | null = phd ? "phd" : masters ? "masters" : null;
  if (required) {
    const evidence = phd ?? masters;
    const label = required === "phd" ? "PhD" : "master's";
    findings.push({
      rule: "degree",
      status: level === "unknown" ? "unknown" : DEGREE_RANK[level] >= DEGREE_RANK[required] ? "eligible" : "ineligible",
      reason:
        level === "unknown"
          ? `Posting requires a ${label} degree; degree level is not set in your profile`
          : DEGREE_RANK[level] >= DEGREE_RANK[required]
            ? `Requires a ${label} degree; your level meets it`
            : `Requires a ${label} degree`,
      evidence,
    });
  } else if (hints?.degrees?.length && isInternship) {
    const accepted = hints.degrees
      .map((degree) => sourceDegreeLevel(degree))
      .filter((degree): degree is DegreeLevel => !!degree);
    if (accepted.length) {
      findings.push({
        rule: "degree",
        status: level === "unknown" ? "unknown" : accepted.includes(level) ? "eligible" : "ineligible",
        reason:
          level === "unknown"
            ? `Listing targets ${hints.degrees.join(", ")} students; degree level is not set in your profile`
            : accepted.includes(level)
              ? `Listing accepts your degree level`
              : `Listing targets ${hints.degrees.join(", ")} students`,
        evidence: `Source listing degrees: ${hints.degrees.join(", ")}`,
      });
    }
  }
  return findings;
}

function experienceFindings(text: string, profile: CandidateProfile, isInternship: boolean) {
  if (isInternship) return [];
  // "5+ years of experience", "1-3 years", "4+ years of software, backend, or
  // product-engineering experience", "5+ years in a quantitative role".
  const pattern =
    /\b(?:minimum (?:of )?|at least |requires? )?(\d{1,2})\s*(?:\+|\s*[-–]\s*\d{1,2})?\s*(?:or more |plus )?(?:years|yrs)(?:\s+of)?(?:[\s,]+[\w/&-]+){0,8}?[\s,]+(?:experience|in (?:a|an) [\w -]{0,40}?roles?)\b[^.\n]{0,80}/gi;
  let required: { years: number; evidence: string } | null = null;
  for (const match of text.matchAll(pattern)) {
    const evidence = match[0];
    const start = match.index ?? 0;
    const context = `${text.slice(Math.max(0, start - 60), start)} ${text.slice(start + evidence.length, start + evidence.length + 20)}`;
    if (/\b(preferred|nice to have|bonus|a plus)\b/i.test(`${context} ${evidence}`)) continue;
    const years = Number(match[1]);
    if (!Number.isFinite(years) || years > 25) continue;
    if (!required || years < required.years) required = { years, evidence: evidence.trim() };
  }
  if (!required) return [];

  const have = profile.experience.professionalYears;
  if (have === null) {
    return [{
      rule: "experience" as const,
      status: "unknown" as const,
      reason: `Requires ${required.years}+ years of experience; experience is not set in your profile`,
      evidence: required.evidence,
    }];
  }
  // One year of slack: "2+ years" postings routinely accept strong new grads.
  const status: EligibilityStatus = required.years > have + 1 ? "ineligible" : "eligible";
  return [{
    rule: "experience" as const,
    status,
    reason:
      status === "ineligible"
        ? `Requires ${required.years}+ years of experience (you have ${have})`
        : `Requires ${required.years}+ years; within range of your ${have}`,
    evidence: required.evidence,
  }];
}

function graduationWindow(text: string) {
  const match =
    text.match(/\bgraduat\w*\s+(?:date\s+)?(?:between|from)\s+(?:[a-z]+\s+)?(20\d{2})\s*(?:and|to|-|–)\s*(?:[a-z]+\s+)?(20\d{2})/i) ??
    text.match(/\b(?:expected |anticipated )?graduation (?:date )?(?:in|of|by)\s+(?:[a-z]+\s+)?(20\d{2})(?:\s*(?:or|-|–|to)\s*(?:[a-z]+\s+)?(20\d{2}))?/i) ??
    text.match(/\bgraduating (?:in|by)\s+(?:[a-z]+\s+)?(20\d{2})(?:\s*(?:or|-|–|to)\s*(?:[a-z]+\s+)?(20\d{2}))?/i);
  if (!match) return null;
  const from = Number(match[1]);
  const to = match[2] ? Number(match[2]) : from;
  return {
    from: Math.min(from, to),
    to: Math.max(from, to),
    label: from === to ? String(from) : `${Math.min(from, to)}–${Math.max(from, to)}`,
    evidence: match[0],
  };
}

function sourceDegreeLevel(degree: string): DegreeLevel | null {
  const value = degree.toLowerCase();
  if (value.startsWith("bachelor")) return "bachelors";
  if (value.startsWith("master") || value === "mba") return "masters";
  if (value === "phd") return "phd";
  if (value.startsWith("associate")) return "associate";
  return null;
}

/** Returns the sentence-sized excerpt around the first match, if any. */
function excerpt(text: string, pattern: RegExp) {
  const match = pattern.exec(text);
  if (!match || match.index === undefined) return undefined;
  const start = Math.max(0, text.lastIndexOf("\n", match.index) + 1, match.index - 120);
  const endCandidates = [text.indexOf("\n", match.index), text.indexOf(". ", match.index)]
    .filter((index) => index >= 0);
  const end = Math.min(match.index + match[0].length + 120, ...endCandidates.map((index) => index + 1), text.length);
  return text.slice(start, Math.max(end, match.index + match[0].length)).trim();
}
