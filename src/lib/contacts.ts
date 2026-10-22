// Contacts at employers. A contact is only stored with the place it was found
// (a posting, an employer team page, or the user's own note) and a verbatim
// excerpt, so every name or address can be traced back to its source.
// Contacts named in a posting are confirmed for that role; employer-level
// contacts (team pages) are shown beside a role but flagged as uncertain.

import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { htmlToText } from "@/lib/job-board-sync";
import { normalizeEmployerKey } from "@/lib/job-identity";

export type ContactRelevance = "recruiter" | "hiring_manager" | "team_member" | "recruiting_inbox" | "other";
export type ContactSourceKind = "posting" | "team_page" | "user";
export type ContactConfidence = "confirmed" | "uncertain";

export type ContactCandidate = {
  name?: string;
  title?: string;
  email?: string;
  relevance: ContactRelevance;
  confidence: ContactConfidence;
  excerpt: string;
  matchNote?: string;
};

export type ContactSource = {
  id: number;
  canonicalJobId?: number;
  sourceKind: ContactSourceKind;
  sourceUrl?: string;
  excerpt: string;
  seenAt: number;
};

export type Contact = {
  id: number;
  employer: string;
  employerKey: string;
  canonicalJobId?: number;
  name?: string;
  title?: string;
  email?: string;
  profileUrl?: string;
  relevance: ContactRelevance;
  sourceKind: ContactSourceKind;
  sourceUrl?: string;
  sourceExcerpt: string;
  verifiedAt: number;
  confidence: ContactConfidence;
  matchNote?: string;
  archivedAt?: number;
  sources: ContactSource[];
};

/** A contact as it relates to one role. */
export type JobContact = Contact & {
  roleMatch: "named_in_posting" | "added_for_role" | "employer";
  /** True when the user should confirm this person is relevant to the role. */
  uncertain: boolean;
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const PERSON_NAME = "[A-Z][a-zA-Z'’-]+(?:\\s+(?:[A-Z]\\.|[A-Z][a-zA-Z'’-]+)){1,3}";
const ROLE_LABEL = caseInsensitive(
  "(?:technical\\s+|university\\s+|campus\\s+|lead\\s+|senior\\s+)?(?:recruiter|recruiting\\s+(?:contact|partner|coordinator)|talent\\s+(?:acquisition\\s+)?(?:partner|specialist|lead|contact)|sourcer|hiring\\s+manager|engineering\\s+manager|point\\s+of\\s+contact)"
);
const LABELED_CONTACT = new RegExp(
  `(${ROLE_LABEL})\\s*(?::|-|–|—|is)\\s*(${PERSON_NAME})(?:\\s*[,(]\\s*(${EMAIL.source})\\)?)?`,
  "g"
);
const REACH_OUT = new RegExp(
  `${caseInsensitive("(?:reach out to|contact|email|e-mail|message|questions[^.]{0,40}?to)")}\\s+(${PERSON_NAME})(?:,\\s*(?:our|the)?\\s*([A-Za-z ]{3,50}?),)?\\s*(?:at|via|:|\\()\\s*(${EMAIL.source})`,
  "g"
);
// Shared mailboxes worth contacting about a role.
const RECRUITING_INBOX = /^(careers?|jobs|recruit(ing|ers?|ment)?|talent|university|campus|internships?|hiring|apply|people|team|hr)\b/i;
// Addresses that exist for compliance, not outreach.
const NON_OUTREACH_CONTEXT =
  /accommodat|disabilit|eeo|equal (employment )?opportunit|privacy|gdpr|data protection|reasonable adjust|benefits|payroll|fraud|scam|phishing|unsubscribe|reply (help|stop)|text messag|sms|msg (&|and) data|support (&|and) rates/i;
const NON_OUTREACH_LOCAL = /^(no-?reply|donotreply|privacy|accommodations?|eeo|legal|security|abuse|support|info|press|media|benefits|payroll)\b/i;
const NOT_A_NAME = /^(the|our|your|this|a|an|we|please|apply|team|us|hiring|recruiting|talent|human)\b/i;

/**
 * Names must start with a capital, so the surrounding labels are matched
 * case-insensitively by expanding letters rather than with the `i` flag.
 */
function caseInsensitive(pattern: string) {
  let result = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      result += char + pattern[index + 1];
      index += 1;
    } else if (/[a-z]/i.test(char)) {
      result += `[${char.toLowerCase()}${char.toUpperCase()}]`;
    } else {
      result += char;
    }
  }
  return result;
}

