import { jsonError } from "@/lib/api";
import { seedDefaultSearchProfiles } from "@/lib/job-store";

export const runtime = "nodejs";

export async function POST() {
  try {
    return Response.json(seedDefaultSearchProfiles());
  } catch (error) {
    return jsonError(error, 400);
  }
}
