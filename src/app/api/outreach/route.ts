import { jsonError, parseId, readJson } from "@/lib/api";
import { listOutreachThreads, startOutreach, type ThreadStatus } from "@/lib/outreach";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = new Set(["drafting", "sent", "replied", "closed"]);

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const status = params.get("status");
    if (status && !STATUSES.has(status)) throw new Error("Unknown status");
    return Response.json({
      threads: listOutreachThreads({
        status: status ? (status as ThreadStatus) : undefined,
        due: params.get("due") === "true",
      }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** Starts a thread with a contact about a role and drafts the first message. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const thread = startOutreach(parseId(String(body.contactId ?? "")), parseId(String(body.canonicalJobId ?? "")));
    return Response.json({ thread }, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}
