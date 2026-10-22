import { jsonError, parseOptionalNumber, readJson } from "@/lib/api";
import { addUserEvidence, listEvidence, type EvidenceKind, type EvidenceStatus } from "@/lib/evidence-bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = new Set(["identity", "experience", "project", "education", "skill", "accomplishment"]);
const STATUSES = new Set(["pending", "approved", "rejected", "superseded"]);

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    if (status && !STATUSES.has(status)) throw new Error("Invalid status");
    return Response.json({
      evidence: listEvidence({
        status: (status ?? undefined) as EvidenceStatus | undefined,
        documentId: parseOptionalNumber(url.searchParams.get("documentId")),
        includeHistory: url.searchParams.get("history") === "true",
      }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** Adds a user-entered fact; it starts pending like any other evidence. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (!KINDS.has(String(body.kind))) throw new Error("Invalid evidence kind");
    const key = addUserEvidence({
      kind: body.kind as EvidenceKind,
      statement: String(body.statement ?? ""),
      parentKey: typeof body.parentKey === "string" ? body.parentKey : undefined,
    });
    return Response.json({ evidenceKey: key });
  } catch (error) {
    return jsonError(error, 400);
  }
}
