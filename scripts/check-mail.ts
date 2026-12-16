// Reads replies to your applications from the mailbox: holds outcomes for you
// to confirm, and flags online assessments to take and interviews to schedule.
//
// Usage: npm run mail:check [-- --dry-run] [--since=2026-10-01] [--no-notify]
//   --dry-run    print what would be held for you; write nothing
//   --since      start date; defaults to just before the last check, or your
//                first application on the first run (30 days back if none)
//   --no-notify  no desktop notification for new assessments or interviews
//
// Needs GMAIL_USER and GMAIL_APP_PASSWORD in .env.local. The mailbox is
// opened read-only.

import { loadEnvConfig } from "@next/env";
import { localCalendarDate } from "../src/lib/local-date";
import { alertNotification, listMailAlerts } from "../src/lib/mail-alerts";
import { checkMailForOutcomes } from "../src/lib/mail-inbox";
import type { MailReportItem } from "../src/lib/mail-outcomes";
import { showDesktopNotification } from "../src/lib/sync-digest";

loadEnvConfig(process.cwd());

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const sinceFlag = process.argv.find((arg) => arg.startsWith("--since="))?.slice("--since=".length);
  const since = sinceFlag ? new Date(`${sinceFlag}T00:00:00`) : undefined;
  if (since && Number.isNaN(since.getTime())) throw new Error("--since must be a date like 2026-10-01");

  const result = await checkMailForOutcomes({ dryRun, since });
  // The calendar day in the queue's time zone, not UTC: a deadline late in the evening stays on its day.
  const day = (time: number) => localCalendarDate(time);
  const line = (item: MailReportItem) =>
    `  ${day(item.date)}  ${item.type.padEnd(9)}  ${item.employer}: ${item.title}\n` +
    `              "${item.subject}"\n              ${item.reason}\n`;
  const alertLine = (alert: { kind: string; employer: string; subject: string; deadlineAt?: number | null }) =>
    `  ${alert.kind === "assessment" ? "assessment" : "interview "}  ${alert.employer}${alert.deadlineAt ? `, due ${day(alert.deadlineAt)}` : ""}\n` +
    `              "${alert.subject}"\n`;
  // A dry run stored nothing, so it can only show what it found; a real run
  // shows everything still open.
  const open = dryRun ? result.alerts.fresh : listMailAlerts();

  process.stdout.write(
    `${dryRun ? "Dry run: nothing was written.\n" : ""}` +
      `Read ${result.scanned} messages since ${result.since || "(no applications yet)"}; ${result.alreadyHandled} were handled before.\n\n` +
      `${dryRun ? "Would ask you to confirm" : "Waiting for you to confirm on Applications"} ${result.suggested.length}:\n${result.suggested.map(line).join("")}\n` +
      `Assessments and interviews: ${result.alerts.found} new, ${result.alerts.closed} closed by a completion email.\n` +
      `${dryRun ? "New and still due" : "Waiting for you"} ${open.length}:\n${open.map(alertLine).join("")}\n` +
      `Applied but never logged: ${result.unlogged.found} new, ${result.unlogged.updated} updated by later mail.` +
      `${dryRun ? "" : " Review them on Applications."}\n`
  );

  if (!dryRun && result.alerts.fresh.length && !process.argv.includes("--no-notify")) {
    await showDesktopNotification({ ...alertNotification(result.alerts.fresh), url: "http://localhost:3000/applications#action-needed" });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
