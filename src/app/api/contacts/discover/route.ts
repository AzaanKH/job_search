import { jsonError, parseId, readJson } from "@/lib/api";
import { discoverContactsForJob, discoverContactsFromPage } from "@/lib/contacts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{canonicalJobId}` scans the role's postings; `{url, employer}` scans an employer team page. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    if (typeof body.url === "string" && body.url.trim()) {
      if (typeof body.employer !== "string" || !body.employer.trim()) throw new Error("employer is required with url");
      const result = await discoverContactsFromPage({
        url: body.url.trim(),
        employer: body.employer.trim(),
        canonicalJobId: body.canonicalJobId === undefined ? undefined : parseId(String(body.canonicalJobId)),
      });
      return Response.json(result);
    }
    return Response.json(discoverContactsForJob(parseId(String(body.canonicalJobId ?? ""))));
  } catch (error) {
    return jsonError(error, 400);
  }
}
