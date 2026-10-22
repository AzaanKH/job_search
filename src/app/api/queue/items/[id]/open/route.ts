import { jsonError, parseId } from "@/lib/api";
import { openQueueItem } from "@/lib/daily-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Rechecks availability before the user works on a queued role. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return Response.json({ check: await openQueueItem(parseId(id)) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
