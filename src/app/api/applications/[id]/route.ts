import { jsonError, parseId, readJson } from "@/lib/api";
import { parseApplicationChannel } from "@/lib/application-channels";
import { setApplicationChannel, setSubmissionDate } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `{submittedAt}` records the real submission date; `{applicationChannel}`
 * fills in how you applied when it was never recorded. Other attribution stays frozen.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const applicationId = parseId((await context.params).id);
    const body = await readJson(request);
    const channel = parseApplicationChannel(body.applicationChannel);
    if (channel) return Response.json({ application: setApplicationChannel(applicationId, channel) });
    if (typeof body.submittedAt !== "number") throw new Error("submittedAt must be a timestamp");
    return Response.json({ application: setSubmissionDate(applicationId, body.submittedAt) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
