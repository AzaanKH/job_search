import { jsonError, parseId, parseJobStatus, readJson } from "@/lib/api";
import { setJobStatus } from "@/lib/job-store";
import { parseApplicationChannel } from "@/lib/application-channels";
import { parseDismissReason } from "@/lib/dismiss-reasons";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await readJson(request);
    setJobStatus(parseId(id), parseJobStatus(body.status), {
      resumeVariantId: typeof body.resumeVariantId === "string" ? body.resumeVariantId : undefined,
      applicationChannel: parseApplicationChannel(body.applicationChannel),
      dismissReason: parseDismissReason(body.reason),
    });
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
