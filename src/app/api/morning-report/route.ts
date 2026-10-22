import { jsonError, parseOptionalNumber, readJson } from "@/lib/api";
import {
  getMorningReportRoles,
  markMorningReportRolesNotified,
} from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const roles = getMorningReportRoles({
      limit: parseOptionalNumber(url.searchParams.get("limit")),
    });

    return Response.json({ roles });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const recommendationIds = parseRecommendationIds(body.recommendationIds);
    const result = markMorningReportRolesNotified(recommendationIds);

    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}

function parseRecommendationIds(value: unknown) {
  if (!Array.isArray(value)) {
    throw new Error("recommendationIds must be an array");
  }

  const ids = value.map((entry) => Number(entry));
  if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
    throw new Error("recommendationIds must contain valid ids");
  }

  return ids;
}
