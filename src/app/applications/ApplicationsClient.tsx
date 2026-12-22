"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { ProofMark } from "@/components/ProofMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { APPLICATION_CHANNEL_LABELS, APPLICATION_CHANNELS, applicationChannelLabel, type ApplicationChannel } from "@/lib/application-channels";
import type { ApplicationRecord, OutcomeEventType } from "@/lib/applications";
import { cn } from "@/lib/utils";
import type { FunnelDimension, FunnelGroup, FunnelReport, Rate } from "@/lib/funnel-analytics";
import type { OutreachThread } from "@/lib/outreach";
import MailSuggestions from "./MailSuggestions";

const DIMENSIONS: Array<{ value: FunnelDimension; label: string }> = [
  { value: "source", label: "Source" },
  { value: "role_type", label: "Role type" },
  { value: "variant", label: "Resume" },
  { value: "channel", label: "Channel" },
  { value: "outreach", label: "Outreach" },
];
/** One click each; the rarer outcomes sit in the More menu. */
const QUICK_OUTCOMES: OutcomeEventType[] = ["screening", "interview", "rejection"];
const MORE_OUTCOMES: OutcomeEventType[] = ["offer", "withdrawal"];
const QUIET_AFTER_DAYS = 30;

type Stage = "waiting" | "active" | "closed";
type StageFilter = Stage | "all";

/** Waiting: no reply yet. Active: a screen or interview, no final answer. Closed: offer, rejection, or withdrawal. */
function stageOf(application: ApplicationRecord): Stage {
  const types = new Set(application.events.map((event) => event.eventType));
  if (types.has("offer") || types.has("rejection") || types.has("withdrawal")) return "closed";
  return types.has("screening") || types.has("interview") ? "active" : "waiting";
}
const EVENT_LABELS: Record<string, string> = {
  submitted: "Applied",
  screening: "Screen",
  interview: "Interview",
  offer: "Offer",
  rejection: "Rejected",
  withdrawal: "Withdrew",
};
const EVENT_TONES: Record<string, string> = {
  offer: "text-approved",
  rejection: "text-rejected",
  withdrawal: "text-muted-foreground",
};

