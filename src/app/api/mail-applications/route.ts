import { jsonError, readJson } from "@/lib/api";
import { parseApplicationChannel } from "@/lib/application-channels";
import { dismissUnloggedApplication, listUnloggedApplications, logUnloggedApplication } from "@/lib/mail-unlogged";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Applications your email shows that were never logged. */
export async function GET() {
  try {
    return Response.json({ suggestions: listUnloggedApplications() });
  } catch (error) {
    return jsonError(error, 400);
  }
}

/** `{ action: "log" | "dismiss", ids: number[], applicationChannel? }`. Each id succeeds or fails on its own. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (body.action !== "log" && body.action !== "dismiss") throw new Error("action must be log or dismiss");
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is number => Number.isInteger(id) && (id as number) > 0) : [];
    if (ids.length === 0 || ids.length > 500) throw new Error("ids must list 1 to 500 suggestions");
    const applicationChannel = parseApplicationChannel(body.applicationChannel);
    const failed: Array<{ id: number; error: string }> = [];
    let done = 0;
    for (const id of ids) {
      try {
        if (body.action === "log") logUnloggedApplication(id, { applicationChannel });
        else dismissUnloggedApplication(id);
        done += 1;
      } catch (error) {
        failed.push({ id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return Response.json({ done, failed });
  } catch (error) {
    return jsonError(error, 400);
  }
}
