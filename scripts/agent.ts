// Read-only view of the job search for agents (and humans at a terminal).
// Prints JSON; never writes anything. See AGENTS.md.
//
// Usage: npm run agent -- <command> [flags]
//   status                          today's numbers, sync health, what needs attention
//   matches [--limit=20] [--area=washington|seattle|all] [--role=<kind>] [--size=smaller]
//   applications [--open]           --open: no outcome recorded yet
//   mail                            assessments and interviews to act on; replies waiting for confirmation;
//                                   applications the mail shows that were never logged
//   leads [--area=local|local_remote|all] [--source=hn|form_d] [--entry] [--status=new|tracked|dismissed] [--limit=30]
//   hn [--area=local|local_remote|all] [--thread=<month>|all] [--entry] [--q=<text>] [--limit=30]
//                                   Hacker News "Who is hiring?" posts: roles, pay, where to apply, every link
//   companies [--active]
//   health                          per-company sync freshness and failures
//   job <canonicalJobId>            one posting in full: description, requirements vs approved facts, contacts
//   contacts [--employer=<name>]    saved people and recruiting inboxes
//   facts                           approved resume facts (what drafts and tailored resumes may claim)
//   funnel [--by=source|channel|role_type|variant|outreach]
//   referrals                       who to ask for a referral next: one step per company, with people searches
//   targets                         target companies: matches, history, saved people, people searches
//   brief                           a short Markdown digest to paste into a phone assistant (prints Markdown)

import { loadEnvConfig } from "@next/env";
import { listApplications } from "../src/lib/applications";
import { listContacts, listContactsForJob } from "../src/lib/contacts";
import { getDb } from "../src/lib/db";
import { getApprovedEvidence } from "../src/lib/evidence-bank";
import { FUNNEL_DIMENSIONS, getFunnelReport, type FunnelDimension } from "../src/lib/funnel-analytics";
import { extractRequirements, matchRequirements } from "../src/lib/resume-suggestions";
import { getReferralPlan } from "../src/lib/referrals";
import { listTargets } from "../src/lib/targets";
import { parseEmployerSize } from "../src/lib/employer-size";
import { LEAD_AREAS, listLeads, type LeadArea, type LeadStatus, type SignalSource } from "../src/lib/company-signals";
import { HN_AREAS, listHnPosts, listHnThreads, type HnArea } from "../src/lib/hn-hiring";
import { getRecommendations, getSyncHealth, listCompanies } from "../src/lib/job-store";
import { localCalendarDate } from "../src/lib/local-date";
import { LOCATION_AREAS, type LocationArea } from "../src/lib/location-area";
import { listMailAlerts } from "../src/lib/mail-alerts";
import { listMailSuggestions } from "../src/lib/mail-outcomes";
import { listUnloggedApplications } from "../src/lib/mail-unlogged";
import { getTodaySummary } from "../src/lib/today-summary";
import type { RoleKind } from "../src/lib/role-kind";

loadEnvConfig(process.cwd());

