import { jsonError, parseOptionalNumber, readJson } from "@/lib/api";
import { rescoreStoredJobs } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    return Response.json(rescoreStoredJobs(parseOptionalNumber(body.limit)));
  } catch (error) {
    return jsonError(error, 400);
  }
}
