import {
  jsonError,
  parseOptionalNumber,
  parseRecommendationStatus,
} from "@/lib/api";
import { getRecommendations } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const recommendations = getRecommendations({
      status: parseRecommendationStatus(url.searchParams.get("status")),
      limit: parseOptionalNumber(url.searchParams.get("limit")),
    });

    return Response.json({ recommendations });
  } catch (error) {
    return jsonError(error, 400);
  }
}
