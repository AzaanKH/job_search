import { jsonError } from "@/lib/api";
import { getSyncHealth } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(getSyncHealth());
  } catch (error) {
    return jsonError(error);
  }
}
