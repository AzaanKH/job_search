import { jsonError, parseId, parseOptionalNumber, readJson } from "@/lib/api";
import { listDuplicateCandidates, resolveDuplicate } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    return Response.json({
      candidates: listDuplicateCandidates(parseOptionalNumber(url.searchParams.get("limit"))),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (body.decision !== "merged" && body.decision !== "distinct") {
      throw new Error("decision must be merged or distinct");
    }
    resolveDuplicate(parseId(String(body.id)), body.decision);
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
