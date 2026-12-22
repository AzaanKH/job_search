"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { ProofMark, type ProofMarkStatus } from "@/components/ProofMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { postingDateLabels } from "@/lib/posting-dates";
import { LOCATION_AREAS, type LocationArea, type LocationAreaCounts } from "@/lib/location-area";
import { decodeEntities, summarizePosting, type PostingSectionKind } from "@/lib/posting-summary";
import { cn } from "@/lib/utils";

// List + reader layout shared by Today and All matches: a scannable list of
// roles on the left, one role's posting, fit, and eligibility on the right.
// Each view supplies its own actions.

export type ReaderRole = {
  id: number;
  title: string;
  employer: string;
  location: string;
  description: string;
  department?: string;
  score: number;
  scoreReasons: string[];
  eligibilityStatus?: string;
  eligibilityFindings?: Array<{ rule: string; status: string; reason: string; evidence?: string }>;
  postedAt?: string;
  updatedAt?: string;
  firstSeenAt?: number;
  sourceCount?: number;
  /** Why the role sits where it does in the list, beyond its fit score. */
  rankNotes?: string[];
  /** Names of people saved at this employer. */
  people?: string[];
  /** Openings this row stands for, when the employer lists the role more than once. */
  openingCount?: number;
};

/** A single-key action on the selected role, e.g. `a` to mark applied. */
export type RoleShortcut = { key: string; label: string; run: () => void };

type Direction = "next" | "previous" | "none";

type Props<T extends ReaderRole> = {
  roles: T[];
  /** Handled roles still animating out of the list. */
  exitingIds?: ReadonlySet<number>;
  listLabel: string;
  renderActions: (role: T) => ReactNode;
  /** Extra entries for the facts grid, rendered with <Fact>. */
  renderFacts?: (role: T) => ReactNode;
  /** Content under the actions: notes, the outreach panel. */
  renderAside?: (role: T) => ReactNode;
  /** Keys that act on the selected role; J and K always move between roles. */
  shortcuts?: (role: T) => RoleShortcut[];
};

// Reasons the scorer adds when something counts against a role.
const CONCERN_REASONS = new Set([
  "PhD signal",
  "Less relevant role focus",
  "Location outside target area",
  "Below recommendation threshold",
  "No strong match keywords found",
]);

const SECTION_TITLES: Record<PostingSectionKind, string> = {
  responsibilities: "What you'd do",
  requirements: "What they ask for",
  preferred: "Nice to have",
};

const FINDING_MARKS: Record<string, { status: ProofMarkStatus; label: string }> = {
  eligible: { status: "pass", label: "Meets requirement" },
  unknown: { status: "query", label: "Unconfirmed" },
  ineligible: { status: "fail", label: "Not eligible" },
};

const DAY = 24 * 60 * 60 * 1000;

export function getRecommendationScoreLabel(score: number) {
  if (score >= 20) return "Highest fit";
  if (score >= 15) return "Strong fit";
  if (score >= 10) return "Good fit";
  return "Qualified";
}

