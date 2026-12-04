"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Mail, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { OutcomeEventType } from "@/lib/applications";
import type { MailAlert } from "@/lib/mail-alerts";
import type { MailSuggestion } from "@/lib/mail-outcomes";
import type { UnloggedApplication } from "@/lib/mail-unlogged";
import MailAlerts from "./MailAlerts";
import UnloggedApplications from "./UnloggedApplications";

type Response = {
  configured: boolean;
  suggestions: MailSuggestion[];
  alerts: MailAlert[];
  unlogged: UnloggedApplication[];
};

const OUTCOME_LABELS: Record<OutcomeEventType, string> = {
  screening: "Screen",
  interview: "Interview",
  offer: "Offer",
  rejection: "Rejected",
  withdrawal: "Withdrew",
};
/** What a reply can turn out to be when the guess is wrong. */
const CHOICES: OutcomeEventType[] = ["screening", "interview", "rejection", "offer"];

/**
 * Replies found in the mailbox that were not clear enough to record on their
 * own. Clear rejections are recorded without asking and never appear here.
 */
export default function MailSuggestions({ onChanged }: { onChanged: () => Promise<void> }) {
  const [data, setData] = useState<Response | null>(null);
  const [busy, setBusy] = useState<number | "check" | null>(null);
  // The role chosen for a suggestion when the guessed one is wrong.
  const [chosen, setChosen] = useState<Record<number, number>>({});

  const load = useCallback(async () => {
    try {
      setData(await request<Response>("/api/mail-outcomes"));
    } catch {
      // The rest of the page works without this section.
      setData(null);
    }
  }, []);

  useEffect(() => {
    // Initial fetch; the section owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (!data) return null;

  // Logging an application changes both this section and the list below it.
  const refreshAll = async () => {
    await Promise.all([load(), onChanged()]);
  };

  const check = async () => {
    setBusy("check");
    try {
      const result = await request<{
        recorded: number;
        suggested: number;
        scanned: number;
        alerts: number;
        unlogged: number;
      }>("/api/mail-outcomes", {
        method: "POST",
      });
      toast.success(`Read ${result.scanned} messages`, {
        description:
          `Recorded ${result.recorded} outcome${result.recorded === 1 ? "" : "s"}; ${result.suggested} to confirm.` +
          (result.alerts ? ` ${result.alerts} new assessment or interview request${result.alerts === 1 ? "" : "s"}.` : "") +
          (result.unlogged ? ` ${result.unlogged} application${result.unlogged === 1 ? "" : "s"} you never logged.` : ""),
      });
      await Promise.all([load(), onChanged()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read the mailbox");
    } finally {
      setBusy(null);
    }
  };

  const resolve = async (
    suggestion: MailSuggestion,
    body: { action: "accept"; type: OutcomeEventType } | { action: "dismiss" }
  ) => {
    setBusy(suggestion.id);
    try {
      await request(`/api/mail-outcomes/${suggestion.id}`, {
        method: "POST",
        body: JSON.stringify(body.action === "accept" ? { ...body, applicationId: chosen[suggestion.id] } : body),
      });
      if (body.action === "accept")
        toast.success(`Recorded: ${OUTCOME_LABELS[body.type].toLowerCase()}`, {
          description: suggestion.employer,
        });
      await Promise.all([load(), body.action === "accept" ? onChanged() : Promise.resolve()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  if (!data.configured && data.suggestions.length === 0) {
    return (
      <p className="rounded-md border px-4 py-2.5 text-sm text-muted-foreground">
        Replies can be read from your mailbox and recorded for you. Add <code>GMAIL_USER</code> and{" "}
        <code>GMAIL_APP_PASSWORD</code> to <code>.env.local</code>; the README explains how.
      </p>
    );
  }

  return (
    <>
      <MailAlerts alerts={data.alerts} onChanged={load} />
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight">
            From your inbox
            <span className="text-sm font-normal text-muted-foreground tabular-nums">{data.suggestions.length}</span>
          </h2>
          {data.configured ? (
            <Button variant="outline" size="sm" disabled={busy === "check"} onClick={() => void check()}>
              {busy === "check" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              Check mail
            </Button>
          ) : null}
        </div>
        {data.suggestions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing to confirm. Clear rejections are recorded on their own; replies that could be an interview or an offer wait
            here for you.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card text-sm">
            {data.suggestions.map((suggestion) => (
              <li key={suggestion.id} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                    {suggestion.employer}
                    {suggestion.alternatives.length === 0 ? (
                      <span className="font-normal text-muted-foreground">{suggestion.title}</span>
                    ) : (
                      <select
                        aria-label={`Which ${suggestion.employer} application this is about`}
                        value={chosen[suggestion.id] ?? suggestion.applicationId}
                        onChange={(event) =>
                          setChosen((current) => ({
                            ...current,
                            [suggestion.id]: Number(event.target.value),
                          }))
                        }
                        className="h-8 max-w-full rounded-md border bg-transparent px-2 text-sm font-normal"
                      >
                        <option value={suggestion.applicationId}>{suggestion.title}</option>
                        {suggestion.alternatives.map((alternative) => (
                          <option key={alternative.applicationId} value={alternative.applicationId}>
                            {alternative.title}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="document-text mt-0.5 truncate">
                    {suggestion.sender}: {suggestion.subject}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {new Date(suggestion.occurredAt).toLocaleDateString()}. {suggestion.reason}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* The guess first, then the other things the reply could be. */}
                  {[suggestion.type, ...CHOICES.filter((type) => type !== suggestion.type)].map((type, index) => (
                    <Button
                      key={type}
                      size="sm"
                      variant={index === 0 ? "default" : "outline"}
                      disabled={busy === suggestion.id}
                      onClick={() => void resolve(suggestion, { action: "accept", type })}
                    >
                      {index === 0 ? <Check className="h-4 w-4" /> : null}
                      {OUTCOME_LABELS[type]}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy === suggestion.id}
                    onClick={() => void resolve(suggestion, { action: "dismiss" })}
                  >
                    <X className="h-4 w-4" />
                    Not about this
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <UnloggedApplications suggestions={data.unlogged} onChanged={refreshAll} />
    </>
  );
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
