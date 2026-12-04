"use client";

import { useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { UnloggedApplication } from "@/lib/mail-unlogged";

const COLLAPSED = 8;

/**
 * Receipts and rejections in the mailbox for roles that were never logged.
 * Logging one adds the application with its real date, and its rejection when
 * there was one, so the funnel counts every application, not only the ones
 * made through the queue.
 */
export default function UnloggedApplications({
  suggestions,
  onChanged,
}: {
  suggestions: UnloggedApplication[];
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<number | "all" | null>(null);
  const [expanded, setExpanded] = useState(false);

  if (suggestions.length === 0) return null;

  const act = async (action: "log" | "dismiss", ids: number[], key: number | "all") => {
    setBusy(key);
    try {
      const response = await fetch("/api/mail-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        done?: number;
        failed?: Array<{ error: string }>;
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? "Could not save");
      if (data.failed?.length) {
        toast.error(`${data.failed.length} could not be ${action === "log" ? "logged" : "set aside"}`, {
          description: data.failed[0].error,
        });
      } else if (action === "log") {
        toast.success(data.done === 1 ? "Application logged" : `${data.done} applications logged`);
      }
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  const logAll = () => {
    const rejected = suggestions.filter((suggestion) => suggestion.rejectedAt).length;
    const message =
      `Log all ${suggestions.length} as applications?` +
      (rejected ? ` ${rejected} will also be recorded as rejected.` : "") +
      " Set aside any that are not yours first.";
    if (window.confirm(message))
      void act(
        "log",
        suggestions.map((suggestion) => suggestion.id),
        "all"
      );
  };

  const shown = expanded ? suggestions : suggestions.slice(0, COLLAPSED);
  const day = (time: number) => new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return (
    <section id="unlogged" className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight">
            Applied, never logged
            <span className="text-sm font-normal text-muted-foreground tabular-nums">{suggestions.length}</span>
          </h2>
          <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">
            Your email has receipts or rejections for these roles, but they are not in your applications. Logging one adds it with
            its real date, and its rejection when there was one.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={logAll}>
          {busy === "all" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          Log all
        </Button>
      </div>
      <ul className="divide-y rounded-lg border bg-card text-sm">
        {shown.map((suggestion) => (
          <li key={suggestion.id} className="grid gap-2 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{suggestion.employer}</span>
                <span className={suggestion.title ? "truncate" : "text-muted-foreground italic"}>
                  {suggestion.title || "role not stated"}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {suggestion.appliedAt ? `Applied ${day(suggestion.appliedAt)}` : "Application date unknown"}
                {suggestion.rejectedAt ? (
                  <>
                    ; <span className="text-destructive">rejected {day(suggestion.rejectedAt)}</span>
                  </>
                ) : null}
                .{" "}
                {suggestion.posting
                  ? `Saved posting: ${suggestion.posting.title}.`
                  : "Not among saved postings; logging adds a placeholder."}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void act("log", [suggestion.id], suggestion.id)}
              >
                {busy === suggestion.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                Log
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => void act("dismiss", [suggestion.id], suggestion.id)}
              >
                <X className="h-4 w-4" />
                Not mine
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {suggestions.length > COLLAPSED ? (
        <Button variant="ghost" size="sm" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Show fewer" : `Show all ${suggestions.length}`}
        </Button>
      ) : null}
    </section>
  );
}
