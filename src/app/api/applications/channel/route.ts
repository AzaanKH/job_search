import { jsonError, readJson } from "@/lib/api";
import { parseApplicationChannel } from "@/lib/application-channels";
import { clearApplicationChannels, fillMissingChannels } from "@/lib/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `{ action: "fill", ids, applicationChannel }` records how you applied where
 * it is missing and returns the ids changed; `{ action: "undo", ... }` with
 * those ids clears them again.
 */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const channel = parseApplicationChannel(body.applicationChannel);
    if (!channel) throw new Error("Choose how you applied");
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is number => Number.isInteger(id) && (id as number) > 0) : [];
    if (ids.length === 0 || ids.length > 5000) throw new Error("ids must list 1 to 5000 applications");
    if (body.action === "fill") return Response.json({ ids: fillMissingChannels(ids, channel) });
    if (body.action === "undo") return Response.json({ ids: clearApplicationChannels(ids, channel) });
    throw new Error("action must be fill or undo");
  } catch (error) {
    return jsonError(error, 400);
  }
}
