import { jsonError } from "@/lib/api";
import { listMailAlerts } from "@/lib/mail-alerts";
import { checkMailForOutcomes, mailConfigFromEnv } from "@/lib/mail-inbox";
import { listUnloggedApplications } from "@/lib/mail-unlogged";
import { listMailSuggestions } from "@/lib/mail-outcomes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What email is waiting on: outcomes to confirm, assessments and interviews to act on. */
export async function GET() {
  try {
    return Response.json({
      configured: mailConfigFromEnv() !== null,
      suggestions: listMailSuggestions(),
      alerts: listMailAlerts(),
      unlogged: listUnloggedApplications(),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** Reads the mailbox now. */
export async function POST() {
  try {
    const result = await checkMailForOutcomes();
    return Response.json({
      recorded: result.recorded.length,
      suggested: result.suggested.length,
      scanned: result.scanned,
      alerts: result.alerts.found,
      unlogged: result.unlogged.found,
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}
