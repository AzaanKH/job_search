import { loadEnvConfig } from "@next/env";
import { syncCompanySignals } from "../src/lib/company-signals";
import { discoverPostingContacts } from "../src/lib/contacts";
import { DISCOVERY_SOURCES, syncDiscoverySources, type DiscoverySource } from "../src/lib/discovery-sync";
import { syncActiveCompanies, syncDueCompanies } from "../src/lib/job-board-sync";
import { checkpointDatabase, pruneSyncHistory } from "../src/lib/job-store";
import { runDescriptionEnrichment, verifyPriorityListings } from "../src/lib/listing-verification";
import { alertNotification } from "../src/lib/mail-alerts";
import { checkMailForOutcomes, mailConfigFromEnv } from "../src/lib/mail-inbox";
import { collectSyncDigest, digestAreaFromEnv, digestMessage, showDesktopNotification } from "../src/lib/sync-digest";
import { syncJobTracker } from "../src/lib/tracker-sync";

loadEnvConfig(process.cwd());

// Usage:
//   npm run sync [-- --full] [--no-discovery] [--sources=simplify,adzuna]
//                [--enrich=40] [--verify=25] [--no-direct] [--no-contacts] [--no-notify] [--no-mail] [--no-signals]
async function main() {
  const full = process.argv.includes("--full");
  const skipDiscovery = process.argv.includes("--no-discovery");
  const skipDirect = process.argv.includes("--no-direct");
  const sources = parseSources(readFlag("sources"));
  const enrichLimit = Number(readFlag("enrich") ?? 40);
  const verifyLimit = Number(readFlag("verify") ?? 25);

  let directFailed = false;
  if (!skipDirect) {
    const direct = full
      ? await syncActiveCompanies({ detailFetchLimit: 50 })
      : await syncDueCompanies({ detailFetchLimit: 50, limit: 50 });
    process.stdout.write(`${JSON.stringify({ direct }, null, 2)}\n`);
    directFailed = direct.results.some((result) => !result.ok);
  }

  if (!skipDiscovery) {
    const discovery = await syncDiscoverySources({ sources });
    process.stdout.write(`${JSON.stringify({ discovery }, null, 2)}\n`);
  }

  if (enrichLimit > 0) {
    const enrichment = await runDescriptionEnrichment({ limit: enrichLimit });
    process.stdout.write(`${JSON.stringify({ enrichment }, null, 2)}\n`);
  }

  if (verifyLimit > 0) {
    const checks = await verifyPriorityListings({ limit: verifyLimit });
    const verification = checks.reduce<Record<string, number>>((counts, check) => {
      counts[check.result] = (counts[check.result] ?? 0) + 1;
      return counts;
    }, {});
    process.stdout.write(`${JSON.stringify({ verification }, null, 2)}\n`);
  }

  // Reads stored posting text only; team pages are scanned on request.
  if (!process.argv.includes("--no-contacts")) {
    const contacts = discoverPostingContacts();
    process.stdout.write(`${JSON.stringify({ contacts }, null, 2)}\n`);
  }

  const tracker = await syncJobTracker();
  process.stdout.write(`${JSON.stringify({ tracker }, null, 2)}\n`);

  // Replies to applications, when a mailbox is configured. A mail failure
  // (bad password, offline) must not fail the sync.
  if (!process.argv.includes("--no-mail") && mailConfigFromEnv()) {
    try {
      const result = await checkMailForOutcomes();
      // An assessment to take or an interview to schedule is announced at
      // once, whatever SYNC_NOTIFY_AREA says; only --no-notify silences it.
      const fresh = result.alerts.fresh;
      const alerted = fresh.length && !process.argv.includes("--no-notify")
        ? await showDesktopNotification({ ...alertNotification(fresh), url: "http://localhost:3000/applications#action-needed" })
        : false;
      const mail = {
        scanned: result.scanned,
        recorded: result.recorded.length,
        toConfirm: result.suggested.length,
        alerts: { new: result.alerts.found, closed: result.alerts.closed, announced: fresh.length, notified: alerted },
        neverLogged: result.unlogged.found,
      };
      process.stdout.write(`${JSON.stringify({ mail }, null, 2)}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ mail: { error: error instanceof Error ? error.message : String(error) } }, null, 2)}\n`);
    }
  }

  // Hiring signals for Leads: HN "Who is hiring?" and SEC Form D raises.
  // Each source refreshes at most twice a day; failures are reported, not fatal.
  if (!process.argv.includes("--no-signals")) {
    const signals = await syncCompanySignals();
    process.stdout.write(`${JSON.stringify({ signals }, null, 2)}\n`);
  }

  // New matches since the last run, announced once (SYNC_NOTIFY_AREA).
  const notifyArea = process.argv.includes("--no-notify") ? null : digestAreaFromEnv();
  if (notifyArea) {
    const digest = collectSyncDigest(notifyArea);
    const notified = digest.roles.length ? await showDesktopNotification(digestMessage(digest)) : false;
    process.stdout.write(`${JSON.stringify({ digest: { area: digest.area, newMatches: digest.roles.length, notified } }, null, 2)}\n`);
  }

  const maintenance = { prunedSyncRuns: pruneSyncHistory(), checkpoint: checkpointDatabase()[0] };
  process.stdout.write(`${JSON.stringify({ maintenance }, null, 2)}\n`);

  if (directFailed) process.exitCode = 1;
}

function readFlag(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function parseSources(value: string | undefined): DiscoverySource[] | undefined {
  if (!value) return undefined;
  const requested = value.split(",").map((entry) => entry.trim()).filter(Boolean);
  const unknown = requested.filter((entry) => !(DISCOVERY_SOURCES as readonly string[]).includes(entry));
  if (unknown.length) throw new Error(`Unknown discovery sources: ${unknown.join(", ")}`);
  return requested as DiscoverySource[];
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
