import { jsonError, parseId, readJson } from "@/lib/api";
import { recheckContact, updateContact, type ContactConfidence, type ContactRelevance } from "@/lib/contacts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const body = await readJson(request);
    const confidence = body.confidence;
    if (confidence !== undefined && confidence !== "confirmed" && confidence !== "uncertain") {
      throw new Error("confidence must be confirmed or uncertain");
    }
    const contact = updateContact(parseId(id), {
      confidence: confidence as ContactConfidence | undefined,
      relevance: typeof body.relevance === "string" ? (body.relevance as ContactRelevance) : undefined,
      archived: typeof body.archived === "boolean" ? body.archived : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      profileUrl: typeof body.profileUrl === "string" ? body.profileUrl : undefined,
    });
    return Response.json({ contact });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** `{action: "recheck"}` re-verifies the contact against its source page. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const body = await readJson(request);
    if (body.action !== "recheck") throw new Error("action must be recheck");
    return Response.json(await recheckContact(parseId(id)));
  } catch (error) {
    return jsonError(error, 400);
  }
}
