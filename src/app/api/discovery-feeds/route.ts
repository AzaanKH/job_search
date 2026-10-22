import { jsonError, parseRequiredBoolean, readJson } from "@/lib/api";
import { listDiscoveryFeeds, syncDiscoveryFeed, upsertDiscoveryFeed } from "@/lib/discovery-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ feeds: listDiscoveryFeeds() });
  } catch (error) {
    return jsonError(error);
  }
}

/** Creates/updates a feed by name; `{ sync: true }` also imports it now. */
export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const seasons = body.seasons ?? [];
    if (!Array.isArray(seasons) || seasons.some((season) => typeof season !== "string")) {
      throw new Error("seasons must be an array of strings");
    }
    upsertDiscoveryFeed({
      name: String(body.name ?? ""),
      kind: body.kind === "jobbie" ? "jobbie" : "simplify",
      location: String(body.location ?? ""),
      seasons: seasons as string[],
      enabled: parseRequiredBoolean(body.enabled, "enabled"),
      completeFeed: parseRequiredBoolean(body.completeFeed, "completeFeed"),
    });
    const feed = listDiscoveryFeeds().find((entry) => entry.name === String(body.name).trim());
    if (body.sync === true && feed) {
      return Response.json({ feed, report: await syncDiscoveryFeed(feed) });
    }
    return Response.json({ feed });
  } catch (error) {
    return jsonError(error, 400);
  }
}
