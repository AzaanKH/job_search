"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Check, ExternalLink, FileText, HelpCircle, Loader2, RefreshCw, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DailyQueue, QueueItem } from "@/lib/daily-queue";
import { postingDateLabels } from "@/lib/posting-dates";
import OutreachPanel from "./OutreachPanel";

type QueueResponse = { queue: DailyQueue; visible: QueueItem[] };

export default function DailyQueuePanel() {
  const [data, setData] = useState<QueueResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [outreachItemId, setOutreachItemId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setData(await request<QueueResponse>(`/api/queue?timezone=${encodeURIComponent(timezone)}`));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load the queue");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // Initial fetch; the panel owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (item: QueueItem, body: Record<string, unknown>, success: string) => {
    setBusyItemId(item.id);
    try {
      await request(`/api/queue/items/${item.id}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(success);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update the queue");
    } finally {
      setBusyItemId(null);
    }
  };

  // Opening a role rechecks availability first, so a posting that closed
  // overnight is removed instead of costing an application.
  const open = async (item: QueueItem) => {
    const tab = window.open("about:blank", "_blank");
    setBusyItemId(item.id);
    try {
      const { check } = await request<{ check: { result: string; evidence: string } | null }>(
        `/api/queue/items/${item.id}/open`,
        { method: "POST" }
      );
      if (check?.result === "closed") {
        tab?.close();
        toast.warning("This role has closed and was removed from the queue", { description: check.evidence });
        await load();
        return;
      }
      if (check && check.result !== "open") {
        toast.info(`Availability check ${check.result}; opening anyway`, { description: check.evidence });
      }
      if (tab) tab.location.href = item.url;
    } catch (error) {
      tab?.close();
      toast.error(error instanceof Error ? error.message : "Unable to check the role");
    } finally {
      setBusyItemId(null);
    }
  };

  if (isLoading && !data) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Building today&apos;s queue…
      </div>
    );
  }
  if (!data) return null;

  const { queue, visible } = data;
  const handled = queue.items.length - visible.length;

  return (
    <section>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Today&apos;s Queue</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Top eligible roles for {queue.date} ({queue.timezone}), ranked by fit, freshness, verification,
            and deadlines. Handled roles are replaced by the next-best match until every eligible role is handled.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{visible.length} to review</Badge>
          {handled > 0 ? <Badge variant="secondary">{handled} handled today</Badge> : null}
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={isLoading}>
            {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Refresh
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h3 className="text-base font-semibold">Queue is clear</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {queue.items.length === 0
              ? "No eligible roles met the bar today. Check unknown-eligibility roles under Recommendations."
              : "Every role that met the bar has been handled. Refresh after the next sync for new postings."}
          </p>
        </div>
      ) : (
        <ol className="divide-y rounded-lg border">
          {visible.map((item) => (
            <li key={item.id} className="grid gap-3 p-4 lg:grid-cols-[3rem_minmax(0,1fr)_auto] lg:items-start">
              <div className="text-2xl font-bold tabular-nums text-muted-foreground">#{item.rank}</div>
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => void open(item)}
                  disabled={busyItemId === item.id}
                  className="inline-flex min-w-0 items-center gap-1.5 text-left font-medium hover:underline"
                >
                  <span className="truncate">{item.title}</span>
                  <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
                <div className="text-xs text-muted-foreground">
                  {item.employer} - {item.location}
                </div>
                <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                  {postingDateLabels(item).join(" · ")}
                </div>
                <p className="mt-2 text-sm">{item.explanation}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  <Badge variant="secondary">rank {item.rankScore}</Badge>
                  <VerificationBadge item={item} />
                  {item.state === "clarification" ? (
                    <Badge variant="outline" title={item.clarificationNote}>
                      needs clarification
                    </Badge>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 lg:justify-end">
                <Button size="sm" disabled={busyItemId === item.id} onClick={() => void act(item, { action: "apply" }, "Marked as applied")}>
                  <Check className="h-4 w-4" /> Applied
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyItemId === item.id}
                  onClick={() => void act(item, { action: "defer", untilDate: addDays(queue.date, 3) }, "Deferred for 3 days")}
                >
                  <CalendarClock className="h-4 w-4" /> Defer 3d
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyItemId === item.id}
                  onClick={() => {
                    const note = window.prompt("What needs clarification?");
                    if (note?.trim()) void act(item, { action: "clarify", note }, "Clarification requested");
                  }}
                >
                  <HelpCircle className="h-4 w-4" /> Clarify
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <a href={`/resume?job=${item.canonicalJobId}`}>
                    <FileText className="h-4 w-4" /> Tailor
                  </a>
                </Button>
                <Button
                  size="sm"
                  variant={outreachItemId === item.id ? "secondary" : "outline"}
                  onClick={() => setOutreachItemId((current) => (current === item.id ? null : item.id))}
                >
                  <Users className="h-4 w-4" /> Outreach
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busyItemId === item.id}
                  onClick={() => void act(item, { action: "dismiss" }, "Dismissed")}
                >
                  <X className="h-4 w-4" /> Dismiss
                </Button>
              </div>
              {outreachItemId === item.id ? (
                <div className="lg:col-span-3">
                  <OutreachPanel canonicalJobId={item.canonicalJobId} />
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function VerificationBadge({ item }: { item: QueueItem }) {
  if (item.verificationState === "open" && item.verifiedAt) {
    return <Badge variant="outline">verified {timeAgo(item.verifiedAt)}</Badge>;
  }
  if (item.verificationState === "blocked" || item.verificationState === "inconclusive") {
    return <Badge variant="outline">check {item.verificationState}</Badge>;
  }
  return <Badge variant="outline">unverified</Badge>;
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function timeAgo(timestamp: number) {
  const hours = Math.floor((Date.now() - timestamp) / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