export default function RoleReader<T extends ReaderRole>({
  roles,
  exitingIds,
  listLabel,
  renderActions,
  renderFacts,
  renderAside,
  shortcuts,
}: Props<T>) {
  // Remember the position too: handling a role removes it from the list, and
  // the reader should move on to whatever takes its place. The direction
  // decides which side the next role slides in from.
  const [selection, setSelection] = useState<{ id: number; index: number; direction: Direction } | null>(null);
  const [showReaderOnMobile, setShowReaderOnMobile] = useState(false);
  const optionRefs = useRef(new Map<number, HTMLButtonElement>());
  const readerRef = useRef<HTMLElement>(null);

  // Rows animating out stay listed but can no longer be selected.
  const live = exitingIds?.size ? roles.filter((role) => !exitingIds.has(role.id)) : roles;
  const foundIndex = selection ? live.findIndex((role) => role.id === selection.id) : -1;
  const index =
    live.length === 0 ? -1 : foundIndex >= 0 ? foundIndex : Math.min(selection?.index ?? 0, live.length - 1);
  const selected = index >= 0 ? live[index] : undefined;
  // A role that replaced a handled one counts as moving forward.
  const direction: Direction = foundIndex >= 0 ? (selection?.direction ?? "none") : selection ? "next" : "none";

  // Keep the selected row visible when Next, Previous, or an action moves on.
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId === undefined) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    optionRefs.current.get(selectedId)?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [selectedId]);

  // Single keys act on the selected role from anywhere on the page, so a
  // list can be cleared without reaching for the mouse. The ref holds this
  // render's handlers; the listener itself is attached once.
  const keyHandlers = useRef<(key: string) => boolean>(() => false);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu']")) return;
      if (keyHandlers.current(event.key.toLowerCase())) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const select = (nextIndex: number, focus = false) => {
    const next = live[nextIndex];
    if (!next) return;
    setSelection({ id: next.id, index: nextIndex, direction: nextIndex < index ? "previous" : nextIndex > index ? "next" : "none" });
    readerRef.current?.scrollTo({ top: 0 });
    if (focus) optionRefs.current.get(next.id)?.focus();
  };

  const roleShortcuts = selected ? (shortcuts?.(selected) ?? []) : [];
  // No dependency list: the handlers close over this render's selection.
  useEffect(() => {
    keyHandlers.current = (key) => {
      if (key === "j" || key === "k") {
        select(Math.max(0, Math.min(live.length - 1, index + (key === "j" ? 1 : -1))));
        return true;
      }
      const shortcut = roleShortcuts.find((entry) => entry.key === key);
      if (!shortcut) return false;
      shortcut.run();
      return true;
    };
  });

  if (!selected) return null;

  const handleListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: live.length - 1,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    select(Math.max(0, Math.min(live.length - 1, moves[event.key])), true);
  };

  return (
    <div className="grid overflow-hidden rounded-lg border bg-card lg:h-[calc(100vh-11rem)] lg:min-h-[32rem] lg:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)] 2xl:grid-cols-[26rem_minmax(0,1fr)]">
      <div
        role="listbox"
        aria-label={listLabel}
        onKeyDown={handleListKey}
        className={cn("overflow-y-auto border-b lg:border-r lg:border-b-0", showReaderOnMobile && "hidden lg:block")}
      >
        {roles.map((role) => {
          const exiting = exitingIds?.has(role.id) ?? false;
          return (
            <ListRow
              key={role.id}
              role={role}
              selected={role.id === selected.id}
              exiting={exiting}
              buttonRef={(node) => {
                if (node) optionRefs.current.set(role.id, node);
                else optionRefs.current.delete(role.id);
              }}
              onSelect={() => {
                if (exiting) return;
                select(live.indexOf(role));
                setShowReaderOnMobile(true);
              }}
            />
          );
        })}
      </div>

      <article
        ref={readerRef}
        aria-label={`${selected.title} at ${selected.employer}`}
        className={cn("min-w-0 overflow-y-auto", !showReaderOnMobile && "hidden lg:block")}
      >
        <div
          key={selected.id}
          className={cn(
            "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200 motion-safe:ease-out",
            direction === "next" && "motion-safe:slide-in-from-right-3",
            direction === "previous" && "motion-safe:slide-in-from-left-3"
          )}
        >
          <Reader
            role={selected}
            position={index + 1}
            total={live.length}
            actions={renderActions(selected)}
            facts={renderFacts?.(selected)}
            aside={renderAside?.(selected)}
            onPrevious={index > 0 ? () => select(index - 1) : undefined}
            onNext={index < live.length - 1 ? () => select(index + 1) : undefined}
            onBack={() => setShowReaderOnMobile(false)}
            shortcuts={roleShortcuts}
          />
        </div>
      </article>
    </div>
  );
}

function ListRow({
  role,
  selected,
  exiting,
  buttonRef,
  onSelect,
}: {
  role: ReaderRole;
  selected: boolean;
  exiting: boolean;
  buttonRef: (node: HTMLButtonElement | null) => void;
  onSelect: () => void;
}) {
  const age = postingAge(role);
  return (
    <button
      ref={buttonRef}
      type="button"
      role="option"
      aria-selected={selected}
      aria-hidden={exiting || undefined}
      tabIndex={selected && !exiting ? 0 : -1}
      onClick={onSelect}
      className={cn(
        "flex w-full gap-2 border-b border-l-2 border-l-transparent px-3 py-3 text-left transition-colors last:border-b-0 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
        selected && "border-l-primary bg-accent",
        // Handled: slide out toward the right, faster than things enter.
        exiting &&
          "pointer-events-none motion-safe:animate-out motion-safe:fade-out-0 motion-safe:slide-out-to-right-6 motion-safe:duration-150 motion-safe:ease-in motion-safe:fill-mode-forwards"
      )}
    >
      <EligibilityMark status={role.eligibilityStatus} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium leading-snug">{role.title}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {role.employer}, {role.location}
        </span>
        <span className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {getRecommendationScoreLabel(role.score)}
            {role.openingCount && role.openingCount > 1 ? `, ${role.openingCount} openings` : ""}
            {role.people?.length ? `, know ${role.people[0]}` : ""}
          </span>
          {age ? <span className="shrink-0 tabular-nums">{age}</span> : null}
        </span>
      </span>
    </button>
  );
}