const COMMANDS: Record<string, () => unknown> = {
  status() {
    const today = getTodaySummary({});
    const health = getSyncHealth();
    const leads = listLeads({ area: "local_remote", limit: 1000 });
    return {
      today,
      sync: { ...health.totals, lastRunAt: iso(health.recentRuns[0]?.startedAt) },
      leads: { new: leads.length, entryLevel: leads.filter((lead) => lead.entryLevel).length, local: leads.filter((lead) => lead.local).length },
      actionNeeded: listMailAlerts().map(alertView),
    };
  },

  matches() {
    const area = (flag("area") ?? "all") as LocationArea;
    if (!LOCATION_AREAS.includes(area)) throw new Error(`--area must be one of ${LOCATION_AREAS.join(", ")}`);
    return getRecommendations({
      status: "active",
      limit: number("limit", 20),
      area,
      roleKind: (flag("role") ?? "all") as RoleKind,
      employerSize: parseEmployerSize(flag("size") ?? null),
      groupRepeats: true,
    }).map((match) => ({
      id: match._id,
      canonicalJobId: match.canonicalJobId,
      employer: match.employer ?? match.company,
      title: match.title,
      location: match.location,
      url: match.url,
      score: match.score,
      rank: match.rank,
      why: match.rankNotes?.length ? match.rankNotes : match.scoreReasons,
      eligibility: match.eligibilityStatus,
      postedAt: iso(match.postedAt),
      firstSeenAt: iso(match.firstSeenAt),
      people: match.people,
      emailShowsApplied: match.appliedInMail ? iso(match.appliedInMail.appliedAt ?? match.appliedInMail.rejectedAt) : undefined,
      sameTitle: match.openings?.map((opening) => ({ canonicalJobId: opening.canonicalJobId, location: opening.location, url: opening.url })),
    }));
  },

  applications() {
    const open = has("open");
    return listApplications()
      .map((application) => ({
        id: application.id,
        employer: application.employer,
        title: application.title,
        submittedAt: iso(application.submittedAt),
        channel: application.applicationChannel,
        outcomes: application.events
          .filter((event) => event.eventType !== "submitted")
          .map((event) => ({ type: event.eventType, at: iso(event.occurredAt), source: event.source })),
      }))
      .filter((application) => !open || application.outcomes.length === 0);
  },

  mail() {
    return {
      actionNeeded: listMailAlerts().map(alertView),
      toConfirm: listMailSuggestions(),
      neverLogged: listUnloggedApplications().map((suggestion) => ({
        id: suggestion.id,
        employer: suggestion.employer,
        title: suggestion.title || undefined,
        appliedAt: iso(suggestion.appliedAt),
        rejectedAt: iso(suggestion.rejectedAt),
        savedPosting: suggestion.posting?.title,
      })),
    };
  },

  hn() {
    const area = (flag("area") ?? "local_remote") as HnArea;
    if (!HN_AREAS.includes(area)) throw new Error(`--area must be one of ${HN_AREAS.join(", ")}`);
    const threads = listHnThreads();
    const thread = flag("thread") ?? threads[0]?.thread;
    return {
      threads,
      thread: thread ?? null,
      posts: listHnPosts({
        thread: thread === "all" ? undefined : thread,
        area,
        entryLevelOnly: has("entry"),
        query: flag("q"),
        limit: number("limit", 30),
      }).map((post) => ({
        company: post.company,
        stage: post.stage,
        roles: post.roles,
        location: post.location ?? undefined,
        salary: post.salary,
        employment: post.employment,
        local: post.local,
        remoteForUs: post.remote,
        entryLevel: post.entryLevel,
        onCompanies: post.onCompanies,
        whereToApply: { url: post.whereToApply.url, note: post.whereToApply.note },
        links: post.links.map((link) => ({ kind: link.kind, url: link.url })),
        hnUrl: post.hnUrl,
        postedAt: iso(post.postedAt),
        body: post.body,
      })),
    };
  },

  leads() {
    const area = (flag("area") ?? "local_remote") as LeadArea;
    if (!LEAD_AREAS.includes(area)) throw new Error(`--area must be one of ${LEAD_AREAS.join(", ")}`);
    return listLeads({
      area,
      source: (flag("source") ?? "all") as SignalSource | "all",
      status: (flag("status") ?? "new") as LeadStatus,
      entryLevelOnly: has("entry"),
      limit: number("limit", 30),
    }).map((lead) => ({
      company: lead.company,
      local: lead.local,
      remoteForUs: lead.remote,
      entryLevel: lead.entryLevel,
      raised: lead.raised || undefined,
      onCompanies: lead.onCompanies,
      website: lead.website ?? undefined,
      signals: lead.signals.map((signal) => ({
        source: signal.source,
        at: iso(signal.signalAt),
        headline: signal.headline,
        location: signal.location ?? undefined,
        url: signal.url,
      })),
    }));
  },

  companies() {
    const active = has("active");
    return listCompanies()
      .filter((company) => !active || company.active)
      .map((company) => ({
        company: company.company,
        atsType: company.atsType,
        careersUrl: company.careersUrl,
        priority: company.priority,
        active: company.active,
        lastCheckedAt: iso(company.lastCheckedAt),
      }));
  },

  health() {
    const health = getSyncHealth();
    return {
      totals: health.totals,
      workdayPauses: health.workdayPauses.map((pause) => ({ ...pause, until: new Date(pause.until).toISOString() })),
      failing: health.companies.filter((company) => company.lastStatus && company.lastStatus !== "success"),
    };
  },

  job() {
    const id = Number(process.argv[3]);
    if (!Number.isInteger(id) || id <= 0) throw new Error("Usage: job <canonicalJobId> (the canonicalJobId from matches)");
    const job = getDb()
      .prepare(
        `SELECT c.id, c.employer, c.title, c.location, c.role_type, c.eligibility_status, c.availability, c.user_state,
                c.source_posted_at, j.url, COALESCE(r.description, j.description_snippet, '') AS description
         FROM canonical_jobs c
         LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
         LEFT JOIN job_recommendations r ON r.canonical_job_id = c.id
         WHERE c.id = ?`
      )
      .get(id) as
      | {
          id: number;
          employer: string;
          title: string;
          location: string;
          role_type: string | null;
          eligibility_status: string | null;
          availability: string;
          user_state: string;
          source_posted_at: number | null;
          url: string | null;
          description: string;
        }
      | undefined;
    if (!job) throw new Error("Job not found");
    const requirements = job.description ? matchRequirements(extractRequirements(job.description), getApprovedEvidence()) : [];
    return {
      id: job.id,
      employer: job.employer,
      title: job.title,
      location: job.location,
      roleType: job.role_type ?? undefined,
      eligibility: job.eligibility_status ?? undefined,
      open: job.availability !== "closed",
      yourState: job.user_state,
      postedAt: iso(job.source_posted_at),
      url: job.url ?? undefined,
      prepare: `/prepare/${job.id}`,
      requirements: requirements.map((match) => ({
        text: match.requirement.text,
        importance: match.requirement.importance,
        status: match.status,
        missing: match.missingTechnologies.length ? match.missingTechnologies : undefined,
        evidence: match.evidence.slice(0, 2).map((item) => item.statement),
      })),
      contacts: listContactsForJob(job.id).map(contactView),
      description: job.description || undefined,
    };
  },

  contacts() {
    return listContacts({ employer: flag("employer") }).map(contactView);
  },

  facts() {
    return getApprovedEvidence().map((record) => ({ kind: record.kind, statement: record.statement }));
  },

  funnel() {
    const by = (flag("by") ?? "source") as FunnelDimension;
    if (!FUNNEL_DIMENSIONS.includes(by)) throw new Error(`--by must be one of ${FUNNEL_DIMENSIONS.join(", ")}`);
    const report = getFunnelReport({ dimension: by });
    const row = (group: typeof report.overall) => ({
      group: group.label,
      applied: group.submitted,
      screening: group.screening.count,
      interview: group.interview.count,
      offer: group.offer.count,
      rejected: group.rejected,
      open: group.open,
      responseRate: `${Math.round(group.screening.rate * 100)}%`,
      fewApplications: group.lowSample || undefined,
    });
    return { by, overall: row(report.overall), groups: report.groups.map(row), notes: report.notes };
  },

  referrals() {
    const plan = getReferralPlan();
    return {
      ...plan,
      companies: plan.companies.map((company) => ({
        ...company,
        key: undefined,
        followUpAt: iso(company.followUpAt),
        repliedAt: iso(company.repliedAt),
        prepare: `/prepare/${company.role.canonicalJobId}`,
      })),
    };
  },

  targets() {
    return listTargets().map((target) => ({
      employer: target.employer,
      note: target.note,
      board: target.board ? `${target.board.atsType}${target.board.failing ? " (failing)" : target.board.rateLimited ? " (rate limited, matches may be old)" : ""}` : "none",
      activeMatches: target.activeMatches,
      topMatches: target.topMatches,
      applications: target.applications,
      people: target.contacts.filter((contact) => contact.name),
      peopleSearches: target.peopleSearches,
    }));
  },
};

