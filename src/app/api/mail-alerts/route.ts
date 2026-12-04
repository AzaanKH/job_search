import { jsonError } from "@/lib/api";
import { isAlertStatus, listMailAlerts } from "@/lib/mail-alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Assessments to take and interviews to schedule; `?status=done` for history. */
export async function GET(request: Request) {
  try {
    const status = new URL(request.url).searchParams.get("status") ?? "open";
    if (!isAlertStatus(status)) throw new Error("status must be open, done or dismissed");
    return Response.json({ alerts: listMailAlerts({ status }) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
