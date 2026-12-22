"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ClipboardList, ExternalLink, Eraser, X } from "lucide-react";
import { toast } from "sonner";
import type { ApplicationChannel } from "@/lib/application-channels";
import type { RecommendationSummary } from "@/lib/types";
import { MarkAppliedMenu } from "@/components/MarkAppliedMenu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { LocationArea, LocationAreaCounts } from "@/lib/location-area";
import { ROLE_KINDS, ROLE_KIND_LABELS, type RoleKind, type RoleKindCounts } from "@/lib/role-kind";
import { EMPLOYER_SIZES, EMPLOYER_SIZE_LABELS, type EmployerSize, type EmployerSizeCounts } from "@/lib/employer-size";
import { SegmentedControl } from "@/components/SegmentedControl";
import { DISMISS_REASONS, DISMISS_REASON_LABELS, type DismissReason } from "@/lib/dismiss-reasons";
import { formatPostingDate, MATCH_AGE_OPTIONS } from "@/lib/posting-dates";
import RoleReader, { LocationAreaFilter, OpenedNote, type ReaderRole, type RoleShortcut } from "./RoleReader";
import { useUndoableActions } from "./useUndoableActions";

type Props = {
  recommendations: RecommendationSummary[];
  /** Reloads matches after a change is saved. */
  onChanged: () => Promise<void>;
  area: LocationArea;
  areaCounts: LocationAreaCounts;
  onAreaChange: (area: LocationArea) => void;
  roleKind: RoleKind;
  roleCounts: RoleKindCounts;
  onRoleKindChange: (roleKind: RoleKind) => void;
  employerSize: EmployerSize;
  sizeCounts: EmployerSizeCounts;
  onEmployerSizeChange: (employerSize: EmployerSize) => void;
  /** Oldest posting shown, in days; undefined shows every age. */
  maxAgeDays: number | undefined;
  onMaxAgeChange: (maxAgeDays: number | undefined) => void;
};

type MatchRole = ReaderRole & { recommendation: RecommendationSummary };

/** Postings older than this are offered for clearing in one step. */
const STALE_DAYS = 30;
const REASON_KEYS: Record<DismissReason, string> = { senior: "s", focus: "f", location: "l", company: "c" };

