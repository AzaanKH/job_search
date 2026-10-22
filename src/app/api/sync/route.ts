import { jsonError, parseOptionalNumber, readJson } from "@/lib/api";
import { syncActiveCompanies, syncDueCompanies } from "@/lib/job-board-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const sync = body.dueOnly === true ? syncDueCompanies : syncActiveCompanies;
    const result = await sync({
      limit: parseOptionalNumber(body.limit),
      detailFetchLimit: parseOptionalNumber(body.detailFetchLimit),
    });
    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}