/** Commands that print Markdown instead of JSON. */
const TEXT_COMMANDS: Record<string, () => string> = {
  brief() {
    const today = getTodaySummary({});
    const alerts = listMailAlerts();
    const matches = getRecommendations({ status: "active", limit: 10, area: "washington", groupRepeats: true });
    const funnel = getFunnelReport({ dimension: "channel" }).overall;
    const referrals = getReferralPlan();
    const lines = [
      `# Job search brief, ${today.date}`,
      "",
      `- Applied today: ${today.appliedToday} of ${today.dailyGoal}. New matches: ${today.newMatches}. Follow-ups due: ${today.followUpsDue}.`,
      `- So far: ${funnel.submitted} applications; ${funnel.screening.count} reached screening or further, ${funnel.interview.count} interviews, ${funnel.rejected} rejections, ${funnel.open} still open.`,
    ];
    if (alerts.length) {
      lines.push("", "## Act on these first");
      for (const alert of alerts) {
        lines.push(`- ${alert.kind} from ${alert.employer}${alert.deadlineAt ? `, due ${iso(alert.deadlineAt)}` : ""}: ${alert.subject}`);
      }
    }
    const asks = referrals.companies.filter((company) => company.step !== "waiting").slice(0, 8);
    if (asks.length) {
      lines.push("", `## Ask for a referral (${referrals.sentThisWeek} of ${referrals.weeklyGoal} people written to in the last 7 days)`);
      for (const { employer, step, person, role } of asks) {
        const who = person?.name ?? "someone";
        const action = {
          find: "find someone who works there",
          message: `write to ${who}`,
          follow_up: `follow up with ${who}`,
          replied: `${who} replied; answer, then apply`,
          waiting: "",
        }[step];
        lines.push(`- ${employer}: ${action}, about "${role.title}"`);
      }
    }
    lines.push("", "## Top roles in Washington");
    for (const match of matches) lines.push(`- ${match.employer ?? match.company}: ${match.title} (${match.location}${match.openings ? `, ${match.openings.length + 1} openings` : ""}) ${match.url}`);
    return `${lines.join("\n")}\n`;
  },
};