export default function RecommendationsPanel({
  recommendations,
  onChanged,
  area,
  areaCounts,
  onAreaChange,
  roleKind,
  roleCounts,
  onRoleKindChange,
  employerSize,
  sizeCounts,
  onEmployerSizeChange,
  maxAgeDays,
  onMaxAgeChange,
}: Props) {
  const { exitingIds, hiddenIds, run } = useUndoableActions(onChanged);
  // Postings opened this visit: Mark applied becomes the next step for them.
  const [openedIds, setOpenedIds] = useState<ReadonlySet<number>>(new Set());
  const [isClearing, setIsClearing] = useState(false);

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
      rankNotes: recommendation.rankNotes,
      people: recommendation.people,
      openingCount: (recommendation.openings?.length ?? 0) + 1,
      recommendation,
    }));
  // Handled roles still in this data are also in the server's count until the
  // next reload; roles handled under another area are not.
  const handledHere = recommendations.filter(
    (recommendation) => hiddenIds.has(recommendation._id) || exitingIds.has(recommendation._id)
  ).length;
  const total = Math.max(0, areaCounts[area] - handledHere);
  const live = roles.filter((role) => !exitingIds.has(role.id));
  const shown = live.length;
  // A row can stand for several openings; the count beside it is of openings.
  const covered = live.reduce((sum, role) => sum + role.openingCount!, 0);

  const setStatus = (role: MatchRole, status: "applied" | "dismissed", reason?: DismissReason, channel?: ApplicationChannel) =>
    run(role.id, {
      message: status === "applied" ? "Marked applied" : reason ? `Dismissed: ${DISMISS_REASON_LABELS[reason].toLowerCase()}` : "Dismissed",
      description: `${role.title}, ${role.employer}`,
      commit: () => patchStatus(role.recommendation.monitoredJobId, status, reason, channel),
    });

  // The A shortcut opens the selected role's "How did you apply?" menu.
  const [applyMenuOpen, setApplyMenuOpen] = useState(false);

  const markOpened = (role: MatchRole) => setOpenedIds((current) => new Set(current).add(role.id));

  // Bulk clears take effect at once; Undo restores exactly the roles cleared.
  const clear = async (filter: { olderThanDays?: number; employer?: string; monitoredJobIds?: number[] }, what: string) => {
    setIsClearing(true);
    try {
      const { count } = await bulk<{ count: number }>({ action: "preview", ...filter });
      if (count === 0) {
        toast.info(`No matches ${what}`);
        return;
      }
      if (!window.confirm(`Dismiss ${count} ${count === 1 ? "match" : "matches"} ${what}? You can undo this right after.`)) return;
      const { monitoredJobIds } = await bulk<{ monitoredJobIds: number[] }>({ action: "dismiss", ...filter });
      await onChanged();
      toast.success(`Dismissed ${monitoredJobIds.length} ${monitoredJobIds.length === 1 ? "match" : "matches"}`, {
        description: what,
        duration: 15_000,
        action: {
          label: "Undo",
          onClick: () =>
            void bulk({ action: "restore", monitoredJobIds })
              .then(onChanged)
              .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "Undo failed")),
        },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to dismiss");
    } finally {
      setIsClearing(false);
    }
  };

  const shortcutsFor = (role: MatchRole): RoleShortcut[] => [
    {
      key: "o",
      label: "open",
      run: () => {
        window.open(role.recommendation.url, "_blank", "noreferrer");
        markOpened(role);
      },
    },
    { key: "a", label: "applied", run: () => setApplyMenuOpen(true) },
    ...(role.recommendation.canonicalJobId
      ? [{ key: "p", label: "prepare", run: () => window.location.assign(`/prepare/${role.recommendation.canonicalJobId}`) }]
      : []),
    { key: "x", label: "dismiss", run: () => setStatus(role, "dismissed") },
    ...DISMISS_REASONS.map((reason) => ({
      key: REASON_KEYS[reason],
      label: DISMISS_REASON_LABELS[reason].toLowerCase(),
      run: () => setStatus(role, "dismissed", reason),
    })),
  ];

  return (
    <section>
      <div className="mb-4">
        <h2 className="text-lg font-semibold tracking-tight">Matches</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Roles that passed the relevance gate, in the order worth reading: fit, how recent the posting is, who you
          know there, and what you have dismissed before.
        </p>
        {/* A grid, not flex-wrap: the layout must not depend on how long the count is. */}
        <div className="mt-3 grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center lg:grid-cols-[auto_auto_auto_auto_minmax(0,1fr)]">
          <LocationAreaFilter value={area} counts={areaCounts} onChange={onAreaChange} />
          <SegmentedControl
            label="Role type"
            value={roleKind}
            segments={ROLE_KINDS.map((kind) => ({ value: kind, label: ROLE_KIND_LABELS[kind], count: roleCounts[kind] }))}
            onChange={onRoleKindChange}
          />
          <SegmentedControl
            label="Company size"
            value={employerSize}
            segments={EMPLOYER_SIZES.map((size) => ({
              value: size,
              label: EMPLOYER_SIZE_LABELS[size],
              count: sizeCounts[size],
            }))}
            onChange={onEmployerSizeChange}
          />
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            Posted
            <select
              value={maxAgeDays ?? "any"}
              onChange={(event) => onMaxAgeChange(event.target.value === "any" ? undefined : Number(event.target.value))}
              className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground"
            >
              {MATCH_AGE_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  Last {days} days
                </option>
              ))}
              <option value="any">Any time</option>
            </select>
          </label>
          <div className="flex min-w-0 items-center gap-3 sm:justify-end">
            <p className="truncate text-sm tabular-nums text-muted-foreground">
              {covered < total ? `Showing the top ${covered} of ${total}` : `${covered} ${covered === 1 ? "role" : "roles"}`}
              {covered > shown ? ` in ${shown} rows` : ""}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={isClearing}
              onClick={() => void clear({ olderThanDays: STALE_DAYS }, `posted more than ${STALE_DAYS} days ago`)}
            >
              <Eraser className="h-4 w-4" />
              Clear old postings
            </Button>
          </div>
        </div>
      </div>

      {roles.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h3 className="text-base font-semibold">{area === "all" ? "No matches yet" : "No matches in this area"}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {maxAgeDays !== undefined
              ? "Nothing posted this recently. Choose Any time to include older postings."
              : area === "all"
                ? "Run a board sync to score roles from monitored companies."
                : "Choose Everywhere to see the rest of your matches."}
          </p>
        </div>
      ) : (
        <RoleReader
          roles={roles}
          exitingIds={exitingIds}
          listLabel="Matching roles"
          shortcuts={shortcutsFor}
          renderAside={(role) => (
            <div className="space-y-3">
              {openedIds.has(role.id) ? <OpenedNote /> : null}
              {role.recommendation.appliedInMail ? (
                <AppliedInMail application={role.recommendation.appliedInMail} onLogged={onChanged} />
              ) : role.recommendation.canonicalJobId ? (
                <p className="rounded-md border px-3 py-2 text-sm">
                  {role.people?.length
                    ? `You know ${role.people.slice(0, 2).join(" and ")} at ${role.employer}.`
                    : `Nobody saved at ${role.employer} yet. A referral is worth asking for before you apply.`}{" "}
                  <a
                    className="font-medium underline underline-offset-2"
                    href={`/prepare/${role.recommendation.canonicalJobId}#referral`}
                  >
                    {role.people?.length ? "Ask for a referral" : "Find someone to ask"}
                  </a>
                </p>
              ) : null}
              {role.recommendation.openings ? (
                <Openings
                  role={role.recommendation}
                  busy={isClearing}
                  onDismissAll={(monitoredJobIds) => void clear({ monitoredJobIds }, `"${role.title}" at ${role.employer}`)}
                />
              ) : null}
            </div>
          )}
          renderActions={(role) => {
            const opened = openedIds.has(role.id);
            const markApplied = (
              <MarkAppliedMenu
                key="apply"
                variant={opened ? "default" : "outline"}
                disabled={role.recommendation.status === "applied"}
                icon={<CheckCircle2 className="h-4 w-4" />}
                open={applyMenuOpen}
                onOpenChange={setApplyMenuOpen}
                onApply={(channel) => setStatus(role, "applied", undefined, channel)}
              />
            );
            const openPosting = (
              <Button key="open" asChild size="sm" variant={opened ? "outline" : "default"}>
                <a href={role.recommendation.url} target="_blank" rel="noreferrer" onClick={() => markOpened(role)}>
                  <ExternalLink className="h-4 w-4" />
                  {opened ? "Open again" : "Open posting"}
                </a>
              </Button>
            );
            return (
              <>
                {opened ? [markApplied, openPosting] : [openPosting, markApplied]}
                {role.recommendation.canonicalJobId ? (
                  <Button size="sm" variant="outline" asChild>
                    <a href={`/prepare/${role.recommendation.canonicalJobId}`}>
                      <ClipboardList className="h-4 w-4" />
                      Prepare
                    </a>
                  </Button>
                ) : null}
                {/* Dismiss is one click; saying why is optional and teaches the ranking. */}
                <div className="inline-flex">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="rounded-r-none"
                    disabled={role.recommendation.status === "dismissed"}
                    onClick={() => setStatus(role, "dismissed")}
                  >
                    <X className="h-4 w-4" />
                    Dismiss
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" className="rounded-l-none px-1.5" aria-label="Dismiss with a reason">
                        <ChevronDown className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64">
                      <DropdownMenuLabel>Dismiss because</DropdownMenuLabel>
                      {DISMISS_REASONS.map((reason) => (
                        <DropdownMenuItem key={reason} onSelect={() => setStatus(role, "dismissed", reason)}>
                          {DISMISS_REASON_LABELS[reason]}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={isClearing}
                        onSelect={() => void clear({ employer: role.employer }, `at ${role.employer}`)}
                      >
                        Dismiss every match at {role.employer}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </>
            );
          }}
        />
      )}
    </section>
  );
}

