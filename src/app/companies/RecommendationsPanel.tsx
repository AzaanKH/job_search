"use client";

import { useState } from "react";
import { CheckCircle2, ExternalLink, X } from "lucide-react";
import type { RecommendationSummary } from "@/lib/types";
import { Button } from "@/components/ui/button";
import type { LocationArea, LocationAreaCounts } from "@/lib/location-area";
import RoleReader, { LocationAreaFilter, OpenedNote, type ReaderRole } from "./RoleReader";
import { useUndoableActions } from "./useUndoableActions";

type Props = {
  recommendations: RecommendationSummary[];
  /** Reloads matches after a change is saved. */
  onChanged: () => Promise<void>;
  area: LocationArea;
  areaCounts: LocationAreaCounts;
  onAreaChange: (area: LocationArea) => void;
};

type MatchRole = ReaderRole & { recommendation: RecommendationSummary };

export default function RecommendationsPanel({ recommendations, onChanged, area, areaCounts, onAreaChange }: Props) {
  const { exitingIds, hiddenIds, run } = useUndoableActions(onChanged);
  // Postings opened this visit: Mark applied becomes the next step for them.
  const [openedIds, setOpenedIds] = useState<ReadonlySet<number>>(new Set());

  const roles: MatchRole[] = recommendations
    .filter((recommendation) => !hiddenIds.has(recommendation._id))
    .map((recommendation) => ({
      id: recommendation._id,
      title: recommendation.title,
      employer: recommendation.employer ?? recommendation.company,
      location: recommendation.location,
      description: recommendation.description,
      department: recommendation.department,
      score: recommendation.score,
      scoreReasons: recommendation.scoreReasons,
      eligibilityStatus: recommendation.eligibilityStatus,
      eligibilityFindings: recommendation.eligibilityFindings,
      postedAt: recommendation.postedAt,
      updatedAt: recommendation.updatedAt,
      firstSeenAt: recommendation.firstSeenAt ?? recommendation.firstRecommendedAt,
      sourceCount: recommendation.sourceCount,
      recommendation,
    }));
  // Handled roles still in this data are also in the server's count until the
  // next reload; roles handled under another area are not.
  const handledHere = recommendations.filter(
    (recommendation) => hiddenIds.has(recommendation._id) || exitingIds.has(recommendation._id)
  ).length;
  const total = Math.max(0, areaCounts[area] - handledHere);
  const shown = roles.filter((role) => !exitingIds.has(role.id)).length;

  const setStatus = (role: MatchRole, status: "applied" | "dismissed") =>
    run(role.id, {
      message: status === "applied" ? "Marked applied" : "Dismissed",
      description: `${role.title}, ${role.employer}`,
      commit: () => patchStatus(role.recommendation.monitoredJobId, status),
    });

  return (
    <section>
      <div className="mb-4">
        <h2 className="text-lg font-semibold tracking-tight">Matches</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Roles that passed the relevance gate, best fit first, including ones whose eligibility is unconfirmed.
        </p>
        {/* A grid, not flex-wrap: the layout must not depend on how long the count is. */}
        <div className="mt-3 grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
          <LocationAreaFilter value={area} counts={areaCounts} onChange={onAreaChange} />
          <p className="truncate text-sm tabular-nums text-muted-foreground sm:text-right">
            {shown < total ? `Showing the top ${shown} of ${total}` : `${shown} ${shown === 1 ? "role" : "roles"}`}
          </p>
        </div>
      </div>

      {roles.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h3 className="text-base font-semibold">{area === "all" ? "No matches yet" : "No matches in this area"}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {area === "all"
              ? "Run a board sync to score roles from monitored companies."
              : "Choose Everywhere to see the rest of your matches."}
          </p>
        </div>
      ) : (
        <RoleReader
          roles={roles}
          exitingIds={exitingIds}
          listLabel="Matching roles"
          renderAside={(role) => (openedIds.has(role.id) ? <OpenedNote /> : null)}
          renderActions={(role) => {
            const opened = openedIds.has(role.id);
            const markApplied = (
              <Button
                key="apply"
                size="sm"
                variant={opened ? "default" : "outline"}
                disabled={role.recommendation.status === "applied"}
                onClick={() => setStatus(role, "applied")}
              >
                <CheckCircle2 className="h-4 w-4" />
                Mark applied
              </Button>
            );
            const openPosting = (
              <Button key="open" asChild size="sm" variant={opened ? "outline" : "default"}>
                <a
                  href={role.recommendation.url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setOpenedIds((current) => new Set(current).add(role.id))}
                >
                  <ExternalLink className="h-4 w-4" />
                  {opened ? "Open again" : "Open posting"}
                </a>
              </Button>
            );
            return (
              <>
                {opened ? [markApplied, openPosting] : [openPosting, markApplied]}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={role.recommendation.status === "dismissed"}
                  onClick={() => setStatus(role, "dismissed")}
                >
                  <X className="h-4 w-4" />
                  Dismiss
                </Button>
              </>
            );
          }}
        />
      )}
    </section>
  );
}

async function patchStatus(monitoredJobId: number, status: "applied" | "dismissed") {
  const response = await fetch(`/api/jobs/${monitoredJobId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
    // Lets the request finish if the page closes during the undo window.
    keepalive: true,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  }
}
