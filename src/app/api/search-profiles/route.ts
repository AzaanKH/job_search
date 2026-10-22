import { jsonError, parseId, parseSearchProfileInput, readJson } from "@/lib/api";
import { listSearchProfiles, upsertSearchProfile } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ profiles: listSearchProfiles() });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const id = body.id === undefined ? undefined : parseId(String(body.id));
    return Response.json(upsertSearchProfile(parseSearchProfileInput(body), id));
  } catch (error) {
    return jsonError(error, 400);
  }
}
