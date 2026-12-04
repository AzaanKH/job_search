"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ExternalLink, Link2, Loader2, Plus, RefreshCw, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Lead, LeadArea, LeadSignal, LeadStatus, SignalsReport, SignalSource } from "@/lib/company-signals";
import type { LinkResult } from "@/lib/job-links";
import { money } from "@/lib/money";
import { cn } from "@/lib/utils";

const AREAS: Array<{ value: LeadArea; label: string }> = [
  { value: "local_remote", label: "Washington or remote" },
  { value: "local", label: "Washington" },
  { value: "all", label: "Everywhere" },
];
const SOURCES: Array<{ value: SignalSource | "all"; label: string }> = [
  { value: "all", label: "All signals" },
  { value: "hn", label: "Hiring posts" },
  { value: "form_d", label: "Funding" },
];
const STATUSES: Array<{ value: LeadStatus; label: string }> = [
  { value: "new", label: "New" },
  { value: "tracked", label: "Tracked" },
  { value: "dismissed", label: "Dismissed" },
];

export default function LeadsClient({ formDConfigured }: { formDConfigured: boolean }) {
  const [area, setArea] = useState<LeadArea>("local_remote");
  const [source, setSource] = useState<SignalSource | "all">("all");
  const [status, setStatus] = useState<LeadStatus>("new");
  const [entryOnly, setEntryOnly] = useState(false);
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ area, source, status, entry: entryOnly ? "1" : "0" });
    try {
      setLeads((await request<{ leads: Lead[] }>(`/api/leads?${params}`)).leads);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load leads");
      setLeads([]);
    }
  }, [area, source, status, entryOnly]);

  useEffect(() => {
    // Fetch whenever a filter changes; the list owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    try {
      const { report } = await request<{ report: SignalsReport }>("/api/leads", { action: "refresh" });
      toast.success("Signals refreshed", { description: describeReport(report) });
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not refresh");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="space-y-8">
      <PasteLinks />

      <section aria-labelledby="leads-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="leads-heading" className="text-xl font-semibold tracking-tight">
              Who is hiring
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Near home first, then roles open to new grads and interns, then recent funding.
              {formDConfigured ? null : " Funding signals are off until SEC_USER_AGENT is set in .env.local."}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
            {refreshing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            Refresh now
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl label="Area" value={area} segments={AREAS} onChange={setArea} />
          <SegmentedControl label="Signal" value={source} segments={SOURCES} onChange={setSource} />
          <SegmentedControl label="Status" value={status} segments={STATUSES} onChange={setStatus} />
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
        </div>

        {leads === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading leads
          </p>
        ) : leads.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
            {status === "new"
              ? "No leads match these filters. Refresh to read the latest Hacker News thread and Form D filings, or widen the area."
              : `No ${status} leads yet.`}
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {leads.map((lead) => (
              <LeadRow key={lead.companyKey} lead={lead} onChanged={load} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function LeadRow({ lead, onChanged }: { lead: Lead; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [link, setLink] = useState(lead.website ?? "");
  const [busy, setBusy] = useState(false);
  const latest = lead.signals[0];

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const result = await request<{ company?: { active: boolean; board: boolean } }>("/api/leads", { companyKey: lead.companyKey, ...body });
      toast.success(done, {
        description:
          body.action === "track"
            ? result.company?.board
              ? "Its job board syncs with the next run; postings land in Matches."
              : "Added paused: no job board in that link. Find it with scripts/resolve-company-ats.ts."
            : lead.company,
      });
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{lead.company}</span>
            {lead.local ? <Badge variant="secondary">Washington</Badge> : null}
            {lead.remote ? <Badge variant="outline">Remote in the US</Badge> : null}
            {lead.entryLevel ? <Badge className="bg-approved/15 text-approved hover:bg-approved/15">Interns or new grads</Badge> : null}
            {lead.raised ? <Badge className="bg-pending/15 text-pending hover:bg-pending/15">Raised {money(lead.raised)}</Badge> : null}
            {lead.onCompanies ? <Badge variant="outline">On Companies</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            <span className="text-foreground/80">{latest.headline}</span>
            <span className="whitespace-nowrap"> — {sourceLabel(latest.source)}, {formatDate(latest.signalAt)}</span>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {lead.status === "new" ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setTracking((value) => !value)} disabled={busy} aria-expanded={tracking}>
                <Plus aria-hidden="true" /> Track
              </Button>
              <Button size="icon-sm" variant="ghost" onClick={() => act({ action: "dismiss" }, "Dismissed")} disabled={busy} aria-label={`Dismiss ${lead.company}`}>
                <X aria-hidden="true" />
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => act({ action: "restore" }, "Moved back to New")} disabled={busy}>
              <RotateCcw aria-hidden="true" /> Back to New
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label={open ? "Hide signals" : "Show signals"}>
            <ChevronDown className={cn("transition-transform duration-200", open && "rotate-180")} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {tracking ? (
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void act({ action: "track", link }, `Tracking ${lead.company}`);
          }}
        >
          <Input
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="Job board, careers page, or homepage link"
            aria-label={`Careers link for ${lead.company}`}
            className="sm:max-w-md"
            required
          />
          <Button type="submit" size="sm" disabled={busy || !link.trim()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            Add to Companies
          </Button>
        </form>
      ) : null}

      {open ? (
        <ol className="mt-3 space-y-3 border-l pl-4">
          {lead.signals.map((signal) => (
            <SignalItem key={signal.id} signal={signal} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

function SignalItem({ signal }: { signal: LeadSignal }) {
  return (
    <li className="space-y-1 text-sm">
      <p>
        <span className="font-medium">{sourceLabel(signal.source)}</span>{" "}
        <span className="text-muted-foreground">{formatDate(signal.signalAt)}</span>
        {signal.location ? <span className="text-muted-foreground">, {signal.location}</span> : null}
      </p>
      <p className="text-foreground/80">{signal.headline}</p>
      {signal.detail ? <p className="max-w-3xl text-muted-foreground">{signal.detail}</p> : null}
      <p className="flex flex-wrap gap-3">
        <a href={signal.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">
          {signal.source === "hn" ? "Read the post" : "Open the filing"} <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
        {signal.website ? (
          <a href={signal.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">
            Company link <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}
      </p>
    </li>
  );
}

const LINK_STATUS: Record<LinkResult["status"], { label: string; tone: string }> = {
  added: { label: "In Matches", tone: "text-approved" },
  filtered: { label: "Saved, not in Matches", tone: "text-pending" },
  not_found: { label: "Not on the board", tone: "text-pending" },
  unsupported: { label: "Not supported", tone: "text-rejected" },
  failed: { label: "Board failed", tone: "text-rejected" },
};

function PasteLinks() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<LinkResult[]>([]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { results: next } = await request<{ results: LinkResult[] }>("/api/job-links", { text });
      setResults(next);
      const added = next.filter((result) => result.status === "added").length;
      toast.success(`${added} of ${next.length} ${next.length === 1 ? "link" : "links"} now in Matches`);
      if (added === next.length) setText("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add those links");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="links-heading" className="space-y-3 rounded-md border p-4">
      <div>
        <h2 id="links-heading" className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          <Link2 className="h-4 w-4" aria-hidden="true" /> Add roles from links
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Paste employer job links you found on Simplify, LinkedIn, or anywhere else, one or many. Each company&apos;s own job board
          is added to Companies and synced; the app never reads the site you copied the link from.
        </p>
      </div>
      <form onSubmit={submit} className="space-y-2">
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={"https://jobs.ashbyhq.com/acme/1b2c…\nhttps://acme.wd5.myworkdayjobs.com/External/job/…"}
          aria-label="Job links"
          rows={3}
          className="font-mono text-xs"
        />
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
          {busy ? "Syncing boards" : "Add roles"}
        </Button>
      </form>
      {results.length ? (
        <ul className="space-y-1.5 text-sm">
          {results.map((result) => (
            <li key={result.url} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
              <span className={cn("w-44 shrink-0 font-medium", LINK_STATUS[result.status].tone)}>{LINK_STATUS[result.status].label}</span>
              <span className="min-w-0">
                <span className="block truncate">
                  {result.title ? `${result.title}, ${result.company}` : (result.company ?? result.url)}
                </span>
                {result.note ? <span className="block text-muted-foreground">{result.note}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function describeReport(report: SignalsReport) {
  const part = (name: string, value: SignalsReport["hn"] | SignalsReport["formD"]) =>
    "added" in value ? `${name}: ${value.added} new` : "error" in value ? `${name} failed: ${value.error}` : `${name}: ${value.skipped}`;
  return `${part("Hacker News", report.hn)}. ${part("Form D", report.formD)}.`;
}

function sourceLabel(source: SignalSource) {
  return source === "hn" ? "Hacker News post" : "SEC Form D";
}

function formatDate(value: number) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}