/** Contacts explicitly present in posting text. Pure; never guesses names from addresses. */
export function extractPostingContacts(text: string): ContactCandidate[] {
  const found = new Map<string, ContactCandidate>();
  const add = (candidate: ContactCandidate) => {
    const key = dedupeKeyFor(candidate);
    if (!key) return;
    const existing = found.get(key);
    // Keep the richest version of the same person.
    if (!existing || (!existing.name && candidate.name) || (!existing.title && candidate.title)) {
      found.set(key, { ...existing, ...candidate, name: candidate.name ?? existing?.name, title: candidate.title ?? existing?.title });
    }
  };

  for (const match of text.matchAll(LABELED_CONTACT)) {
    const name = cleanName(match[2]);
    if (!name) continue;
    const label = match[1];
    add({
      name,
      title: titleCase(label),
      email: match[3]?.toLowerCase(),
      relevance: relevanceFor(label),
      confidence: "confirmed",
      excerpt: sentenceAround(text, match.index ?? 0),
    });
  }
  for (const match of text.matchAll(REACH_OUT)) {
    const name = cleanName(match[1]);
    if (!name) continue;
    const context = sentenceAround(text, match.index ?? 0);
    if (NON_OUTREACH_CONTEXT.test(context)) continue;
    add({
      name,
      title: match[2]?.trim(),
      email: match[3].toLowerCase(),
      relevance: match[2] ? relevanceFor(match[2]) : /recruit|talent/i.test(context) ? "recruiter" : "other",
      confidence: "confirmed",
      excerpt: context,
    });
  }

  const named = new Set([...found.values()].map((candidate) => candidate.email).filter(Boolean));
  for (const match of text.matchAll(EMAIL)) {
    const email = match[0].toLowerCase().replace(/\.$/, "");
    if (named.has(email)) continue;
    const local = email.split("@")[0];
    const context = sentenceAround(text, match.index ?? 0);
    if (NON_OUTREACH_LOCAL.test(local) || NON_OUTREACH_CONTEXT.test(context)) continue;
    const inbox = RECRUITING_INBOX.test(local);
    add({
      email,
      relevance: inbox ? "recruiting_inbox" : /recruit|talent/i.test(context) ? "recruiter" : "other",
      // An unnamed personal address is real (it is in the posting) but we
      // cannot say whose it is or what they do.
      confidence: inbox ? "confirmed" : "uncertain",
      matchNote: inbox ? undefined : "Address appears in the posting without a name or role",
      excerpt: context,
    });
  }
  return [...found.values()];
}

/**
 * People listed on an employer page with a recruiting or hiring role, either
 * as "Name - Title" on one line or a name line next to a title line.
 */
