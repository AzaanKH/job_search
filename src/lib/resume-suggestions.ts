// Job-specific resume suggestions built only from approved evidence. Each
// suggested claim cites the evidence it came from; requirements nothing
// supports become gaps rather than invented content.

import { getDb } from "@/lib/db";
import { getApprovedEvidence, listEvidence, runJobbie, type EvidenceRecord } from "@/lib/evidence-bank";
import {
  contentTokens,
  validateResumeText,
  type Citation,
  type ValidationReport,
} from "@/lib/fact-validation";
import { isBullet, sectionKindFor, stripBullet } from "@/lib/resume-extraction";
import { aliasUsed, findTechnologies } from "@/lib/tech-terms";

export type Requirement = {
  id: string;
  text: string;
  importance: "required" | "preferred";
  technologies: string[];
};

export type RequirementMatch = {
  requirement: Requirement;
  status: "supported" | "partial" | "gap" | "not_assessed";
  /** Why a requirement was not assessed against resume evidence. */
  note?: string;
  evidence: Array<Citation & { statement: string; score: number }>;
  missingTechnologies: string[];
  /** Missing technologies that pending (unreviewed) evidence states. */
  pendingTechnologies?: string[];
};

export type BulletSuggestion = Citation & {
  parentKey?: string;
  original: string;
  suggested: string;
  relevance: number;
  matchedRequirements: string[];
  rationale: string[];
};

export type VariantEntry = {
  evidence?: Citation;
  heading: string;
  dates?: string;
  bullets: Array<{ text: string; citations: Citation[] }>;
  lines?: Array<{ text: string; citations: Citation[] }>;
};

export type VariantContent = {
  name: string;
  contact: string;
  summary?: { text: string; citations: Citation[] };
  sections: Array<{
    heading: string;
    entries?: VariantEntry[];
    lines?: Array<{ label?: string; text: string; citations: Citation[] }>;
  }>;
};

export type SuggestionResult = {
  canonicalJobId: number;
  job: { employer: string; title: string };
  requirements: RequirementMatch[];
  bullets: BulletSuggestion[];
  gaps: Array<{ requirement: string; missingTechnologies: string[] }>;
  keywordGaps: Array<{ keyword: string; source: "jobbie" }>;
  coverage: { supported: number; partial: number; gaps: number; notAssessed: number; total: number };
  draft: VariantContent;
  validation: ValidationReport;
};

const REQUIREMENT_HEADING =
  /^(requirements?|qualifications?|minimum qualifications|basic qualifications|preferred qualifications|nice to have|bonus points|what you('|’)ll (need|bring)|what you need|what we(('|’)re| are) looking for|what we (require|value|need|expect)|you (have|bring|might be a fit|should have)|who you are|about you|(the )?ideal candidate|skills|must haves?|technologies we use|(our )?tech stack)\b/i;
