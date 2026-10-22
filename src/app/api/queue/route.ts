import { jsonError, parseOptionalNumber } from "@/lib/api";
import { getOrCreateDailyQueue, visibleQueueItems } from "@/lib/daily-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Returns today's queue, generating and persisting it on first request. */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const queue = getOrCreateDailyQueue({
      date: url.searchParams.get("date") ?? undefined,
      timezone: url.searchParams.get("timezone") ?? undefined,
      size: parseOptionalNumber(url.searchParams.get("size")),
      includeUnknownEligibility: url.searchParams.get("includeUnknown") === "true",
    });
    return Response.json({ queue, visible: visibleQueueItems(queue) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
