import { jsonError, parseId, readJson } from "@/lib/api";
import { reviewEvidence, reviseEvidence } from "@/lib/evidence-bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ action: "approve" | "reject" }` or `{ action: "revise", statement }` (creates a new version). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const body = await readJson(request);
    if (body.action === "approve" || body.action === "reject") {
      reviewEvidence(id, body.action === "approve" ? "approved" : "rejected");
      return Response.json({ ok: true });
    }
    if (body.action === "revise") {
      if (typeof body.statement !== "string" || !body.statement.trim()) throw new Error("statement is required");
      return Response.json({ id: reviseEvidence(id, { statement: body.statement }) });
    }
    throw new Error("action must be approve, reject, or revise");
  } catch (error) {
    return jsonError(error, 400);
  }
}
