import { jsonError, parseId, parseJobStatus, readJson } from "@/lib/api";
import { setJobStatus } from "@/lib/job-store";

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
      applicationChannel: typeof body.applicationChannel === "string" ? body.applicationChannel : undefined,
    });
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
