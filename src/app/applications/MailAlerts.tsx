"use client";

import { useState } from "react";
import { Check, ExternalLink, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { AlertStatus, MailAlert } from "@/lib/mail-alerts";

const DAY_MS = 86_400_000;

/**
 * Assessments to take and interviews to schedule, read from the mailbox.
 * Each stays here until you mark it done or dismiss it; a "thanks for
 * completing" email closes an assessment on its own.
 */
export default function MailAlerts({ alerts, onChanged }: { alerts: MailAlert[]; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<number | null>(null);
  // Days left are counted from when the page opened.
  const [now] = useState(() => Date.now());

  const resolve = async (alert: MailAlert, status: AlertStatus) => {
    setBusy(alert.id);
    try {
      const response = await fetch(`/api/mail-alerts/${alert.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "Could not save");
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  if (alerts.length === 0) return null;

  return (
    <section id="action-needed" className="scroll-mt-20 space-y-3">
      <h2 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight">
        Action needed
        <span className="text-sm font-normal text-muted-foreground tabular-nums">{alerts.length}</span>
      </h2>
      <ul className="divide-y rounded-lg border bg-card text-sm">
        {alerts.map((alert) => {
          const daysLeft = alert.deadlineAt === null ? null : Math.ceil((alert.deadlineAt - now) / DAY_MS);
          return (
            <li key={alert.id} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-medium">{alert.employer}</span>
                  <span className="text-muted-foreground">
                    {alert.kind === "assessment" ? "Online assessment to take" : "Interview to schedule"}
                  </span>
                  {daysLeft !== null ? (
                    <span className={daysLeft <= 2 ? "font-medium text-destructive" : "text-muted-foreground"}>
                      {daysLeft < 0
                        ? "past due"
                        : `due ${new Date(alert.deadlineAt!).toLocaleDateString(undefined, { month: "short", day: "numeric" })}${
                            daysLeft <= 2 ? (daysLeft <= 0 ? ", today" : daysLeft === 1 ? ", tomorrow" : ", in 2 days") : ""
                          }`}
                    </span>
                  ) : null}
                </div>
                <div className="document-text mt-0.5 truncate">
                  {alert.sender}: {alert.subject}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Received {new Date(alert.receivedAt).toLocaleDateString()}. It asked you to &ldquo;{alert.phrase}&rdquo;.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {alert.link ? (
                  <Button size="sm" variant="outline" asChild>
                    <a href={alert.link} target="_blank" rel="noreferrer">
                      <ExternalLink className="h-4 w-4" />
                      Open email
                    </a>
                  </Button>
                ) : null}
                <Button size="sm" disabled={busy === alert.id} onClick={() => void resolve(alert, "done")}>
                  <Check className="h-4 w-4" />
                  Done
                </Button>
                <Button size="sm" variant="ghost" disabled={busy === alert.id} onClick={() => void resolve(alert, "dismissed")}>
                  <X className="h-4 w-4" />
                  Not a request
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
