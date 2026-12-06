import { jsonError } from "@/lib/api";
import { HN_AREAS, listHnPosts, listHnThreads, type HnArea } from "@/lib/hn-hiring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Hacker News "Who is hiring?" posts in full. Track and dismiss go through /api/leads. */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const area = (params.get("area") ?? "local_remote") as HnArea;
    if (!HN_AREAS.includes(area)) throw new Error("Invalid area");
    const threads = listHnThreads();
    const thread = params.get("thread") ?? threads[0]?.thread ?? undefined;
    return Response.json({
      threads,
      thread: thread ?? null,
      posts: listHnPosts({
        thread: thread === "all" ? undefined : thread,
        area,
        entryLevelOnly: params.get("entry") === "1",
        query: params.get("q") ?? undefined,
        includeDismissed: params.get("dismissed") === "1",
      }),
    });
  } catch (error) {
    return jsonError(error, 400);
  }
}
