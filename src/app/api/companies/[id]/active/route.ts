import { jsonError, parseId, parseRequiredBoolean, readJson } from "@/lib/api";
import { setCompanyActive } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await readJson(request);
    setCompanyActive(parseId(id), parseRequiredBoolean(body.active, "active"));
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