export function extractTeamPageContacts(text: string): ContactCandidate[] {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const role = new RegExp(`\\b(${ROLE_LABEL}|talent acquisition|university recruiting|campus recruiting|recruiting lead|head of talent)\\b`, "i");
  const nameOnly = new RegExp(`^${PERSON_NAME}$`);
  const combined = new RegExp(`^(${PERSON_NAME})\\s*(?:,|-|–|—|\\|)\\s*(.{3,80})$`);
  const results = new Map<string, ContactCandidate>();

  lines.forEach((line, index) => {
    if (line.length > 100) return;
    const inline = line.match(combined);
    if (inline && role.test(inline[2]) && cleanName(inline[1])) {
      const candidate = teamCandidate(cleanName(inline[1])!, inline[2], line);
      results.set(dedupeKeyFor(candidate)!, candidate);
      return;
    }
    // Title lines such as "University Recruiting Lead" also look like names, so
    // the role test decides.
    if (!role.test(line)) return;
    for (const neighbor of [lines[index - 1], lines[index + 1]]) {
      if (neighbor && nameOnly.test(neighbor) && !role.test(neighbor) && cleanName(neighbor)) {
        const candidate = teamCandidate(cleanName(neighbor)!, line, `${neighbor}\n${line}`);
        results.set(dedupeKeyFor(candidate)!, candidate);
        break;
      }
    }
  });
  return [...results.values()];
}

function teamCandidate(name: string, title: string, excerpt: string): ContactCandidate {
  return {
    name,
    title: title.trim(),
    relevance: relevanceFor(title),
    confidence: "uncertain",
    matchNote: "Listed on an employer page, not named in a posting; confirm they hire for this role",
    excerpt,
  };
}

/** Scans every source record of a canonical job for contacts. */
export function discoverContactsForJob(canonicalJobId: number, database: Database.Database = getDb(), now = Date.now()) {
  const sources = database
    .prepare(
      `SELECT j.id, j.url, j.employer, j.company, COALESCE(r.description, j.description_snippet, '') AS description
       FROM monitored_jobs j
       LEFT JOIN job_recommendations r ON r.monitored_job_id = j.id
       WHERE j.canonical_job_id = ?`
    )
    .all(canonicalJobId) as Array<{ id: number; url: string; employer: string | null; company: string; description: string }>;
  const job = getCanonicalEmployer(database, canonicalJobId);
  let created = 0;
  let seen = 0;
  const transaction = database.transaction(() => {
    for (const source of sources) {
      for (const candidate of extractPostingContacts(source.description)) {
        const result = upsertContact(database, {
          employer: job.employer,
          canonicalJobId,
          sourceKind: "posting",
          sourceUrl: source.url,
          candidate,
          now,
        });
        if (result.created) created += 1;
        else seen += 1;
      }
    }
  });
  transaction();
  return { created, seen };
}

/** Posting scan over active recommendations; cheap because it reads stored text. */
export function discoverPostingContacts(options: { limit?: number } = {}, database: Database.Database = getDb()) {
  const rows = database
    .prepare(
      `SELECT c.id FROM canonical_jobs c
       JOIN job_recommendations r ON r.canonical_job_id = c.id
       WHERE c.merged_into_id IS NULL AND r.status = 'active' AND c.availability <> 'closed'
       ORDER BY c.score DESC LIMIT ?`
    )
    .all(options.limit ?? 1000) as Array<{ id: number }>;
  let created = 0;
  for (const row of rows) created += discoverContactsForJob(row.id, database).created;
  return { scanned: rows.length, created };
}

/**
 * Fetches an employer page (team, recruiting, or university page) and stores
 * the recruiting contacts it lists as employer-level, uncertain matches.
 */
export async function discoverContactsFromPage(
  input: { url: string; employer: string; canonicalJobId?: number },
  fetchImpl: typeof fetch = fetch,
  database: Database.Database = getDb()
) {
  const url = new URL(input.url);
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http(s) pages can be scanned");
  const response = await fetchImpl(url, { headers: { "User-Agent": "job-search-monitor/1.0" }, redirect: "follow" });
  if (!response.ok) throw new Error(`Page returned HTTP ${response.status}`);
  const text = htmlToText(await response.text());
  const candidates = extractTeamPageContacts(text);
  const domainNote = domainMatchesEmployer(url.hostname, input.employer)
    ? undefined
    : `Page domain ${url.hostname} does not match ${input.employer}`;
  const now = Date.now();
  let created = 0;
  const transaction = database.transaction(() => {
    for (const candidate of candidates) {
      const result = upsertContact(database, {
        employer: input.employer,
        canonicalJobId: undefined,
        sourceKind: "team_page",
        sourceUrl: url.toString(),
        candidate: domainNote ? { ...candidate, matchNote: [candidate.matchNote, domainNote].filter(Boolean).join(". ") } : candidate,
        now,
      });
      if (result.created) created += 1;
    }
  });
  transaction();
  return { found: candidates.length, created };
}

