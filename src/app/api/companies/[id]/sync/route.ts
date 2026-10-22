import { jsonError, parseId, parseOptionalNumber, readJson } from "@/lib/api";
import { syncCompany } from "@/lib/job-board-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await readJson(request);
    const result = await syncCompany(parseId(id), {
      detailFetchLimit: parseOptionalNumber(body.detailFetchLimit),
    });
    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}
