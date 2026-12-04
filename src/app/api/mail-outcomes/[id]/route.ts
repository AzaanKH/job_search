import { jsonError, parseId, readJson } from "@/lib/api";
import { isOutcomeEventType, type OutcomeEventType } from "@/lib/applications";
import { resolveMailSuggestion } from "@/lib/mail-outcomes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ action: "accept", type? }` records the outcome; `{ action: "dismiss" }` drops the suggestion. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const body = await readJson(request);
    if (body.action === "dismiss") {
      resolveMailSuggestion(id, { action: "dismiss" });
    } else if (body.action === "accept") {
      if (body.type !== undefined && !isOutcomeEventType(body.type)) throw new Error("Unknown outcome type");
      resolveMailSuggestion(id, {
        action: "accept",
        type: body.type as OutcomeEventType | undefined,
        applicationId: body.applicationId === undefined ? undefined : parseId(String(body.applicationId)),
      });
    } else {
      throw new Error("action must be accept or dismiss");
    }
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
