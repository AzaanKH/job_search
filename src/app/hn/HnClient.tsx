"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ExternalLink, Loader2, Mail, Plus, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { HnArea, HnLink, HnLinkKind, HnPost } from "@/lib/hn-hiring";
import { cn } from "@/lib/utils";

const AREAS: Array<{ value: HnArea; label: string }> = [
  { value: "local_remote", label: "Washington or remote" },
  { value: "local", label: "Washington" },
  { value: "all", label: "Everywhere" },
];

const KIND_LABELS: Record<HnLinkKind, string> = {
  board: "Job board",
  careers: "Careers",
  apply: "Apply form",
  email: "Email",
  company: "Company site",
  other: "Link",
};

type Response = { threads: Array<{ thread: string; posts: number }>; thread: string | null; posts: HnPost[] };

export default function HnClient() {
  const [area, setArea] = useState<HnArea>("local_remote");
  const [thread, setThread] = useState<string | null>(null);
  const [entryOnly, setEntryOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [data, setData] = useState<Response | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ area, entry: entryOnly ? "1" : "0" });
    if (thread) params.set("thread", thread);
    if (debouncedQuery) params.set("q", debouncedQuery);
    try {
      setData(await request<Response>(`/api/hn?${params}`));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load posts");
    }
  }, [area, thread, entryOnly, debouncedQuery]);

  useEffect(() => {
    // Fetch whenever a filter changes; the list owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    try {
      await request("/api/leads", { action: "refresh" });
      toast.success("Read the latest Hacker News threads");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not refresh");
    } finally {
      setRefreshing(false);
    }
  }

  const selectedThread = thread ?? data?.thread ?? "all";

  return (
    <div className="space-y-6">
      <WhereToLook />

      <section aria-labelledby="hn-posts" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="hn-posts" className="text-xl font-semibold tracking-tight">
            Posts
          </h2>
          <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
            {refreshing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            Read latest threads
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            Thread
            <select
              value={selectedThread}
              onChange={(event) => setThread(event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground"
            >
              {data?.threads.map((entry) => (
                <option key={entry.thread} value={entry.thread}>
                  {entry.thread} ({entry.posts})
                </option>
              ))}
              <option value="all">All months</option>
            </select>
          </label>
          <SegmentedControl label="Area" value={area} segments={AREAS} onChange={setArea} />
          <button
            type="button"
            aria-pressed={entryOnly}
            onClick={() => setEntryOnly((value) => !value)}
            className={cn(
              "rounded-md border px-3 py-1.5 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
              entryOnly ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            Mentions interns or new grads
          </button>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search: C#, Azure, backend, a company…"
              aria-label="Search posts"
              className="h-8 pl-8"
            />
          </div>
        </div>

        {data === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading posts
          </p>
        ) : data.posts.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
            {data.threads.length === 0
              ? "No threads read yet. Read latest threads fetches the current and previous month."
              : "No posts match these filters. Try Everywhere, another month, or a shorter search."}
          </p>
        ) : (
          <>
            <p className="text-sm tabular-nums text-muted-foreground">
              {data.posts.length} {data.posts.length === 1 ? "post" : "posts"}
            </p>
            <ul className="space-y-3">
              {data.posts.map((post) => (
                <PostCard key={post.id} post={post} onChanged={load} />
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

function WhereToLook() {
  return (
    <section aria-labelledby="where-to-look" className="rounded-md border p-4">
      <h2 id="where-to-look" className="text-base font-semibold">
        Where to look
      </h2>
      <ol className="mt-2 grid gap-2 text-sm text-muted-foreground md:grid-cols-3">
        <li>
          <span className="font-medium text-foreground">1. A job board link.</span> Apply there, and press{" "}
          <span className="font-medium text-foreground">Track board</span> so its other roles reach Matches.
        </li>
        <li>
          <span className="font-medium text-foreground">2. An email address.</span> Often a founder or the hiring engineer. Send
          three or four sentences: what you built that fits, and a link to your resume.
        </li>
        <li>
          <span className="font-medium text-foreground">3. Neither.</span> Read the post for its instructions, then use{" "}
          <span className="font-medium text-foreground">Find careers page</span>. A new thread opens on the first weekday of each
          month; the first days get the most attention.
        </li>
      </ol>
    </section>
  );
}

function PostCard({ post, onChanged }: { post: HnPost; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const where = post.whereToApply;
  const hasCareersLink = post.links.some((link) => link.kind === "board" || link.kind === "careers");
  // Clamp only what can be expanded: long posts, or short ones with several paragraphs.
  const long = post.body.length > 240 || post.body.split("\n").filter(Boolean).length > 3;

  async function act(body: Record<string, unknown>, done: string, description?: string) {
    setBusy(true);
    try {
      await request("/api/leads", { companyKey: post.companyKey, ...body });
      toast.success(done, { description });
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-md border px-4 py-3">
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{post.company}</span>
            {post.stage ? <Badge variant="outline">{post.stage}</Badge> : null}
            {post.local ? <Badge variant="secondary">Washington</Badge> : null}
            {post.remote ? <Badge variant="outline">Remote in the US</Badge> : null}
            {post.entryLevel ? <Badge className="bg-approved/15 text-approved hover:bg-approved/15">Interns or new grads</Badge> : null}
            {post.onCompanies ? <Badge variant="outline">On Companies</Badge> : null}
          </div>
          <dl className="grid gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
            {post.roles.length ? <Fact term="Roles" value={post.roles.join(" · ")} /> : null}
            {post.location ? <Fact term="Where" value={post.location} /> : null}
            {post.salary ? <Fact term="Pay" value={post.salary} /> : null}
            {post.employment.length ? <Fact term="Type" value={post.employment.join(", ")} /> : null}
          </dl>
          <p className="text-xs text-muted-foreground">
            {post.thread ? `${post.thread} thread, ` : ""}
            posted {formatDate(post.postedAt)}
            {post.author ? ` by ${post.author}` : ""}
          </p>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={() => act({ action: "dismiss" }, "Dismissed", `${post.company} is hidden here and on Leads`)}
          disabled={busy}
          aria-label={`Dismiss ${post.company}`}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <div className="mt-3 flex flex-col gap-2 rounded-md bg-muted/40 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-sm">
          <p className="font-medium">Where to apply</p>
          <p className="text-muted-foreground">{where.note}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" asChild>
            <a href={where.url} target={where.kind === "email" ? undefined : "_blank"} rel="noreferrer">
              {where.kind === "email" ? <Mail aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}
              {where.kind === "email" ? where.label : where.kind === "post" ? "Read the post" : `Open ${KIND_LABELS[where.kind].toLowerCase()}`}
            </a>
          </Button>
          {where.kind === "board" && !post.onCompanies && post.status === "new" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                act({ action: "track", link: where.url }, `Tracking ${post.company}`, "Its job board syncs with the next run; roles land in Matches.")
              }
            >
              <Plus aria-hidden="true" /> Track board
            </Button>
          ) : null}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        {post.links.map((link) => (
          <LinkChip key={link.url} link={link} />
        ))}
        <a href={post.hnUrl} target="_blank" rel="noreferrer" className={LINK_CLASS}>
          <span className="text-muted-foreground">HN post:</span> news.ycombinator.com <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
        {hasCareersLink ? null : (
          <a href={post.careersSearchUrl} target="_blank" rel="noreferrer" className={LINK_CLASS}>
            <Search className="h-3 w-3" aria-hidden="true" /> Find careers page
          </a>
        )}
      </div>

      <div className="mt-3">
        <p className={cn("max-w-4xl whitespace-pre-line text-sm text-foreground/85", long && !open && "line-clamp-3")}>{post.body}</p>
        {long ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="mt-1 inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
          >
            {open ? "Show less" : "Show the full post"}
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform duration-200", open && "rotate-180")} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </li>
  );
}

const LINK_CLASS = "inline-flex min-w-0 items-center gap-1 text-primary underline-offset-4 hover:underline";

function LinkChip({ link }: { link: HnLink }) {
  return (
    <a href={link.url} target={link.kind === "email" ? undefined : "_blank"} rel="noreferrer" className={LINK_CLASS}>
      <span className="text-muted-foreground">{KIND_LABELS[link.kind]}:</span>
      <span className="truncate">{link.label}</span>
      {link.kind === "email" ? null : <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />}
    </a>
  );
}

function Fact({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}

function formatDate(value: number) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(
    url,
    body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}
