import { jsonError, parseJobStatus, parseOptionalNumber } from "@/lib/api";
import { listJobs } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status");
    const result = listJobs({
      status: statusParam ? parseJobStatus(statusParam) : undefined,
      limit: parseOptionalNumber(url.searchParams.get("limit")),
      offset: parseOptionalNumber(url.searchParams.get("offset")),
    });

    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}
