"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApplicationRecord, OutcomeEventType } from "@/lib/applications";
import type { FunnelDimension, FunnelGroup, FunnelReport, Rate } from "@/lib/funnel-analytics";
import type { OutreachThread } from "@/lib/outreach";

const DIMENSIONS: Array<{ value: FunnelDimension; label: string }> = [
  { value: "source", label: "Source" },
  { value: "role_type", label: "Role type" },
  { value: "variant", label: "Resume variant" },
  { value: "channel", label: "Channel" },
  { value: "outreach", label: "Outreach" },
];
const OUTCOMES: OutcomeEventType[] = ["screening", "interview", "offer", "rejection", "withdrawal"];

export default function ApplicationsClient() {
  const [dimension, setDimension] = useState<FunnelDimension>("source");
  const [since, setSince] = useState("");
  const [report, setReport] = useState<FunnelReport | null>(null);
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [due, setDue] = useState<OutreachThread[]>([]);
  const [loading, setLoading] = useState(true);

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
      await request(`/api/applications/${applicationId}/events`, { method: "POST", body: JSON.stringify({ type, occurredAt }) });
      toast.success(`Recorded ${type}`);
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

  const deleteEvent = async (applicationId: number, eventId: number) => {
    if (!window.confirm("Delete this outcome?")) return;
    try {
      await request(`/api/applications/${applicationId}/events?eventId=${eventId}`, { method: "DELETE" });
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete outcome");
    }
  };

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Funnel</h2>
            {report ? <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{report.attribution}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {DIMENSIONS.map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={dimension === option.value ? "default" : "outline"}
                onClick={() => setDimension(option.value)}
              >
                {option.label}
              </Button>
            ))}
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              since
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
                <li>Rates use every submitted application as the denominator; brackets are 95% intervals.</li>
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
          <ul className="divide-y rounded-lg border text-sm">
            {due.map((thread) => (
              <li key={thread.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div>
                  <span className="font-medium">{thread.contact.name ?? thread.contact.email}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {thread.job?.title} at {thread.job?.employer} · sent {thread.lastSentAt ? new Date(thread.lastSentAt).toLocaleDateString() : ""}
                  </span>
                </div>
                <Badge variant="destructive">due {thread.followUpAt ? new Date(thread.followUpAt).toLocaleDateString() : ""}</Badge>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Open the role&apos;s Outreach panel in Today&apos;s Queue to draft the follow-up.</p>
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight">Applications ({applications.length})</h2>
        {applications.length === 0 ? null : (
          <ul className="divide-y rounded-lg border">
            {applications.map((application) => (
              <ApplicationRow
                key={application.id}
                application={application}
                onLog={logOutcome}
                onDelete={deleteEvent}
                onSetSubmitted={setSubmitted}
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
          <Badge variant="outline" className="ml-2" title="Fewer than 5 applications">
            small sample
          </Badge>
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
      <span className="block text-[10px] text-muted-foreground">
        [{pct(value.low)}–{pct(value.high)}]
      </span>
    </span>
  );
}

function ApplicationRow({
  application,
  onLog,
  onDelete,
  onSetSubmitted,
}: {
  application: ApplicationRecord;
  onLog: (applicationId: number, type: OutcomeEventType, date: string) => Promise<void>;
  onDelete: (applicationId: number, eventId: number) => Promise<void>;
  onSetSubmitted: (applicationId: number, date: string) => Promise<void>;
}) {
  const [type, setType] = useState<OutcomeEventType>("screening");
  const [date, setDate] = useState("");
  return (
    <li className="grid gap-3 p-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
      <div className="min-w-0">
        <div className="font-medium">{application.title}</div>
        <div className="text-xs text-muted-foreground">
          {application.employer} · applied {application.submittedAt ? new Date(application.submittedAt).toLocaleDateString() : "date unknown"} ·
          source {application.discoverySource ?? "not recorded"} · {application.roleCategory ?? "role type not recorded"} · resume{" "}
          {application.resumeVariantId ?? "not recorded"}
          {application.applicationChannel ? ` · via ${application.applicationChannel}` : ""}
          {application.outreachThreads ? ` · ${application.outreachThreads} outreach` : ""}
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {application.events.map((event) => (
            <Badge key={event.id} variant={event.eventType === "rejection" ? "destructive" : event.eventType === "offer" ? "default" : "secondary"}>
              {event.eventType} {new Date(event.occurredAt).toLocaleDateString()}
              {event.source !== "user" ? ` · ${event.source}` : ""}
              {event.eventType !== "submitted" ? (
                <button type="button" className="ml-1" aria-label="Delete outcome" onClick={() => void onDelete(application.id, event.id)}>
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </Badge>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={type}
          onChange={(event) => setType(event.target.value as OutcomeEventType)}
          className="h-8 rounded-md border bg-transparent px-2 text-sm"
          aria-label="Outcome"
        >
          {OUTCOMES.map((outcome) => (
            <option key={outcome} value={outcome}>
              {outcome}
            </option>
          ))}
        </select>
        <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="h-8 w-36" aria-label="Date" />
        <Button size="sm" onClick={() => void onLog(application.id, type, date)}>
          <Plus className="h-4 w-4" /> Log
        </Button>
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

function pct(value: number) {
  return `${Math.round(value * 100)}%`;
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
