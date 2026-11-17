import {
  jsonError,
  parseOptionalNumber,
  parseRecommendationStatus,
} from "@/lib/api";
import { getRecommendationAreaCounts, getRecommendations } from "@/lib/job-store";
import { parseLocationArea } from "@/lib/location-area";
import { parseMatchAge } from "@/lib/posting-dates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const maxAgeDays = parseMatchAge(url.searchParams.get("maxAgeDays"));
    const recommendations = getRecommendations({
      maxAgeDays,
      status: parseRecommendationStatus(url.searchParams.get("status")),
      limit: parseOptionalNumber(url.searchParams.get("limit")),
      area: parseLocationArea(url.searchParams.get("area")),
    });

    return Response.json({ recommendations, areaCounts: getRecommendationAreaCounts({ maxAgeDays }) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
