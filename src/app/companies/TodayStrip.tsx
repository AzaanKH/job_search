import Link from "next/link";
import type { ReactNode } from "react";
import type { TodaySummary } from "@/lib/today-summary";
import { cn } from "@/lib/utils";

// The day at a glance, above the lists: how far along today's applications
// are, what arrived overnight, and what is waiting on a follow-up.
export default function TodayStrip({ summary }: { summary: TodaySummary }) {
  const goalMet = summary.appliedToday >= summary.dailyGoal;
  return (
    <section aria-label="Today at a glance" className="mb-6 space-y-3">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-4">
        <Figure label="Applied today" tone={goalMet ? "approved" : undefined}>
          {summary.appliedToday}
          <span className="text-base font-normal text-muted-foreground"> of {summary.dailyGoal}</span>
        </Figure>
        <Figure label="New matches since yesterday">{summary.newMatches}</Figure>
        <Figure label="Matches to review">{summary.activeMatches}</Figure>
        <Figure
          label="Applications gone quiet"
          tone={summary.quietApplications > 0 ? "pending" : undefined}
          href={summary.quietApplications > 0 ? "/applications" : undefined}
        >
          {summary.quietApplications}
        </Figure>
      </dl>
      {summary.actionNeeded > 0 ? (
        <Notice href="/applications#action-needed" action="See them" tone="urgent">
          {summary.actionNeeded === 1
            ? "An email asks you to take an online assessment or schedule an interview"
            : `${summary.actionNeeded} emails ask you to take an online assessment or schedule an interview`}
          {summary.nextDeadlineAt
            ? `; the first is due ${new Date(summary.nextDeadlineAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`
            : "."}
        </Notice>
      ) : null}
      {summary.quietApplications > 0 ? (
        <Notice href="/applications" action="Record what happened">
          {summary.quietApplications} {summary.quietApplications === 1 ? "application has" : "applications have"} had no
          recorded outcome for two weeks. Recording rejections and interviews is what lets the app show which sources work.
        </Notice>
      ) : null}
      {summary.mailToConfirm > 0 ? (
        <Notice href="/applications" action="Confirm them">
          {summary.mailToConfirm} {summary.mailToConfirm === 1 ? "reply" : "replies"} in your inbox may be an interview,
          assessment or offer.
        </Notice>
      ) : null}
      {summary.unloggedApplications > 0 ? (
        <Notice href="/applications#unlogged" action="Review them">
          Your email shows {summary.unloggedApplications}{" "}
          {summary.unloggedApplications === 1 ? "application" : "applications"} you never logged, so the funnel undercounts them.
        </Notice>
      ) : null}
      {summary.followUpsDue > 0 ? (
        <Notice href="/applications" action="See outreach">
          {summary.followUpsDue} outreach {summary.followUpsDue === 1 ? "follow-up is" : "follow-ups are"} due.
        </Notice>
      ) : null}
      {summary.resumeFacts === 0 ? (
        <Notice href="/resume" action="Set up resume evidence">
          Tailored resumes and outreach drafts need approved experience or project facts, and none are approved yet.
        </Notice>
      ) : null}
    </section>
  );
}

function Figure({
  label,
  tone,
  href,
  children,
}: {
  label: string;
  tone?: "approved" | "pending";
  href?: string;
  children: ReactNode;
}) {
  const body = (
    <>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-1 font-serif text-2xl font-semibold tabular-nums",
          tone === "approved" && "text-approved",
          tone === "pending" && "text-pending"
        )}
      >
        {children}
      </dd>
    </>
  );
  return href ? (
    <Link href={href} className="bg-card px-4 py-3 transition-colors hover:bg-accent/60">
      {body}
    </Link>
  ) : (
    <div className="bg-card px-4 py-3">{body}</div>
  );
}

function Notice({
  href,
  action,
  tone,
  children,
}: {
  href: string;
  action: string;
  /** Something with a deadline, shown above the rest. */
  tone?: "urgent";
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "flex flex-col gap-2 rounded-md border px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between",
        tone === "urgent" ? "border-destructive/50" : "border-pending/40"
      )}
    >
      <span>{children}</span>
      <Link href={href} className="shrink-0 font-medium underline underline-offset-2">
        {action}
      </Link>
    </p>
  );
}