export default function ApplicationsClient() {
  const [dimension, setDimension] = useState<FunnelDimension>("source");
  const [since, setSince] = useState("");
  const [report, setReport] = useState<FunnelReport | null>(null);
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [due, setDue] = useState<OutreachThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<StageFilter>("waiting");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ dimension });
      if (since) query.set("since", since);
      const [funnel, list, followUps] = await Promise.all([
        request<FunnelReport>(`/api/analytics/funnel?${query}`),
        request<{ applications: ApplicationRecord[] }>("/api/applications"),
        request<{ threads: OutreachThread[] }>("/api/outreach?due=true"),
      ]);
      setReport(funnel);
      setApplications(list.applications);
      setDue(followUps.threads);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load applications");
    } finally {
      setLoading(false);
    }
  }, [dimension, since]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const logOutcome = async (applicationId: number, type: OutcomeEventType, date: string) => {
    try {
      const occurredAt = date ? new Date(`${date}T12:00:00`).getTime() : Date.now();
      const before = new Set(applications.find((entry) => entry.id === applicationId)?.events.map((event) => event.id));
      const { application } = await request<{ application: ApplicationRecord }>(`/api/applications/${applicationId}/events`, {
        method: "POST",
        body: JSON.stringify({ type, occurredAt }),
      });
      const created = application.events.find((event) => !before.has(event.id));
      toast.success(`${EVENT_LABELS[type]} recorded for ${application.employer}`, {
        action: created
          ? {
              label: "Undo",
              onClick: () => {
                void request(`/api/applications/${applicationId}/events?eventId=${created.id}`, { method: "DELETE" })
                  .then(load)
                  .catch(() => toast.error("Unable to undo"));
              },
            }
          : undefined,
      });
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to record outcome");
    }
  };

  const setSubmitted = async (applicationId: number, date: string) => {
    try {
      if (!date) throw new Error("Pick the date you applied");
      await request(`/api/applications/${applicationId}`, {
        method: "PATCH",
        body: JSON.stringify({ submittedAt: new Date(`${date}T12:00:00`).getTime() }),
      });
      toast.success("Submission date saved");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save the date");
    }
  };

  const setChannel = async (applicationId: number, applicationChannel: ApplicationChannel) => {
    try {
      await request(`/api/applications/${applicationId}`, { method: "PATCH", body: JSON.stringify({ applicationChannel }) });
      // Reload so the funnel's channel breakdown counts it too.
      await load();
      toast.success(`Recorded: ${APPLICATION_CHANNEL_LABELS[applicationChannel]}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to record how you applied");
    }
  };

  const fillChannels = async (ids: number[], applicationChannel: ApplicationChannel) => {
    const label = APPLICATION_CHANNEL_LABELS[applicationChannel];
    if (!window.confirm(`Record "${label}" for ${ids.length} ${ids.length === 1 ? "application" : "applications"}? You can undo this right after.`)) return;
    const change = (action: "fill" | "undo", changed: number[]) =>
      request<{ ids: number[] }>("/api/applications/channel", {
        method: "POST",
        body: JSON.stringify({ action, ids: changed, applicationChannel }),
      });
    try {
      const { ids: filled } = await change("fill", ids);
      await load();
      toast.success(`Recorded "${label}" for ${filled.length}`, {
        duration: 15_000,
        action: {
          label: "Undo",
          onClick: () =>
            void change("undo", filled)
              .then(load)
              .catch(() => toast.error("Unable to undo")),
        },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to record how you applied");
    }
  };

  const deleteEvent = async (applicationId: number, eventId: number) => {
    if (!window.confirm("Delete this outcome?")) return;
    try {
      await request(`/api/applications/${applicationId}/events?eventId=${eventId}`, { method: "DELETE" });
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete outcome");
    }
  };

  const stageCounts = useMemo(() => {
    const counts = { waiting: 0, active: 0, closed: 0 };
    for (const application of applications) counts[stageOf(application)] += 1;
    return counts;
  }, [applications]);
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return applications.filter(
      (application) =>
        (stage === "all" || stageOf(application) === stage) &&
        (!needle || `${application.employer} ${application.title}`.toLowerCase().includes(needle))
    );
  }, [applications, search, stage]);

  const withoutChannel = visible.filter((application) => !application.applicationChannel);

  return (
    <div className="space-y-10">
      <MailSuggestions onChanged={load} />

      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Funnel</h2>
            {report ? <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{report.attribution}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl label="Group funnel by" value={dimension} segments={DIMENSIONS} onChange={setDimension} />
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Since
              <Input type="date" value={since} onChange={(event) => setSince(event.target.value)} className="h-8 w-36" />
            </label>
            {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
          </div>
        </div>

        {report ? (
          report.overall.submitted === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              No applications yet. Mark a queued role as applied, or log one below, to start the funnel.
            </div>
          ) : (
            <>
              <div className="rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead className="text-right">Applied</TableHead>
                      <TableHead className="text-right">Screen</TableHead>
                      <TableHead className="text-right">Interview</TableHead>
                      <TableHead className="text-right">Offer</TableHead>
                      <TableHead className="text-right">Rejected</TableHead>
                      <TableHead className="text-right">Withdrawn</TableHead>
                      <TableHead className="text-right">Open (stale)</TableHead>
                      <TableHead className="text-right">Days to interview</TableHead>
                      <TableHead className="text-right">Days to first response</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[report.overall, ...report.groups].map((group, index) => (
                      <FunnelRow key={group.key} group={group} emphasized={index === 0} />
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="space-y-1 text-xs text-muted-foreground">
                <li>Rates use every submitted application as the denominator. Hover a rate for its 95% interval.</li>
                {report.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </>
          )
        ) : null}
      </section>

      {due.length ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">Follow-ups due</h2>
          <ul className="divide-y rounded-lg border bg-card text-sm">
            {due.map((thread) => (
              <li key={thread.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                <div className="min-w-0">
                  <div className="font-medium">{thread.contact.name ?? thread.contact.email}</div>
                  <div className="text-xs text-muted-foreground">
                    {thread.job ? `${thread.job.title}, ${thread.job.employer}` : "Role not linked"}
                    {thread.lastSentAt ? `. Last sent ${shortDate(thread.lastSentAt)}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-3 text-xs font-medium">
                  {thread.followUpAt ? <span className="text-pending tabular-nums">Due {shortDate(thread.followUpAt)}</span> : null}
                  {thread.canonicalJobId ? (
                    <a href={`/prepare/${thread.canonicalJobId}#referral`} className="underline underline-offset-2">
                      Draft the follow-up
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight">
          Applications <span className="text-sm font-normal text-muted-foreground tabular-nums">{applications.length}</span>
        </h2>
        {applications.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              label="Show applications"
              value={stage}
              onChange={setStage}
              segments={[
                { value: "waiting", label: "Waiting", count: stageCounts.waiting },
                { value: "active", label: "In progress", count: stageCounts.active },
                { value: "closed", label: "Closed", count: stageCounts.closed },
                { value: "all", label: "All", count: applications.length },
              ]}
            />
            <label className="relative">
              <span className="sr-only">Search applications</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Company or role"
                className="h-8 w-52 pl-8"
              />
            </label>
          </div>
        ) : null}
        {withoutChannel.length > 0 ? (
          <div className="flex flex-col gap-2 rounded-md border border-pending/40 px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
            <span>
              {withoutChannel.length} of the {visible.length} shown {withoutChannel.length === 1 ? "does" : "do"} not say how
              you applied, so the funnel cannot compare referrals with cold applications. Search or filter first, then set
              them together; recorded ones stay as they are.
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" className="shrink-0">
                  Set all {withoutChannel.length} <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {APPLICATION_CHANNELS.map((channel) => (
                  <DropdownMenuItem
                    key={channel}
                    onSelect={() =>
                      void fillChannels(
                        withoutChannel.map((application) => application.id),
                        channel
                      )
                    }
                  >
                    {APPLICATION_CHANNEL_LABELS[channel]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
        {applications.length === 0 ? (
          loading ? null : (
            <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              Roles you mark applied in Today or Matches show up here.
            </p>
          )
        ) : visible.length === 0 ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {search.trim() ? "No application matches that search." : "Nothing here yet."}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {visible.map((application) => (
              <ApplicationRow
                key={application.id}
                application={application}
                onLog={logOutcome}
                onDelete={deleteEvent}
                onSetSubmitted={setSubmitted}
                onSetChannel={setChannel}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function FunnelRow({ group, emphasized }: { group: FunnelGroup; emphasized: boolean }) {
  return (
    <TableRow className={emphasized ? "bg-muted/40 font-medium" : undefined}>
      <TableCell>
        <span className="capitalize">{group.label}</span>
        {group.lowSample && !emphasized ? (
          <ProofMark status="query" label="Small sample: fewer than 5 applications" className="ml-1 align-middle" />
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">{group.submitted}</TableCell>
      <TableCell className="text-right"><RateCell value={group.screening} /></TableCell>
      <TableCell className="text-right"><RateCell value={group.interview} /></TableCell>
      <TableCell className="text-right"><RateCell value={group.offer} /></TableCell>
      <TableCell className="text-right tabular-nums">{group.rejected}</TableCell>
      <TableCell className="text-right tabular-nums">{group.withdrawn}</TableCell>
      <TableCell className="text-right tabular-nums">
        {group.open}
        {group.stale ? <span className="text-muted-foreground"> ({group.stale})</span> : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {group.daysToInterview.median !== undefined ? (
          <>
            {group.daysToInterview.median}d <span className="text-xs text-muted-foreground">median, n={group.daysToInterview.n}</span>
          </>
        ) : (
          <span className="text-muted-foreground">-</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {group.daysToFirstResponse.median !== undefined ? (
          <>
            {group.daysToFirstResponse.median}d <span className="text-xs text-muted-foreground">n={group.daysToFirstResponse.n}</span>
          </>
        ) : (
          <span className="text-muted-foreground">-</span>
        )}
      </TableCell>
    </TableRow>
  );
}

function RateCell({ value }: { value: Rate }) {
  return (
    <span className="tabular-nums" title={`95% interval ${pct(value.low)}–${pct(value.high)}`}>
      {pct(value.rate)} <span className="text-xs text-muted-foreground">({value.count})</span>
    </span>
  );
}

function ApplicationRow({
  application,
  onLog,
  onDelete,
  onSetSubmitted,
  onSetChannel,
}: {
  application: ApplicationRecord;
  onLog: (applicationId: number, type: OutcomeEventType, date: string) => Promise<void>;
  onDelete: (applicationId: number, eventId: number) => Promise<void>;
  onSetSubmitted: (applicationId: number, date: string) => Promise<void>;
  onSetChannel: (applicationId: number, channel: ApplicationChannel) => Promise<void>;
}) {
  const [date, setDate] = useState("");
  const [now] = useState(() => Date.now());
  const lastActivity = application.events.at(-1)?.occurredAt ?? application.submittedAt;
  const quietDays = lastActivity ? Math.floor((now - lastActivity) / 86_400_000) : undefined;
  const quiet = stageOf(application) !== "closed" && quietDays !== undefined && quietDays >= QUIET_AFTER_DAYS;
  // Events present on first render are history; later ones were just logged.
  const [seenEvents] = useState(() => new Set(application.events.map((event) => event.id)));
  const facts = [
    ["Source", application.discoverySource],
    ["Role type", application.roleCategory?.replace(/_/g, " ")],
    ["Resume", application.resumeVariantId],
    ["Channel", application.applicationChannel ? applicationChannelLabel(application.applicationChannel) : undefined],
    ["Outreach", application.outreachThreads ? String(application.outreachThreads) : undefined],
  ].filter((fact): fact is [string, string] => !!fact[1]);
  const outcomes = application.events.filter((event) => event.eventType !== "submitted");
  return (
    <li className="grid gap-3 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
      <div className="min-w-0">
        <div className="font-medium leading-snug">{application.title}</div>
        <div className="text-sm text-muted-foreground">{application.employer}</div>
        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Applied</dt>
            <dd className={cn("tabular-nums", !application.submittedAt && "text-pending")}>
              {application.submittedAt ? shortDate(application.submittedAt) : "Date not set"}
            </dd>
          </div>
          {facts.map(([label, value]) => (
            <div key={label} className="flex gap-1.5">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          {quiet ? <div className="text-pending tabular-nums">Quiet for {quietDays} days</div> : null}
        </dl>
        {outcomes.length ? (
          <ol className="mt-3 flex flex-wrap items-center gap-1.5 text-xs" aria-label="Outcomes">
            {outcomes.map((event) => (
              <li
                key={event.id}
                className={cn(
                  "group inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pl-2.5 pr-1.5",
                  !seenEvents.has(event.id) &&
                    "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-200 motion-safe:ease-out"
                )}
              >
                <span className={cn("font-medium", EVENT_TONES[event.eventType])}>{EVENT_LABELS[event.eventType] ?? event.eventType}</span>
                <span className="text-muted-foreground tabular-nums">{shortDate(event.occurredAt)}</span>
                {event.source !== "user" ? <span className="text-muted-foreground">from {event.source}</span> : null}
                <button
                  type="button"
                  aria-label={`Delete ${EVENT_LABELS[event.eventType] ?? event.eventType} outcome`}
                  onClick={() => void onDelete(application.id, event.id)}
                  className="rounded-full p-0.5 text-muted-foreground transition-opacity duration-150 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          type="date"
          value={date}
          onChange={(event) => setDate(event.target.value)}
          className="h-8 w-36"
          aria-label="Outcome date"
          title="Leave empty to record the outcome as today"
        />
        {QUICK_OUTCOMES.map((outcome) => (
          <Button key={outcome} size="sm" variant="outline" onClick={() => void onLog(application.id, outcome, date)}>
            {EVENT_LABELS[outcome]}
          </Button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" aria-label="More outcomes">
              More <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {MORE_OUTCOMES.map((outcome) => (
              <DropdownMenuItem key={outcome} onSelect={() => void onLog(application.id, outcome, date)}>
                {EVENT_LABELS[outcome]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {application.applicationChannel ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" title="Needed to compare which way of applying gets replies">
                How applied? <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {APPLICATION_CHANNELS.map((channel) => (
                <DropdownMenuItem key={channel} onSelect={() => void onSetChannel(application.id, channel)}>
                  {APPLICATION_CHANNEL_LABELS[channel]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {application.submittedAt ? null : (
          <Button
            size="sm"
            variant="outline"
            title="Use the date field as the day you applied; needed for time-to-interview"
            onClick={() => void onSetSubmitted(application.id, date)}
          >
            Set applied date
          </Button>
        )}
      </div>
    </li>
  );
}

function shortDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function pct(value: number) {
  return `${Math.round(value * 100)}%`;
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
