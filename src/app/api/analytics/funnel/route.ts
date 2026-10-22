import { jsonError } from "@/lib/api";
import { FUNNEL_DIMENSIONS, getFunnelReport, type FunnelDimension } from "@/lib/funnel-analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const dimension = params.get("dimension") ?? "source";
    if (!(FUNNEL_DIMENSIONS as readonly string[]).includes(dimension)) {
      throw new Error(`dimension must be one of ${FUNNEL_DIMENSIONS.join(", ")}`);
    }
    const since = params.get("since");
    const sinceMs = since ? Date.parse(since) : undefined;
    if (since && !Number.isFinite(sinceMs)) throw new Error("since must be a date");
    return Response.json(getFunnelReport({ dimension: dimension as FunnelDimension, since: sinceMs }));
  } catch (error) {
    return jsonError(error, 400);
  }
}
