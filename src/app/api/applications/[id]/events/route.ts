import { jsonError, parseId, readJson } from "@/lib/api";
import { deleteApplicationEvent, getApplication, isOutcomeEventType, recordApplicationEvent } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const applicationId = parseId((await context.params).id);
    const body = await readJson(request);
    if (!isOutcomeEventType(body.type)) {
      throw new Error("type must be screening, interview, offer, rejection, or withdrawal");
    }
    recordApplicationEvent(applicationId, {
      type: body.type,
      occurredAt: typeof body.occurredAt === "number" ? body.occurredAt : undefined,
      notes: typeof body.notes === "string" ? body.notes : undefined,
    });
    return Response.json({ application: getApplication(applicationId) }, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const applicationId = parseId((await context.params).id);
    deleteApplicationEvent(parseId(new URL(request.url).searchParams.get("eventId") ?? ""));
    return Response.json({ application: getApplication(applicationId) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
