import { jsonError, parseId, readJson } from "@/lib/api";
import { parseApplicationChannel } from "@/lib/application-channels";
import { applyQueueAction, type QueueAction } from "@/lib/daily-queue";
import { parseDismissReason } from "@/lib/dismiss-reasons";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    applyQueueAction(parseId(id), parseQueueAction(await readJson(request)));
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}

function parseQueueAction(body: Record<string, unknown>): QueueAction {
  switch (body.action) {
    case "apply":
      return {
        type: "apply",
        context: {
          resumeVariantId: typeof body.resumeVariantId === "string" ? body.resumeVariantId : undefined,
          applicationChannel: parseApplicationChannel(body.applicationChannel),
        },
      };
    case "dismiss":
      return { type: "dismiss", reason: parseDismissReason(body.reason) };
    case "defer":
      return { type: "defer", untilDate: String(body.untilDate ?? "") };
    case "clarify":
      return { type: "clarify", note: String(body.note ?? "") };
    case "notified":
      return { type: "notified" };
    default:
      throw new Error("action must be apply, dismiss, defer, clarify, or notified");
  }
}
