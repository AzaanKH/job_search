import { jsonError, readJson } from "@/lib/api";
import type { CandidateProfile } from "@/lib/candidate-profile";
import { readCandidateProfile, updateCandidateProfile } from "@/lib/job-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(readCandidateProfile());
  } catch (error) {
    return jsonError(error);
  }
}

/** Saves a new profile version and re-evaluates eligibility for open jobs. */
export async function PUT(request: Request) {
  try {
    const body = await readJson(request);
    if (!body.profile || typeof body.profile !== "object") throw new Error("profile is required");
    return Response.json(updateCandidateProfile(body.profile as Partial<CandidateProfile>));
  } catch (error) {
    return jsonError(error, 400);
  }
}
