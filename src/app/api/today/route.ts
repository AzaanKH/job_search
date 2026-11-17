import { jsonError } from "@/lib/api";
import { getTodaySummary } from "@/lib/today-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const timezone = new URL(request.url).searchParams.get("timezone") ?? undefined;
    return Response.json(getTodaySummary({ timezone }));
  } catch (error) {
    return jsonError(error, 400);
  }
}