function main() {
  const command = process.argv[2];
  if (command && TEXT_COMMANDS[command]) {
    process.stdout.write(TEXT_COMMANDS[command]());
    return;
  }
  if (!command || command === "help" || !COMMANDS[command]) {
    const names = [...Object.keys(COMMANDS), ...Object.keys(TEXT_COMMANDS)];
    process.stdout.write(`Usage: npm run agent -- <${names.join("|")}> [flags]\nRead-only; see the header of scripts/agent.ts and AGENTS.md.\n`);
    if (command && command !== "help") process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify(COMMANDS[command](), null, 2)}\n`);
}

function contactView(contact: ReturnType<typeof listContacts>[number]) {
  return {
    employer: contact.employer,
    name: contact.name,
    title: contact.title,
    email: contact.email,
    profileUrl: contact.profileUrl,
    relevance: contact.relevance,
    confirmed: contact.confidence === "confirmed",
    source: contact.sourceUrl,
  };
}

function flag(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function has(name: string) {
  return process.argv.includes(`--${name}`);
}

function number(name: string, fallback: number) {
  const value = Number(flag(name) ?? fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function alertView(alert: ReturnType<typeof listMailAlerts>[number]) {
  return {
    id: alert.id,
    kind: alert.kind,
    employer: alert.employer,
    subject: alert.subject,
    receivedAt: iso(alert.receivedAt),
    dueAt: iso(alert.deadlineAt),
    applicationId: alert.applicationId ?? undefined,
  };
}

/** The calendar day in the queue's time zone (QUEUE_TIMEZONE), the day Today counts in. */
function iso(value: number | string | null | undefined) {
  return localCalendarDate(value);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