function Reader({
  role,
  position,
  total,
  actions,
  facts,
  aside,
  onPrevious,
  onNext,
  onBack,
  shortcuts,
}: {
  role: ReaderRole;
  position: number;
  total: number;
  actions: ReactNode;
  facts?: ReactNode;
  aside?: ReactNode;
  onPrevious?: () => void;
  onNext?: () => void;
  onBack: () => void;
  shortcuts: RoleShortcut[];
}) {
  const [view, setView] = useState<"summary" | "full">("summary");
  const summary = useMemo(() => summarizePosting(role.description, role.location), [role.description, role.location]);
  const showFull = view === "full" || summary.sections.length === 0;
  const dates = postingDateLabels({
    postedAt: role.postedAt,
    updatedAt: role.updatedAt,
    firstSeenAt: role.firstSeenAt ?? Number.NaN,
  });
  const findings = role.eligibilityFindings ?? [];

  return (
    <div className="px-5 py-5 sm:px-8 sm:py-6">
      <div className="mb-5 flex items-center justify-between gap-3 text-sm">
        <Button variant="ghost" size="sm" className="-ml-2 lg:hidden" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          All roles
        </Button>
        <span className="hidden text-muted-foreground tabular-nums lg:inline">
          {position} of {total}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={!onPrevious} onClick={onPrevious}>
            <ChevronLeft className="h-4 w-4" />
            Previous
          </Button>
          <Button variant="ghost" size="sm" disabled={!onNext} onClick={onNext}>
            Next
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <header>
        <p className="text-sm font-medium text-muted-foreground">{role.employer}</p>
        <h3 className="document-text mt-1 text-2xl font-semibold leading-tight tracking-tight sm:text-[1.75rem]">
          {role.title}
        </h3>
        <div className="mt-4 flex flex-wrap gap-2">{actions}</div>
        {/* Keyboard hints are no use on a touch screen. */}
        <p className="mt-3 hidden flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground lg:flex">
          {[{ key: "j", label: "next" }, { key: "k", label: "previous" }, ...shortcuts].map((shortcut) => (
            <span key={shortcut.key}>
              <kbd className="rounded border bg-muted px-1 font-mono text-[0.7rem] uppercase">{shortcut.key}</kbd>{" "}
              {shortcut.label}
            </span>
          ))}
        </p>
        {aside ? <div className="mt-4">{aside}</div> : null}
      </header>

      {/* Wide screens: fit and eligibility move into a right column so the
          posting keeps a readable line length beside them. */}
      <div className="mt-6 grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y py-4 text-sm sm:grid-cols-3 xl:col-start-1">
          <Fact label="Location">{role.location}</Fact>
          {summary.workplace ? <Fact label="Workplace">{summary.workplace}</Fact> : null}
          {summary.compensation ? <Fact label="Pay">{summary.compensation}</Fact> : null}
          {dates[0] ? <Fact label="Dates">{dates.join(", ")}</Fact> : null}
          {role.department ? <Fact label="Team">{role.department}</Fact> : null}
          <Fact label="Fit">
            {getRecommendationScoreLabel(role.score)}
            <span className="text-muted-foreground">, score {role.score}</span>
          </Fact>
          {role.sourceCount && role.sourceCount > 1 ? <Fact label="Listed on">{role.sourceCount} boards</Fact> : null}
          {facts}
        </dl>

        <aside className="grid content-start gap-6 sm:grid-cols-2 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:grid-cols-1 xl:border-l xl:pl-8">
          <div>
            <h4 className="text-sm font-semibold">Why it was recommended</h4>
            <ul className="mt-2 space-y-1.5 text-sm">
              {role.scoreReasons.map((reason) => (
                <li key={reason} className="flex items-start gap-2">
                  {CONCERN_REASONS.has(reason) ? (
                    <ProofMark status="query" label="Counts against" />
                  ) : (
                    <ProofMark status="pass" label="Counts for" />
                  )}
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
            {role.rankNotes?.length ? (
              <ul className="mt-3 space-y-1.5 border-t pt-3 text-sm text-muted-foreground">
                {role.rankNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            ) : null}
          </div>
          <div>
            <h4 className="text-sm font-semibold">Eligibility</h4>
            {findings.length === 0 ? (
              <p className="mt-2 flex items-start gap-2 text-sm">
                <EligibilityMark status={role.eligibilityStatus} />
                <span>
                  {role.eligibilityStatus === "eligible" ? "Meets the requirements we could check" : "Not checked yet"}
                </span>
              </p>
            ) : (
              <ul className="mt-2 space-y-2.5 text-sm">
                {findings.map((finding, findingIndex) => {
                  const mark = FINDING_MARKS[finding.status] ?? FINDING_MARKS.unknown;
                  return (
                    <li key={`${finding.rule}-${findingIndex}`} className="flex items-start gap-2">
                      <ProofMark status={mark.status} label={mark.label} />
                      <span>
                        {finding.reason}
                        {finding.evidence ? (
                          <q className="document-text mt-0.5 block text-muted-foreground">
                            {decodeEntities(finding.evidence)}
                          </q>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <div className="min-w-0 max-w-[75ch] xl:col-start-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-base font-semibold">About the job</h4>
            {summary.sections.length > 0 ? (
              <div role="group" aria-label="Posting view" className="inline-flex rounded-md border p-0.5 text-sm">
                {(["summary", "full"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={view === option}
                    onClick={() => setView(option)}
                    className={cn(
                      "rounded px-3 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                      view === option ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {option === "summary" ? "Summary" : "Full posting"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {showFull ? (
            <div className="document-text mt-4 whitespace-pre-wrap text-[0.95rem] text-foreground/90">
              {decodeEntities(role.description).trim() ||
                "No description yet. Open the posting to read it; the full text is being fetched in the background."}
            </div>
          ) : (
            <div className="mt-4 space-y-6">
              {summary.sections.map((section) => (
                <div key={section.kind}>
                  <h5 className="text-sm font-semibold text-muted-foreground">{SECTION_TITLES[section.kind]}</h5>
                  <ul className="document-text mt-2 list-disc space-y-1.5 pl-5 text-[0.95rem] marker:text-muted-foreground">
                    {section.items.map((item, itemIndex) => (
                      <li key={itemIndex}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">Pulled from the posting text. Check the full posting before applying.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Shown after a posting is opened, so the next step is clear when you return. */
export function OpenedNote() {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-200"
    >
      <ExternalLink className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <span>Opened in a new tab. Once you&apos;ve submitted the application, mark it applied.</span>
    </p>
  );
}

const AREA_LABELS: Record<LocationArea, string> = {
  all: "Everywhere",
  washington: "Washington",
  seattle: "Seattle area",
};

export function LocationAreaFilter({
  value,
  counts,
  onChange,
}: {
  value: LocationArea;
  counts: LocationAreaCounts;
  onChange: (area: LocationArea) => void;
}) {
  return (
    <SegmentedControl
      label="Location"
      value={value}
      segments={LOCATION_AREAS.map((area) => ({ value: area, label: AREA_LABELS[area], count: counts[area] }))}
      onChange={onChange}
    />
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium break-words">{children}</dd>
    </div>
  );
}

function EligibilityMark({ status, className }: { status?: string; className?: string }) {
  if (status === "eligible") return <ProofMark status="pass" label="Eligible" className={className} />;
  if (status === "ineligible") return <ProofMark status="fail" label="Not eligible" className={className} />;
  if (status === "unknown") return <ProofMark status="query" label="Eligibility unconfirmed" className={className} />;
  return <ProofMark status="none" label="Eligibility not checked" className={className} />;
}

function postingAge(role: ReaderRole) {
  const posted = role.postedAt ? Date.parse(role.postedAt) : Number.NaN;
  const time = Number.isFinite(posted) ? posted : role.firstSeenAt;
  if (!time) return undefined;
  const days = Math.max(0, Math.floor((Date.now() - time) / DAY));
  if (days === 0) return "Today";
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}
