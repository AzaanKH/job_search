import { jsonError, parseId, readJson } from "@/lib/api";
import { listEvidence } from "@/lib/evidence-bank";
import {
  getResumeDocument,
  proposeDocumentEvidence,
  reextractResumeDocument,
  reviewResumeDocument,
} from "@/lib/resume-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const document = getResumeDocument(id);
    if (!document) return jsonError(new Error("Document not found"), 404);
    return Response.json({ document, evidence: listEvidence({ documentId: id }) });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** `{ action: "approve" | "reject" | "propose" | "reextract", useJobbie? }` */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const body = await readJson(request);
    if (body.action === "approve" || body.action === "reject") {
      reviewResumeDocument(id, body.action === "approve" ? "approved" : "rejected");
      return Response.json({ ok: true });
    }
    if (body.action === "propose") {
      return Response.json(await proposeDocumentEvidence(id, { useJobbie: body.useJobbie === true }));
    }
    if (body.action === "reextract") {
      return Response.json(await reextractResumeDocument(id));
    }
    throw new Error("action must be approve, reject, propose, or reextract");
  } catch (error) {
    return jsonError(error, 400);
  }
}
