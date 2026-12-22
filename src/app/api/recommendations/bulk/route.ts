import { jsonError, readJson } from "@/lib/api";
import { bulkDismiss, countBulkDismiss, restoreDismissed, type BulkDismissFilter } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Clears many matches at once. `preview` reports the count without changing
// anything; `dismiss` returns the affected job ids so the client can undo
// with `restore`.
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (body.action === "restore") {
      const ids = Array.isArray(body.monitoredJobIds) ? body.monitoredJobIds.map(Number) : [];
      return Response.json({ restored: restoreDismissed(ids) });
    }
    const filter = parseFilter(body);
    if (body.action === "preview") return Response.json({ count: countBulkDismiss(filter) });
    if (body.action === "dismiss") return Response.json({ monitoredJobIds: bulkDismiss(filter) });
    throw new Error("action must be preview, dismiss, or restore");
  } catch (error) {
    return jsonError(error, 400);
  }
}

function parseFilter(body: Record<string, unknown>): BulkDismissFilter {
  const filter: BulkDismissFilter = {};
  if (body.olderThanDays !== undefined) {
    const days = Number(body.olderThanDays);
    if (!Number.isFinite(days) || days < 1) throw new Error("olderThanDays must be a positive number");
    filter.olderThanDays = days;
  }
  if (body.monitoredJobIds !== undefined) {
    const ids = Array.isArray(body.monitoredJobIds) ? body.monitoredJobIds.map(Number) : [];
    if (ids.length === 0 || ids.length > 1000 || ids.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw new Error("monitoredJobIds must list 1 to 1000 roles");
    }
    filter.monitoredJobIds = ids;
  }
  if (typeof body.employer === "string" && body.employer.trim()) filter.employer = body.employer;
  return filter;
}
