import { jsonError } from "@/lib/api";
import { getReferralPlan } from "@/lib/referrals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who to ask for a referral next, one step per company. */
export async function GET() {
  try {
    return Response.json(getReferralPlan());
  } catch (error) {
    return jsonError(error, 400);
  }
}
