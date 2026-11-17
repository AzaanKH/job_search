"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DuplicateCandidateSummary } from "@/lib/job-store";

/**
 * Pairs that look alike but share no posting id, requisition, or apply URL.
 * They are never merged automatically; this is where the decision is made.
 */
export function DuplicateReview({ initial }: { initial: DuplicateCandidateSummary[] }) {
  const [candidates, setCandidates] = useState(initial);
  const [busyId, setBusyId] = useState<number | null>(null);

  const decide = async (candidate: DuplicateCandidateSummary, decision: "merged" | "distinct") => {
    setBusyId(candidate.id);
    try {
      const response = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: candidate.id, decision }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
      setCandidates((current) => current.filter((entry) => entry.id !== candidate.id));
      toast.success(decision === "merged" ? "Merged into one role" : "Kept as separate roles");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save the decision");
    } finally {
      setBusyId(null);
    }
  };

  if (candidates.length === 0) {
    return <p className="text-sm text-muted-foreground">No pairs are waiting for review.</p>;
  }

  return (
    <ul className="divide-y">
      {candidates.map((candidate) => (
        <li key={candidate.id} className="grid gap-3 py-4 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 space-y-2">
            <div className="grid gap-3 sm:grid-cols-2">
              {candidate.jobs.map((job) => (
                <div key={job.canonicalJobId} className="min-w-0">
                  <div className="document-text font-medium leading-snug">{job.title}</div>
                  <div className="mt-0.5 text-sm text-muted-foreground">
                    {job.employer}, {job.location}
                  </div>
                  {job.url ? (
                    <a
                      href={job.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" /> Open posting
                    </a>
                  ) : null}
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{candidate.reasons.join(". ")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {busyId === candidate.id ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
            <Button size="sm" variant="outline" disabled={busyId !== null} onClick={() => void decide(candidate, "distinct")}>
              Different roles
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busyId !== null}
              title="Combines both into one role. Applied and dismissed state is kept. This cannot be undone."
              onClick={() => void decide(candidate, "merged")}
            >
              Same role, merge
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
