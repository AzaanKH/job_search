import {
  jsonError,
  parseOptionalNumber,
  parseRecommendationStatus,
} from "@/lib/api";
import { parseEmployerSize } from "@/lib/employer-size";
import {
  getRecommendationAreaCounts,
  getRecommendationRoleCounts,
  getRecommendationSizeCounts,
  getRecommendations,
} from "@/lib/job-store";
import { parseLocationArea } from "@/lib/location-area";
import { parseMatchAge } from "@/lib/posting-dates";
import { parseRoleKind } from "@/lib/role-kind";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const maxAgeDays = parseMatchAge(url.searchParams.get("maxAgeDays"));
    const area = parseLocationArea(url.searchParams.get("area"));
    const roleKind = parseRoleKind(url.searchParams.get("roleKind"));
    const employerSize = parseEmployerSize(url.searchParams.get("size"));
    const recommendations = getRecommendations({
      maxAgeDays,
      status: parseRecommendationStatus(url.searchParams.get("status")),
      limit: parseOptionalNumber(url.searchParams.get("limit")),
      area,
      roleKind,
      employerSize,
      groupRepeats: true,
    });

    return Response.json({
      recommendations,
      areaCounts: getRecommendationAreaCounts({ maxAgeDays, roleKind, employerSize }),
      roleCounts: getRecommendationRoleCounts({ maxAgeDays, area, employerSize }),
      sizeCounts: getRecommendationSizeCounts({ maxAgeDays, area, roleKind }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}