/** A contact the user knows about. A source URL or a note on where it came from is required. */
export function addUserContact(
  input: {
    employer?: string;
    canonicalJobId?: number;
    name?: string;
    title?: string;
    email?: string;
    profileUrl?: string;
    relevance?: ContactRelevance;
    sourceUrl?: string;
    note?: string;
  },
  database: Database.Database = getDb()
) {
  const name = input.name?.trim() || undefined;
  const email = input.email?.trim().toLowerCase() || undefined;
  if (!name && !email) throw new Error("A contact needs a name or an email address");
  if (email && !new RegExp(`^${EMAIL.source}$`).test(email)) throw new Error("Email address is not valid");
  const sourceUrl = input.sourceUrl?.trim() || input.profileUrl?.trim() || undefined;
  const note = input.note?.trim();
  if (!sourceUrl && !note) throw new Error("Record where this contact came from: a source URL or a note");
  if (sourceUrl) new URL(sourceUrl);

  const employer = input.canonicalJobId
    ? getCanonicalEmployer(database, input.canonicalJobId).employer
    : input.employer?.trim();
  if (!employer) throw new Error("A contact needs an employer or a job");
  const result = upsertContact(database, {
    employer,
    canonicalJobId: input.canonicalJobId,
    sourceKind: "user",
    sourceUrl,
    profileUrl: input.profileUrl?.trim() || undefined,
    candidate: {
      name,
      title: input.title?.trim() || undefined,
      email,
      relevance: input.relevance ?? (input.title ? relevanceFor(input.title) : "other"),
      confidence: "confirmed",
      excerpt: note || `Added by user from ${sourceUrl}`,
    },
    now: Date.now(),
  });
  return getContact(result.id, database)!;
}

export function updateContact(
  id: number,
  changes: { confidence?: ContactConfidence; relevance?: ContactRelevance; archived?: boolean; title?: string; profileUrl?: string },
  database: Database.Database = getDb()
) {
  const contact = getContact(id, database);
  if (!contact) throw new Error("Contact not found");
  const now = Date.now();
  database
    .prepare(
      `UPDATE contacts SET confidence = ?, relevance = ?, title = ?, profile_url = ?, archived_at = ?,
         match_note = CASE WHEN ? = 'confirmed' THEN NULL ELSE match_note END, updated_at = ?
       WHERE id = ?`
    )
    .run(
      changes.confidence ?? contact.confidence,
      changes.relevance ?? contact.relevance,
      changes.title ?? contact.title ?? null,
      changes.profileUrl ?? contact.profileUrl ?? null,
      changes.archived === undefined ? (contact.archivedAt ?? null) : changes.archived ? now : null,
      changes.confidence ?? "",
      now,
      id
    );
  return getContact(id, database)!;
}

/**
 * Re-checks a contact against its source page. Found again: the verification
 * date moves forward. Gone: the contact is downgraded to uncertain. A failed
 * fetch changes nothing, matching how listings are verified.
 */