/** The employer's other openings with this title, folded into one row. */
function Openings({
  role,
  busy,
  onDismissAll,
}: {
  role: RecommendationSummary;
  busy: boolean;
  onDismissAll: (monitoredJobIds: number[]) => void;
}) {
  const openings = role.openings ?? [];
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {role.employer ?? role.company} lists {openings.length} more{" "}
        {openings.length === 1 ? "opening" : "openings"} with this title
      </summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {openings.map((opening) => (
          <li key={opening.monitoredJobId} className="flex flex-wrap items-baseline gap-x-3">
            <a href={opening.url} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
              {opening.location}
            </a>
            {opening.postedAt ? (
              <span className="text-xs text-muted-foreground">posted {formatPostingDate(opening.postedAt)}</span>
            ) : null}
            <a href={`/prepare/${opening.canonicalJobId}`} className="text-xs text-muted-foreground hover:text-foreground">
              Prepare
            </a>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="outline"
        className="mt-2"
        disabled={busy}
        onClick={() => onDismissAll([role.monitoredJobId, ...openings.map((opening) => opening.monitoredJobId)])}
      >
        <X className="h-4 w-4" /> Dismiss all {openings.length + 1}
      </Button>
    </details>
  );
}

/** A receipt in the mailbox says this role was already applied to. */
function AppliedInMail({
  application,
  onLogged,
}: {
  application: NonNullable<RecommendationSummary["appliedInMail"]>;
  onLogged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const day = (time: number) => new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const log = async (applicationChannel?: ApplicationChannel) => {
    setBusy(true);
    try {
      const response = await fetch("/api/mail-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "log", ids: [application.suggestionId], applicationChannel }),
      });
      const data = (await response.json().catch(() => ({}))) as { failed?: Array<{ error: string }>; error?: string };
      if (!response.ok || data.failed?.length) throw new Error(data.error ?? data.failed?.[0].error ?? "Could not log it");
      toast.success("Application logged");
      await onLogged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not log it");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-pending/40 px-3 py-2 text-sm">
      <span>
        Your email shows you applied to this role
        {application.appliedAt ? ` on ${day(application.appliedAt)}` : ""}
        {application.rejectedAt ? ` and were rejected on ${day(application.rejectedAt)}` : ""}. It was never logged.
      </span>
      <MarkAppliedMenu label="Log it" disabled={busy} onApply={(channel) => void log(channel)} onUnsure={() => void log()} />
      <a href="/applications#unlogged" className="font-medium underline underline-offset-2">
        Review it
      </a>
    </div>
  );
}

async function patchStatus(
  monitoredJobId: number,
  status: "applied" | "dismissed",
  reason?: DismissReason,
  applicationChannel?: ApplicationChannel
) {
  const response = await fetch(`/api/jobs/${monitoredJobId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, reason, applicationChannel }),
    // Lets the request finish if the page closes during the undo window.
    keepalive: true,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  }
}

async function bulk<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/recommendations/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
