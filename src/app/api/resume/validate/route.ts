import { jsonError, readJson } from "@/lib/api";
import { getApprovedEvidence } from "@/lib/evidence-bank";
import { validateResumeText } from "@/lib/fact-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Checks arbitrary resume text (e.g. a hand edit) against approved evidence. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (typeof body.text !== "string" || !body.text.trim()) throw new Error("text is required");
    return Response.json(validateResumeText(body.text, getApprovedEvidence()));
  } catch (error) {
    return jsonError(error, 400);
  }
}
