import { jsonError } from "@/lib/api";
import { syncDiscoverySources } from "@/lib/discovery-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    return Response.json(await syncDiscoverySources());
  } catch (error) {
    return jsonError(error, 400);
  }
}
