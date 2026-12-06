"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Check, ClipboardList, ExternalLink, HelpCircle, Loader2, RefreshCw, Users, X } from "lucide-react";
import { toast } from "sonner";
import { MarkAppliedMenu } from "@/components/MarkAppliedMenu";
import { Button } from "@/components/ui/button";
import type { DailyQueue, QueueItem } from "@/lib/daily-queue";
import OutreachPanel from "./OutreachPanel";
import { countLocationAreas, inLocationArea, type LocationArea } from "@/lib/location-area";
import RoleReader, { Fact, LocationAreaFilter, OpenedNote, type ReaderRole, type RoleShortcut } from "./RoleReader";
import { useUndoableActions } from "./useUndoableActions";

type QueueResponse = { queue: DailyQueue; visible: QueueItem[] };
type QueueRole = ReaderRole & { item: QueueItem };

export default function DailyQueuePanel({
  area,
  onAreaChange,
}: {
  area: LocationArea;
  onAreaChange: (area: LocationArea) => void;
}) {
  const [data, setData] = useState<QueueResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [outreachItemId, setOutreachItemId] = useState<number | null>(null);
  // Postings opened this visit: Mark applied becomes the next step for them.
  const [openedIds, setOpenedIds] = useState<ReadonlySet<number>>(new Set());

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

  const { exitingIds, hiddenIds, run } = useUndoableActions(load);

  useEffect(() => {
    // Initial fetch; the panel owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Apply, defer, and dismiss move on at once with Undo; see useUndoableActions.
  // The A shortcut opens the selected role's "How did you apply?" menu.
  const [applyMenuOpen, setApplyMenuOpen] = useState(false);

  const handle = (item: QueueItem, message: string, body: Record<string, unknown>) =>
    run(item.id, {
      message,
      description: `${item.title}, ${item.employer}`,
      commit: () =>
        request(`/api/queue/items/${item.id}`, { method: "POST", body: JSON.stringify(body), keepalive: true }).then(
          () => undefined
        ),
    });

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
      setOpenedIds((current) => new Set(current).add(item.id));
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
  // Counts follow what is on screen, including actions still in their undo window.
  const listed = visible.filter((item) => !hiddenIds.has(item.id));
  const remaining = listed.filter((item) => !exitingIds.has(item.id));
  const handled = queue.items.length - remaining.length;
  const total = handled + remaining.length;
  const areaCounts = countLocationAreas(remaining.map((item) => item.locations));
  const roles: QueueRole[] = listed
    .filter((item) => inLocationArea(item.locations, area))
    .map((item) => ({ ...item, item }));
  const remainingInArea = roles.filter((role) => !exitingIds.has(role.id)).length;

  return (
    <section>
      <div className="mb-4">
        <h2 className="text-lg font-semibold tracking-tight">Today</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          The best eligible roles for {formatQueueDate(queue.date)}. When you handle one, the next best match takes its place.
        </p>
        {/* A grid, not flex-wrap: the layout must not depend on how long the count is. */}
        <div className="mt-3 grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
          <LocationAreaFilter value={area} counts={areaCounts} onChange={onAreaChange} />
          <div className="flex min-w-0 items-center gap-3 sm:justify-end">
            <ProgressMeter handled={handled} total={total} />
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={isLoading}>
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Refresh
            </Button>
          </div>
        </div>
      </div>

      {remainingInArea === 0 && remaining.length > 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h3 className="text-base font-semibold">No roles in this area today</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            The {remaining.length} left today are elsewhere. Matches has every role in this area, beyond today&apos;s picks.
          </p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => onAreaChange("all")}>
            Show everywhere
          </Button>
        </div>
      ) : remainingInArea === 0 && queue.items.length > 0 ? (
        <div className="rounded-lg border border-dashed border-approved/40 p-10 text-center">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-approved/15 text-approved motion-safe:animate-in motion-safe:zoom-in-75 motion-safe:fade-in-0 motion-safe:duration-300 motion-safe:ease-out">
            <Check className="h-5 w-5" strokeWidth={2.5} aria-hidden="true" />
          </span>
          <h3 className="mt-3 text-base font-semibold">You&apos;re done for today</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            You handled all {handled} roles that met the bar. Refresh after the next sync for new postings, or keep going
            in Matches.
          </p>
        </div>
      ) : remainingInArea === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h3 className="text-base font-semibold">Nothing to review today</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            No eligible role met the bar today. Matches also lists roles whose eligibility is unconfirmed.
          </p>
        </div>
      ) : (
        <RoleReader
          roles={roles}
          exitingIds={exitingIds}
          listLabel="Roles to review today"
          shortcuts={({ item }): RoleShortcut[] =>
            busyItemId === item.id
              ? []
              : [
                  { key: "o", label: "open", run: () => void open(item) },
                  { key: "a", label: "applied", run: () => setApplyMenuOpen(true) },
                  { key: "p", label: "prepare", run: () => window.location.assign(`/prepare/${item.canonicalJobId}`) },
                  {
                    key: "d",
                    label: "defer 3 days",
                    run: () => handle(item, "Deferred for 3 days", { action: "defer", untilDate: addDays(queue.date, 3) }),
                  },
                  { key: "x", label: "dismiss", run: () => handle(item, "Dismissed", { action: "dismiss" }) },
                ]
          }
          renderFacts={({ item }) => <Fact label="Availability">{availability(item)}</Fact>}
          renderAside={({ item }) => (
            <div className="space-y-3">
              {openedIds.has(item.id) ? <OpenedNote /> : null}
              {item.state === "clarification" ? (
                <p className="rounded-md border border-pending/40 px-3 py-2 text-sm">
                  <span className="font-medium">Needs clarification:</span> {item.clarificationNote}
                </p>
              ) : null}
              {outreachItemId === item.id ? <OutreachPanel canonicalJobId={item.canonicalJobId} /> : null}
            </div>
          )}
          renderActions={({ item }) => {
            const busy = busyItemId === item.id;
            const opened = openedIds.has(item.id);
            const openPosting = (
              <Button
                key="open"
                size="sm"
                variant={opened ? "outline" : "default"}
                disabled={busy}
                onClick={() => void open(item)}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
                {busy ? "Checking it’s still open…" : opened ? "Open again" : "Open posting"}
              </Button>
            );
            const markApplied = (
              <MarkAppliedMenu
                key="apply"
                variant={opened ? "default" : "outline"}
                disabled={busy}
                open={applyMenuOpen}
                onOpenChange={setApplyMenuOpen}
                onApply={(applicationChannel) => handle(item, "Marked applied", { action: "apply", applicationChannel })}
              />
            );
            return (
              <>
                {opened ? [markApplied, openPosting] : [openPosting, markApplied]}
                <Button size="sm" variant="outline" asChild>
                  <a href={`/prepare/${item.canonicalJobId}`}>
                    <ClipboardList className="h-4 w-4" /> Prepare
                  </a>
                </Button>
                <Button
                  size="sm"
                  variant={outreachItemId === item.id ? "secondary" : "outline"}
                  aria-expanded={outreachItemId === item.id}
                  onClick={() => setOutreachItemId((current) => (current === item.id ? null : item.id))}
                >
                  <Users className="h-4 w-4" /> Outreach
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => handle(item, "Deferred for 3 days", { action: "defer", untilDate: addDays(queue.date, 3) })}
                >
                  <CalendarClock className="h-4 w-4" /> Defer 3 days
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    const note = window.prompt("What needs clarification?");
                    if (note?.trim()) void act(item, { action: "clarify", note }, "Clarification requested");
                  }}
                >
                  <HelpCircle className="h-4 w-4" /> Clarify
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => handle(item, "Dismissed", { action: "dismiss" })}
                >
                  <X className="h-4 w-4" /> Dismiss
                </Button>
              </>
            );
          }}
        />
      )}
    </section>
  );
}

function ProgressMeter({ handled, total }: { handled: number; total: number }) {
  const percent = total > 0 ? Math.round((handled / total) * 100) : 0;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div
        role="progressbar"
        aria-label="Handled today"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={handled}
        className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-approved motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-out"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="truncate text-sm tabular-nums text-muted-foreground">
        {handled} of {total} handled today
      </p>
    </div>
  );
}

function availability(item: QueueItem) {
  if (item.verificationState === "open" && item.verifiedAt) return `Verified open ${timeAgo(item.verifiedAt)}`;
  if (item.verificationState === "blocked" || item.verificationState === "inconclusive") {
    return `Last check ${item.verificationState}`;
  }
  return "Not verified yet; checked when you open it";
}

function formatQueueDate(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function timeAgo(timestamp: number) {
  const hours = Math.floor((Date.now() - timestamp) / 3_600_000);
  if (hours < 1) return "within the hour";
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
