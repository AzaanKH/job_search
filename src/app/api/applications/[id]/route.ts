import { jsonError, parseId, readJson } from "@/lib/api";
import { setSubmissionDate } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{submittedAt}` records the real submission date. Attribution fields stay frozen. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const applicationId = parseId((await context.params).id);
    const body = await readJson(request);
    if (typeof body.submittedAt !== "number") throw new Error("submittedAt must be a timestamp");
    return Response.json({ application: setSubmissionDate(applicationId, body.submittedAt) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
