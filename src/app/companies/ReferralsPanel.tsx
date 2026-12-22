"use client";

import Link from "next/link";
import { useState } from "react";
import { PeopleSearchLinks, SavePerson } from "@/components/SavePerson";
import { Button } from "@/components/ui/button";
import type { ReferralCompany, ReferralPlan } from "@/lib/referrals";
import { cn } from "@/lib/utils";

const COLLAPSED = 5;

/**
 * The first thing to do each day: one person to find, write to, or answer per
 * company, before applying cold.
 */
export default function ReferralsPanel({ plan, onChanged }: { plan: ReferralPlan; onChanged: () => Promise<void> }) {
  const [expanded, setExpanded] = useState(false);
  const todo = plan.companies.filter((company) => company.step !== "waiting");
  const waiting = plan.companies.length - todo.length;
  const shown = expanded ? plan.companies : todo.slice(0, COLLAPSED);
  if (plan.companies.length === 0) return null;

  return (
    <section aria-labelledby="referrals-heading" className="mb-8 space-y-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="referrals-heading" className="text-lg font-semibold tracking-tight">
            Ask for a referral
          </h2>
          <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">
            {plan.fromTargets ? (
              "Your target companies with open matches, and the next step at each."
            ) : (
              <>
                The companies behind your best matches. Choose{" "}
                <Link href="/targets" className="underline underline-offset-2">
                  targets
                </Link>{" "}
                to decide who comes first.
              </>
            )}
          </p>
        </div>
        <p className="text-sm tabular-nums text-muted-foreground">
          <span className={cn("font-medium text-foreground", plan.sentThisWeek >= plan.weeklyGoal && "text-approved")}>
            {plan.sentThisWeek} of {plan.weeklyGoal}
          </span>{" "}
          people written to in the last 7 days
        </p>
      </div>

      {shown.length > 0 ? (
        <ul className="divide-y rounded-lg border bg-card">
          {shown.map((company) => (
            <CompanyRow key={company.key} company={company} onChanged={onChanged} />
          ))}
        </ul>
      ) : null}

      {plan.companies.length > shown.length || expanded ? (
        <Button variant="ghost" size="sm" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Show fewer" : `Show all ${plan.companies.length}${waiting ? `, ${waiting} waiting for a reply` : ""}`}
        </Button>
      ) : null}
    </section>
  );
}

function CompanyRow({ company, onChanged }: { company: ReferralCompany; onChanged: () => Promise<void> }) {
  const [finding, setFinding] = useState(false);
  const prepare = `/prepare/${company.role.canonicalJobId}#referral`;

  return (
    <li className="space-y-3 px-4 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-sm">
          <p>
            <span className="font-medium">{company.employer}</span>
            <span className="text-muted-foreground">: {describe(company)}</span>
          </p>
          <p className="truncate text-xs text-muted-foreground">
            About {company.role.title}
            {company.openMatches > 1 ? `, one of ${company.openMatches} open matches` : ""}
          </p>
        </div>
        {company.step === "find" ? (
          <Button size="sm" variant="outline" aria-expanded={finding} onClick={() => setFinding((value) => !value)}>
            Find someone
          </Button>
        ) : (
          <Button size="sm" variant={company.step === "waiting" ? "ghost" : "outline"} asChild>
            <Link href={prepare}>{ACTIONS[company.step]}</Link>
          </Button>
        )}
      </div>
      {finding && company.step === "find" ? (
        <div className="space-y-3 border-t pt-3">
          <PeopleSearchLinks searches={company.peopleSearches} />
          <SavePerson employer={company.employer} onSaved={onChanged} />
        </div>
      ) : null}
    </li>
  );
}

const ACTIONS: Record<Exclude<ReferralCompany["step"], "find">, string> = {
  message: "Write the note",
  follow_up: "Follow up",
  replied: "Open",
  waiting: "Open",
};

function describe({ step, person, followUpAt, repliedAt }: ReferralCompany) {
  const who = person ? `${person.name}${person.title ? `, ${person.title}` : ""}` : "your contact";
  switch (step) {
    case "find":
      return "nobody saved there yet";
    case "message":
      return `write to ${who}`;
    case "follow_up":
      return `no reply from ${who}; follow-up was due ${day(followUpAt)}`;
    case "replied":
      return `${who} replied ${day(repliedAt)}; answer, then apply`;
    case "waiting":
      return `waiting for ${who}${followUpAt ? `; follow up ${day(followUpAt)}` : ""}`;
  }
}

function day(time?: number) {
  return time ? new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
}