const PREFERRED_HEADING = /preferred|nice to have|bonus|plus|what we value|technologies we use|tech stack/i;
const RESPONSIBILITY_HEADING =
  /^(((key|core|primary) )?responsibilities|what you('|’)ll do|the role|about (the )?(role|team|us)|benefits|perks|compensation|salary|(\w+ )?pay range|what we offer|why join|about|to apply|how to apply|life at|equal (employment )?opportunity)/i;
/** Pay and benefits prose that sits inside a qualifications section. */
const COMPENSATION_LINE = /\$\s?\d|\bpay range\b|\bsalary\b|\bcompensation\b|\bequity\b/i;
const PREFERRED_PHRASE = /\b(preferred|nice to have|bonus|an? (strong |big |huge )?plus)\b/i;

/** Requirement lines from a posting: qualification sections first, then any requirement-like bullets. */
export function extractRequirements(description: string): Requirement[] {
  const lines = description.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const requirements: Requirement[] = [];
  let mode: "requirements" | "preferred" | "other" = "other";
  for (const line of lines) {
    const heading = line.replace(/[:：]$/, "");
    if (heading.length < 60 && REQUIREMENT_HEADING.test(heading)) {
      mode = PREFERRED_HEADING.test(heading) ? "preferred" : "requirements";
      continue;
    }
    if (heading.length < 60 && RESPONSIBILITY_HEADING.test(heading)) {
      mode = "other";
      continue;
    }
    const text = isBullet(line) ? stripBullet(line) : line;
    const requirementLike =
      /\b(experience|proficien|familiar|knowledge|degree|understanding|ability to|skilled|expertise|working with)\b/i.test(text);
    if (mode !== "other" || (isBullet(line) && requirementLike)) {
      if (text.split(/\s+/).length < 3 || text.length > 400 || COMPENSATION_LINE.test(text)) continue;
      requirements.push({
        id: `r${requirements.length + 1}`,
        text,
        importance: mode === "preferred" || PREFERRED_PHRASE.test(text) ? "preferred" : "required",
        technologies: findTechnologies(text),
      });
    }
  }
  if (requirements.length === 0) {
    // Unstructured posting: fall back to sentences that state requirements.
    for (const sentence of description.split(/(?<=[.!?])\s+/)) {
      if (/\b(experience (with|in)|proficien|familiar with|knowledge of|degree in)\b/i.test(sentence) && sentence.length < 400) {
        requirements.push({
          id: `r${requirements.length + 1}`,
          text: sentence.trim(),
          importance: PREFERRED_PHRASE.test(sentence) ? "preferred" : "required",
          technologies: findTechnologies(sentence),
        });
      }
    }
  }
  return requirements.slice(0, 40);
}

// Words that appear in most requirement lines and say nothing about the skill.
const GENERIC_TOKENS = new Set(
  "experience experienced ability able familiarity familiar knowledge strong skill skills work working including include such using use similar other etc related relevant proficiency proficient understanding good great excellent solid demonstrated year years plus preferred required must have has will you your we our team teams environment environments like field fields tool tools technical".split(" ")
);
const SOFT_REQUIREMENT =
  /\b(communicat|collaborat|willing|curious|curiosity|passion|self[- ]starter|team player|ownership|ask questions|interpersonal|growth mindset|attention to detail|independent(ly)?|fast[- ]paced|flexib|adaptab|constructive feedback)/i;
const ELIGIBILITY_REQUIREMENT =
  /\b(security clearance|clearance|citizenship|u\.?s\.? citizen|authorized to work|work authorization|sponsorship|background check)\b/i;

/** Light stemming so "structures"/"structure" and "deploying"/"deploy" match. */
export function stemTokens(text: string) {
  const stems = new Set<string>();
  for (const token of contentTokens(text)) {
    if (GENERIC_TOKENS.has(token)) continue;
    stems.add(token.length > 4 ? token.replace(/(ing|ed|es|s)$/, "") : token);
  }
  return stems;
}

export function matchRequirements(requirements: Requirement[], evidence: EvidenceRecord[]): RequirementMatch[] {
  const byKey = new Map(evidence.map((record) => [record.evidenceKey, record]));
  // A bullet inherits technologies its project/role heading states
  // (e.g. "Paxos Consensus System | Java"); both are approved evidence.
  const technologiesOf = (record: EvidenceRecord) => {
    const parent = record.parentKey ? byKey.get(record.parentKey) : undefined;
    return new Set([
      ...(record.fields.technologies ?? []),
      ...findTechnologies(record.statement),
      ...(parent?.fields.technologies ?? []),
    ]);
  };
  const candidates = evidence
    .filter((record) => record.kind !== "identity")
    .map((record) => ({ record, technologies: technologiesOf(record), tokens: stemTokens(record.statement) }));

  return requirements.map((requirement) => {
    const category = ELIGIBILITY_REQUIREMENT.test(requirement.text)
      ? "eligibility"
      : requirement.technologies.length === 0 && SOFT_REQUIREMENT.test(requirement.text)
        ? "soft"
        : "skill";
    if (category !== "skill") {
      return {
        requirement,
        status: "not_assessed" as const,
        missingTechnologies: [],
        evidence: [],
        note:
          category === "eligibility"
            ? "Checked by eligibility rules, not resume evidence"
            : "Soft skill; demonstrate it in your application rather than as a resume claim",
      };
    }

    const requirementTokens = stemTokens(requirement.text);
    const scored = candidates
      .map(({ record, technologies, tokens }) => {
        const techOverlap = requirement.technologies.filter((technology) => technologies.has(technology)).length;
        let shared = 0;
        for (const token of requirementTokens) if (tokens.has(token)) shared += 1;
        const coverage = requirementTokens.size ? shared / requirementTokens.size : 0;
        return { record, technologies, techOverlap, shared, score: techOverlap * 3 + shared + coverage * 3 };
      })
      .filter((entry) => entry.techOverlap > 0 || (entry.shared >= 2 && entry.shared / Math.max(1, requirementTokens.size) >= 0.2))
      .sort((a, b) => b.score - a.score);

    // Demonstrated evidence (bullets, roles, projects, education) and skill
    // lists are ranked separately so a skills line never crowds out a bullet.
    const demonstrated = scored.filter((entry) => entry.record.kind !== "skill").slice(0, 3);
    const listed = scored.filter((entry) => entry.record.kind === "skill").slice(0, 2);
    const covered = new Set(scored.flatMap((entry) => [...entry.technologies]));
    const missingTechnologies = requirement.technologies.filter((technology) => !covered.has(technology));
    const status: RequirementMatch["status"] =
      scored.length === 0
        ? "gap"
        : demonstrated.length > 0 && missingTechnologies.length === 0
          ? "supported"
          : "partial";
    return {
      requirement,
      status,
      missingTechnologies,
      evidence: [...demonstrated, ...listed].map((entry) => ({
        evidenceKey: entry.record.evidenceKey,
        version: entry.record.version,
        statement: entry.record.statement,
        score: Number(entry.score.toFixed(2)),
      })),
    };
  });
}

/** Ranks accomplishment bullets by the requirements they support. */
export function rankBullets(
  matches: RequirementMatch[],
  evidence: EvidenceRecord[],
  description: string
): BulletSuggestion[] {
  const kindOf = new Map(evidence.map((record) => [record.evidenceKey, record.kind]));
  // Education details (coursework, honors) render as lines under the degree,
  // not as ranked bullets.
  const accomplishments = evidence.filter(
    (record) => record.kind === "accomplishment" && record.parentKey && kindOf.get(record.parentKey) !== "education"
  );
  return accomplishments
    .map((record) => {
      let relevance = 0;
      const matched: string[] = [];
      for (const match of matches) {
        const hit = match.evidence.find((entry) => entry.evidenceKey === record.evidenceKey);
        if (!hit) continue;
        relevance += hit.score * (match.requirement.importance === "required" ? 2 : 1);
        matched.push(match.requirement.id);
      }
      if ((record.fields.metrics ?? []).length) relevance += 0.5;
      const { text, rationale } = suggestWording(record, description);
      return {
        evidenceKey: record.evidenceKey,
        version: record.version,
        parentKey: record.parentKey,
        original: record.statement,
        suggested: text,
        relevance: Number(relevance.toFixed(2)),
        matchedRequirements: matched,
        rationale,
      };
    })
    .sort((a, b) => b.relevance - a.relevance);
}

/**
 * Wording changes are limited to using the posting's name for a technology
 * the evidence already names under an alias (e.g. "Postgres" → "PostgreSQL").
 * Nothing is added that the evidence does not state.
 */
export function suggestWording(record: EvidenceRecord, description: string) {
  let text = record.statement;
  const rationale: string[] = [];
  for (const technology of findTechnologies(record.statement)) {
    const inPosting = aliasUsed(description, technology);
    const inEvidence = aliasUsed(text, technology);
    if (!inPosting || !inEvidence) continue;
    if (inPosting.alias.toLowerCase() === inEvidence.alias.toLowerCase()) continue;
    if (inEvidence.alias.length < 2) continue;
    text = `${text.slice(0, inEvidence.index)}${inPosting.alias}${text.slice(inEvidence.index + inEvidence.alias.length)}`;
    rationale.push(`Uses the posting's term "${inPosting.alias}" for ${technology} (evidence says "${inEvidence.alias}")`);
  }
  return { text, rationale };
}

export async function buildSuggestions(
  canonicalJobId: number,
  options: { maxBulletsPerEntry?: number; maxProjects?: number; useJobbie?: boolean } = {}
): Promise<SuggestionResult> {
  const database = getDb();
  const job = database
    .prepare(
      `SELECT c.employer, c.title,
              COALESCE(r.description, j.description_snippet, '') AS description
       FROM canonical_jobs c
       LEFT JOIN job_recommendations r ON r.canonical_job_id = c.id
       LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
       WHERE c.id = ?`
    )
    .get(canonicalJobId) as { employer: string; title: string; description: string } | undefined;
  if (!job) throw new Error("Job not found");
  if (!job.description.trim()) throw new Error("This job has no description yet; it is queued for enrichment");

  const evidence = getApprovedEvidence(database);
  if (evidence.length === 0) throw new Error("No approved evidence. Upload a resume, approve its text, then approve evidence.");

  const requirements = extractRequirements(job.description);
  const matches = matchRequirements(requirements, evidence);
  const bullets = rankBullets(matches, evidence, job.description);
  const draft = composeVariant(evidence, bullets, requirements, {
    maxBulletsPerEntry: options.maxBulletsPerEntry ?? 3,
    maxProjects: options.maxProjects ?? 3,
  });
  const validation = validateResumeText(variantToText(draft), evidence);

  let keywordGaps: SuggestionResult["keywordGaps"] = [];
  if (options.useJobbie) {
    const analysis = (await runJobbie(["ats", "analyze", "--stdin"], {
      jobDescription: job.description,
      resumeText: variantToText(draft),
    }).catch(() => null)) as { missing?: string[] } | null;
    keywordGaps = relevantKeywords(analysis?.missing ?? [], requirements).map((keyword) => ({ keyword, source: "jobbie" as const }));
  }

  // A technology missing from approved evidence may only be awaiting review.
  const pending = new Set(
    listEvidence({ status: "pending" }).flatMap((record) => [...(record.fields.technologies ?? []), ...findTechnologies(record.statement)])
  );
  for (const match of matches) {
    const awaiting = match.missingTechnologies.filter((technology) => pending.has(technology));
    if (awaiting.length) match.pendingTechnologies = awaiting;
  }

  const gaps = matches
    .filter((match) => match.status === "gap" || match.missingTechnologies.length > 0)
    .map((match) => ({ requirement: match.requirement.text, missingTechnologies: match.missingTechnologies }));
  return {
    canonicalJobId,
    job: { employer: job.employer, title: job.title },
    requirements: matches,
    bullets,
    gaps,
    keywordGaps,
    coverage: {
      supported: matches.filter((match) => match.status === "supported").length,
      partial: matches.filter((match) => match.status === "partial").length,
      gaps: matches.filter((match) => match.status === "gap").length,
      notAssessed: matches.filter((match) => match.status === "not_assessed").length,
      total: matches.length,
    },
    draft,
    validation,
  };
}

/**
 * Jobbie's ATS check diffs every word of the posting, including the intro
 * and EEO boilerplate ("thank", "please", "apply."). Keep keywords that are
 * technologies or appear in the requirements themselves.
 */
export function relevantKeywords(keywords: string[], requirements: Requirement[]) {
  const requirementTokens = new Set(requirements.flatMap((requirement) => [...stemTokens(requirement.text)]));
  const kept = new Map<string, string>();
  for (const raw of keywords) {
    const keyword = raw.trim().replace(/^[^\w#+.]+|[.,;:!?)]+$/g, "");
    if (!keyword || kept.has(keyword.toLowerCase())) continue;
    const isTechnology = findTechnologies(keyword).length > 0;
    const inRequirements = [...stemTokens(keyword)].some((token) => requirementTokens.has(token));
    if (isTechnology || inRequirements) kept.set(keyword.toLowerCase(), keyword);
  }
  return [...kept.values()];
}

/**
 * Lays out a variant: experiences stay chronological (as on the source
 * resume), bullets within each entry are ordered by relevance, projects are
 * ranked by relevance, and skills put the posting's technologies first.
 */
export function composeVariant(
  evidence: EvidenceRecord[],
  bullets: BulletSuggestion[],
  requirements: Requirement[],
  limits: { maxBulletsPerEntry: number; maxProjects: number; selectedKeys?: Set<string> }
): VariantContent {
  const cite = (record: EvidenceRecord): Citation => ({ evidenceKey: record.evidenceKey, version: record.version });
  const byParent = new Map<string, BulletSuggestion[]>();
  for (const bullet of bullets) {
    if (!bullet.parentKey) continue;
    if (limits.selectedKeys && !limits.selectedKeys.has(bullet.evidenceKey)) continue;
    byParent.set(bullet.parentKey, [...(byParent.get(bullet.parentKey) ?? []), bullet]);
  }
  const entryFor = (record: EvidenceRecord): VariantEntry => {
    const chosen = (byParent.get(record.evidenceKey) ?? []).slice(0, limits.maxBulletsPerEntry);
    const supporting = evidence.filter((item) => item.parentKey === record.evidenceKey && item.kind === "accomplishment");
    // Education details (coursework) are not ranked bullets; keep them as lines.
    return {
      evidence: cite(record),
      heading: record.statement.replace(record.fields.dateText ?? "\u0000", "").replace(/\s{2,}|\s+[|,–-]\s*$/g, " ").trim(),
      dates: record.fields.dateText,
      bullets:
        record.kind === "education"
          ? []
          : chosen.map((bullet) => ({ text: bullet.suggested, citations: [{ evidenceKey: bullet.evidenceKey, version: bullet.version }] })),
      lines: record.kind === "education" ? supporting.map((item) => ({ text: item.statement, citations: [cite(item)] })) : undefined,
    };
  };

  const identity = evidence.filter((record) => record.kind === "identity");
  const name = identity.find((record) => record.fields.field === "name");
  const contacts = identity.filter((record) => record.fields.field === "email" || record.fields.field === "link" || record.fields.field === "phone");
  const summary = identity.find((record) => record.fields.field === "summary");

  const experiences = evidence.filter((record) => record.kind === "experience").map(entryFor);
  const projectScore = (record: EvidenceRecord) =>
    (byParent.get(record.evidenceKey) ?? []).reduce((total, bullet) => total + bullet.relevance, 0);
  const projects = evidence
    .filter((record) => record.kind === "project")
    .sort((a, b) => projectScore(b) - projectScore(a))
    .slice(0, limits.maxProjects)
    .map(entryFor)
    .filter((entry) => entry.bullets.length > 0);
  const education = evidence.filter((record) => record.kind === "education").map(entryFor);

  const wanted = new Set(requirements.flatMap((requirement) => requirement.technologies));
  const skillGroups = new Map<string, EvidenceRecord[]>();
  for (const skill of evidence.filter((record) => record.kind === "skill")) {
    const label = skill.fields.category ?? "Skills";
    skillGroups.set(label, [...(skillGroups.get(label) ?? []), skill]);
  }
  const skillLines = [...skillGroups.entries()].map(([label, skills]) => {
    const ordered = skills
      .map((skill, index) => ({ skill, index, wanted: (skill.fields.technologies ?? []).some((technology) => wanted.has(technology)) }))
      .sort((a, b) => Number(b.wanted) - Number(a.wanted) || a.index - b.index)
      .map((entry) => entry.skill);
    return { label, text: ordered.map((skill) => skill.statement).join(", "), citations: ordered.map(cite) };
  });

  return {
    name: name?.statement ?? "",
    contact: contacts.map((record) => record.statement).join("  |  "),
    summary: summary ? { text: summary.statement, citations: [cite(summary)] } : undefined,
    sections: [
      { heading: "Experience", entries: experiences },
      { heading: "Projects", entries: projects },
      { heading: "Education", entries: education },
      { heading: "Technical Skills", lines: skillLines },
    ].filter((section) => (section.entries?.length ?? 0) > 0 || (section.lines?.length ?? 0) > 0),
  };
}

/** Plain-text rendering in reading order; also what export checks compare against. */
export function variantToText(content: VariantContent) {
  const lines: string[] = [content.name, content.contact];
  if (content.summary) lines.push(content.summary.text);
  for (const section of content.sections) {
    lines.push(section.heading.toUpperCase());
    for (const entry of section.entries ?? []) {
      lines.push(entry.dates ? `${entry.heading}  ${entry.dates}` : entry.heading);
      for (const bullet of entry.bullets) lines.push(`• ${bullet.text}`);
      for (const line of entry.lines ?? []) lines.push(line.text);
    }
    for (const line of section.lines ?? []) lines.push(line.label ? `${line.label}: ${line.text}` : line.text);
  }
  return lines.filter(Boolean).join("\n");
}

/** The claims a variant must preserve through export, in reading order. */
export function variantClaims(content: VariantContent) {
  return variantToText(content)
    .split("\n")
    .map((line) => (isBullet(line) ? stripBullet(line) : line))
    .filter((line) => line && !sectionKindFor(line));
}
