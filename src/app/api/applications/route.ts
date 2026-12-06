import { jsonError, parseId, readJson } from "@/lib/api";
import { parseApplicationChannel } from "@/lib/application-channels";
import { listApplications, logApplication } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ applications: listApplications() });
}

/** Logs an application made outside the queue, with its real submission date. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const application = logApplication(parseId(String(body.canonicalJobId ?? "")), {
      submittedAt: typeof body.submittedAt === "number" ? body.submittedAt : undefined,
      applicationChannel: parseApplicationChannel(text(body.applicationChannel)),
      resumeVariantId: text(body.resumeVariantId),
    });
    return Response.json({ application }, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}
