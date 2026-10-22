import { jsonError, parseId, readJson } from "@/lib/api";
import {
  generateDraft,
  getOutreachThread,
  markSent,
  recordOutreachEvent,
  saveDraftEdit,
  setFollowUp,
} from "@/lib/outreach";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const thread = getOutreachThread(parseId((await context.params).id));
    return thread ? Response.json({ thread }) : Response.json({ error: "Thread not found" }, { status: 404 });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const threadId = parseId((await context.params).id);
    const body = await readJson(request);
    const timestamp = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    switch (body.action) {
      case "regenerate":
        return Response.json({
          thread: generateDraft(threadId, body.purpose === "initial" || body.purpose === "follow_up" ? body.purpose : undefined),
        });
      case "edit":
        return Response.json({
          thread: saveDraftEdit(threadId, { subject: String(body.subject ?? ""), body: String(body.body ?? "") }),
        });
      case "sent":
        return Response.json({
          thread: markSent(threadId, {
            sentAt: timestamp(body.sentAt),
            followUpDays: timestamp(body.followUpDays),
            acknowledgeIssues: body.acknowledgeIssues === true,
          }),
        });
      case "reply":
      case "no_response":
      case "closed":
        return Response.json({
          thread: recordOutreachEvent(threadId, {
            type: body.action,
            occurredAt: timestamp(body.occurredAt),
            notes: typeof body.notes === "string" ? body.notes : undefined,
          }),
        });
      case "follow_up":
        return Response.json({ thread: setFollowUp(threadId, timestamp(body.followUpAt) ?? null) });
      default:
        throw new Error("action must be regenerate, edit, sent, reply, no_response, closed, or follow_up");
    }
  } catch (error) {
    return jsonError(error, 400);
  }
}
