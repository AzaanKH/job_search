// Read-only view of the job search for agents (and humans at a terminal).
// Prints JSON; never writes anything. See AGENTS.md.
//
// Usage: npm run agent -- <command> [flags]
//   status                          today's numbers, sync health, what needs attention
//   matches [--limit=20] [--area=washington|seattle|all] [--role=<kind>]
//   applications [--open]           --open: no outcome recorded yet
//   mail                            assessments and interviews to act on; replies waiting for confirmation;
//                                   applications the mail shows that were never logged
//   leads [--area=local|local_remote|all] [--source=hn|form_d] [--entry] [--status=new|tracked|dismissed] [--limit=30]
//   companies [--active]
//   health                          per-company sync freshness and failures

import { loadEnvConfig } from "@next/env";
import { listApplications } from "../src/lib/applications";
import { LEAD_AREAS, listLeads, type LeadArea, type LeadStatus, type SignalSource } from "../src/lib/company-signals";
import { getRecommendations, getSyncHealth, listCompanies } from "../src/lib/job-store";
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
    return getRecommendations({ status: "active", limit: number("limit", 20), area, roleKind: (flag("role") ?? "all") as RoleKind }).map((match) => ({
      id: match._id,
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
    return { totals: health.totals, failing: health.companies.filter((company) => company.lastStatus && company.lastStatus !== "success") };
  },
};

function main() {
  const command = process.argv[2];
  if (!command || command === "help" || !COMMANDS[command]) {
    process.stdout.write(
      `Usage: npm run agent -- <${Object.keys(COMMANDS).join("|")}> [flags]\nRead-only; see the header of scripts/agent.ts and AGENTS.md.\n`
    );
    if (command && command !== "help") process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify(COMMANDS[command](), null, 2)}\n`);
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

function iso(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return undefined;
  const date = new Date(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
