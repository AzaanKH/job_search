import { jsonError, readJson } from "@/lib/api";
import { addTarget, listTargets, removeTarget } from "@/lib/targets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ targets: listTargets() });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** `{ action: "add", employer, note? }` or `{ action: "remove", employer }`. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const employer = typeof body.employer === "string" ? body.employer : "";
    if (body.action === "add") addTarget(employer, typeof body.note === "string" ? body.note : undefined);
    else if (body.action === "remove") removeTarget(employer);
    else throw new Error("action must be add or remove");
    return Response.json({ targets: listTargets() });
  } catch (error) {
    return jsonError(error, 400);
  }
}