export async function recheckContact(id: number, fetchImpl: typeof fetch = fetch, database: Database.Database = getDb()) {
  const contact = getContact(id, database);
  if (!contact) throw new Error("Contact not found");
  if (!contact.sourceUrl) return { result: "skipped" as const, reason: "No source URL to check" };
  let text: string;
  try {
    const response = await fetchImpl(contact.sourceUrl, { headers: { "User-Agent": "job-search-monitor/1.0" } });
    if (!response.ok) return { result: "inconclusive" as const, reason: `HTTP ${response.status}` };
    text = htmlToText(await response.text());
  } catch (error) {
    return { result: "inconclusive" as const, reason: error instanceof Error ? error.message : "Network error" };
  }
  const haystack = text.toLowerCase();
  const present = [contact.email, contact.name].some((value) => value && haystack.includes(value.toLowerCase()));
  const now = Date.now();
  if (present) {
    database.prepare("UPDATE contacts SET verified_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    return { result: "found" as const };
  }
  database
    .prepare("UPDATE contacts SET confidence = 'uncertain', match_note = ?, updated_at = ? WHERE id = ?")
    .run(`Not found at the source on ${new Date(now).toISOString().slice(0, 10)}`, now, id);
  return { result: "missing" as const };
}

export function getContact(id: number, database: Database.Database = getDb()): Contact | null {
  const row = database.prepare("SELECT * FROM contacts WHERE id = ?").get(id) as ContactRow | undefined;
  return row ? mapContact(row, sourcesFor(database, [row.id]).get(row.id) ?? []) : null;
}

export function listContacts(options: { employer?: string; includeArchived?: boolean } = {}, database: Database.Database = getDb()) {
  const rows = database
    .prepare(
      `SELECT * FROM contacts
       WHERE (? IS NULL OR employer_key = ?) AND (? = 1 OR archived_at IS NULL)
       ORDER BY employer, name`
    )
    .all(
      options.employer ? normalizeEmployerKey(options.employer) : null,
      options.employer ? normalizeEmployerKey(options.employer) : null,
      options.includeArchived ? 1 : 0
    ) as ContactRow[];
  const sources = sourcesFor(database, rows.map((row) => row.id));
  return rows.map((row) => mapContact(row, sources.get(row.id) ?? []));
}

/**
 * Contacts for a role: anyone named in one of its postings first, then
 * employer-level contacts flagged as uncertain matches for this role.
 */
export function listContactsForJob(canonicalJobId: number, database: Database.Database = getDb()): JobContact[] {
  const job = getCanonicalEmployer(database, canonicalJobId);
  const jobIds = canonicalFamily(database, canonicalJobId);
  const contacts = listContacts({ employer: job.employer }, database);
  return contacts
    .map((contact): JobContact => {
      const forRole = contact.sources.filter((source) => source.canonicalJobId && jobIds.includes(source.canonicalJobId));
      const roleMatch = forRole.some((source) => source.sourceKind === "posting")
        ? "named_in_posting"
        : forRole.length
          ? "added_for_role"
          : "employer";
      return { ...contact, roleMatch, uncertain: contact.confidence === "uncertain" || roleMatch === "employer" };
    })
    .sort(
      (a, b) =>
        Number(a.uncertain) - Number(b.uncertain) ||
        RELEVANCE_ORDER.indexOf(a.relevance) - RELEVANCE_ORDER.indexOf(b.relevance) ||
        (a.name ?? a.email ?? "").localeCompare(b.name ?? b.email ?? "")
    );
}

const RELEVANCE_ORDER: ContactRelevance[] = ["recruiter", "hiring_manager", "recruiting_inbox", "team_member", "other"];

/** The canonical job plus any jobs merged into it. */
export function canonicalFamily(database: Database.Database, canonicalJobId: number) {
  const ids = [canonicalJobId];
  for (let index = 0; index < ids.length; index += 1) {
    const merged = database.prepare("SELECT id FROM canonical_jobs WHERE merged_into_id = ?").all(ids[index]) as Array<{ id: number }>;
    for (const row of merged) if (!ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

function upsertContact(
  database: Database.Database,
  input: {
    employer: string;
    canonicalJobId?: number;
    sourceKind: ContactSourceKind;
    sourceUrl?: string;
    profileUrl?: string;
    candidate: ContactCandidate;
    now: number;
  }
) {
  const { candidate, now } = input;
  const employerKey = normalizeEmployerKey(input.employer);
  const dedupeKey = dedupeKeyFor(candidate);
  if (!dedupeKey) throw new Error("A contact needs a name or an email address");
  let existing = database
    .prepare("SELECT * FROM contacts WHERE employer_key = ? AND dedupe_key = ?")
    .get(employerKey, dedupeKey) as ContactRow | undefined;
  // The same person found once by name and once with an address.
  if (!existing && candidate.email && candidate.name) {
    existing = database
      .prepare("SELECT * FROM contacts WHERE employer_key = ? AND dedupe_key = ?")
      .get(employerKey, `name:${collapseName(candidate.name)}`) as ContactRow | undefined;
  }

  let id: number;
  let created = false;
  if (existing) {
    id = existing.id;
    // A posting that names the person upgrades a team-page sighting; nothing
    // a scan finds downgrades a confirmation.
    const confidence = existing.confidence === "confirmed" || candidate.confidence === "confirmed" ? "confirmed" : "uncertain";
    database
      .prepare(
        `UPDATE contacts SET
           name = COALESCE(name, ?), title = COALESCE(title, ?), email = COALESCE(email, ?),
           profile_url = COALESCE(profile_url, ?), dedupe_key = ?,
           canonical_job_id = COALESCE(canonical_job_id, ?),
           confidence = ?, match_note = CASE WHEN ? = 'confirmed' THEN NULL ELSE match_note END,
           relevance = CASE WHEN relevance = 'other' THEN ? ELSE relevance END,
           verified_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        candidate.name ?? null,
        candidate.title ?? null,
        candidate.email ?? null,
        input.profileUrl ?? null,
        candidate.email ? `email:${candidate.email}` : existing.dedupe_key,
        input.canonicalJobId ?? null,
        confidence,
        confidence,
        candidate.relevance,
        now,
        now,
        id
      );
  } else {
    const result = database
      .prepare(
        `INSERT INTO contacts (
           created_at, updated_at, employer, employer_key, canonical_job_id, dedupe_key, name, title, email,
           profile_url, relevance, source_kind, source_url, source_excerpt, verified_at, confidence, match_note
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        now,
        now,
        input.employer,
        employerKey,
        input.canonicalJobId ?? null,
        dedupeKey,
        candidate.name ?? null,
        candidate.title ?? null,
        candidate.email ?? null,
        input.profileUrl ?? null,
        candidate.relevance,
        input.sourceKind,
        input.sourceUrl ?? null,
        candidate.excerpt,
        now,
        candidate.confidence,
        candidate.matchNote ?? null
      );
    id = Number(result.lastInsertRowid);
    created = true;
  }

  const seenSource = database
    .prepare(
      `SELECT id FROM contact_sources
       WHERE contact_id = ? AND source_kind = ? AND COALESCE(source_url, '') = ? AND COALESCE(canonical_job_id, 0) = ?`
    )
    .get(id, input.sourceKind, input.sourceUrl ?? "", input.canonicalJobId ?? 0) as { id: number } | undefined;
  if (seenSource) {
    database.prepare("UPDATE contact_sources SET seen_at = ?, excerpt = ? WHERE id = ?").run(now, candidate.excerpt, seenSource.id);
  } else {
    database
      .prepare(
        `INSERT INTO contact_sources (contact_id, canonical_job_id, source_kind, source_url, excerpt, seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.canonicalJobId ?? null, input.sourceKind, input.sourceUrl ?? null, candidate.excerpt, now);
  }
  return { id, created };
}

type ContactRow = {
  id: number;
  employer: string;
  employer_key: string;
  canonical_job_id: number | null;
  dedupe_key: string;
  name: string | null;
  title: string | null;
  email: string | null;
  profile_url: string | null;
  relevance: ContactRelevance;
  source_kind: ContactSourceKind;
  source_url: string | null;
  source_excerpt: string;
  verified_at: number;
  confidence: ContactConfidence;
  match_note: string | null;
  archived_at: number | null;
};

function mapContact(row: ContactRow, sources: ContactSource[]): Contact {
  return {
    id: row.id,
    employer: row.employer,
    employerKey: row.employer_key,
    canonicalJobId: row.canonical_job_id ?? undefined,
    name: row.name ?? undefined,
    title: row.title ?? undefined,
    email: row.email ?? undefined,
    profileUrl: row.profile_url ?? undefined,
    relevance: row.relevance,
    sourceKind: row.source_kind,
    sourceUrl: row.source_url ?? undefined,
    sourceExcerpt: row.source_excerpt,
    verifiedAt: row.verified_at,
    confidence: row.confidence,
    matchNote: row.match_note ?? undefined,
    archivedAt: row.archived_at ?? undefined,
    sources,
  };
}

function sourcesFor(database: Database.Database, contactIds: number[]) {
  const result = new Map<number, ContactSource[]>();
  if (contactIds.length === 0) return result;
  const rows = database
    .prepare(
      `SELECT * FROM contact_sources WHERE contact_id IN (SELECT value FROM json_each(?)) ORDER BY seen_at DESC`
    )
    .all(JSON.stringify(contactIds)) as Array<{
    id: number;
    contact_id: number;
    canonical_job_id: number | null;
    source_kind: ContactSourceKind;
    source_url: string | null;
    excerpt: string;
    seen_at: number;
  }>;
  for (const row of rows) {
    const list = result.get(row.contact_id) ?? [];
    list.push({
      id: row.id,
      canonicalJobId: row.canonical_job_id ?? undefined,
      sourceKind: row.source_kind,
      sourceUrl: row.source_url ?? undefined,
      excerpt: row.excerpt,
      seenAt: row.seen_at,
    });
    result.set(row.contact_id, list);
  }
  return result;
}

function getCanonicalEmployer(database: Database.Database, canonicalJobId: number) {
  const job = database
    .prepare("SELECT employer, employer_key FROM canonical_jobs WHERE id = ?")
    .get(canonicalJobId) as { employer: string; employer_key: string } | undefined;
  if (!job) throw new Error("Job not found");
  return job;
}

function dedupeKeyFor(candidate: Pick<ContactCandidate, "name" | "email">) {
  if (candidate.email) return `email:${candidate.email.toLowerCase()}`;
  if (candidate.name) return `name:${collapseName(candidate.name)}`;
  return null;
}

function collapseName(name: string) {
  return name.toLowerCase().replace(/[^a-z\s]/g, "").replace(/\s+/g, " ").trim();
}

function cleanName(value: string | undefined) {
  if (!value) return undefined;
  const name = value.trim().replace(/[.,;:]+$/, "");
  if (NOT_A_NAME.test(name) || name.split(/\s+/).length > 4) return undefined;
  return name;
}

export function relevanceFor(label: string): ContactRelevance {
  if (/recruit|talent|sourc/i.test(label)) return "recruiter";
  if (/manager|director|head of|lead/i.test(label)) return "hiring_manager";
  if (/engineer|developer|scientist/i.test(label)) return "team_member";
  return "other";
}

function titleCase(value: string) {
  return value.replace(/\s+/g, " ").trim().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function sentenceAround(text: string, index: number) {
  const start = Math.max(text.lastIndexOf("\n", index), text.lastIndexOf(". ", index) + 1, 0);
  const endCandidates = [text.indexOf("\n", index), text.indexOf(". ", index)].filter((value) => value >= 0);
  const end = endCandidates.length ? Math.min(...endCandidates) + 1 : text.length;
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 300);
}

function domainMatchesEmployer(hostname: string, employer: string) {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  const key = normalizeEmployerKey(employer).replace(/[^a-z0-9]/g, "");
  return key.length > 0 && host.replace(/[^a-z0-9.]/g, "").split(".").some((part) => part.length > 2 && (key.includes(part) || part.includes(key)));
}
