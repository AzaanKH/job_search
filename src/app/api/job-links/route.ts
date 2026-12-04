import { jsonError, readJson } from "@/lib/api";
import { addRolesFromLinks, parseLinks } from "@/lib/job-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** { text }: pasted text holding one or more job links. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const links = parseLinks(typeof body.text === "string" ? body.text : "");
    if (links.length === 0) throw new Error("Paste at least one job link");
    return Response.json({ results: await addRolesFromLinks(links) });
  } catch (error) {
    return jsonError(error, 400);
  }
}
