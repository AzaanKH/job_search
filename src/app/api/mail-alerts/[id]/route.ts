import { jsonError, parseId, readJson } from "@/lib/api";
import { isAlertStatus, setMailAlertStatus } from "@/lib/mail-alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ status: "done" | "dismissed" | "open" }`. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = parseId((await context.params).id);
    const body = await readJson(request);
    if (!isAlertStatus(body.status)) throw new Error("status must be open, done or dismissed");
    setMailAlertStatus(id, body.status);
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error, 400);
  }
}
