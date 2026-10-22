import { jsonError, parseId } from "@/lib/api";
import { buildSuggestions } from "@/lib/resume-suggestions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const canonicalJobId = parseId(url.searchParams.get("canonicalJobId") ?? "");
    return Response.json(await buildSuggestions(canonicalJobId, { useJobbie: url.searchParams.get("jobbie") === "true" }));
  } catch (error) {
    return jsonError(error, 400);
  }
}
