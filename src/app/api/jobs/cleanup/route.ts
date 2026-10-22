import { jsonError } from "@/lib/api";
import { cleanupLegacyDescriptions } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    return Response.json(cleanupLegacyDescriptions());
  } catch (error) {
    return jsonError(error, 400);
  }
}
