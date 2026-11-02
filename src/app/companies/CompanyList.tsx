"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Loader2, Pause, Play, RefreshCw, Search } from "lucide-react";
import { ProofMark } from "@/components/ProofMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AtsType, MonitoredCompany } from "@/lib/types";
import { cn } from "@/lib/utils";

const ATS_LABELS: Partial<Record<AtsType, string>> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workday: "Workday",
  smartrecruiters: "SmartRecruiters",
  custom: "Custom",
};

type StatusFilter = "all" | "active" | "paused";

export function isSupportedAts(atsType: AtsType) {
  return (
    atsType === "greenhouse" ||
    atsType === "lever" ||
    atsType === "ashby" ||
    atsType === "workday" ||
    atsType === "smartrecruiters"
  );
}

export function CompanyList({
  companies,
  syncingId,
  updatingId,
  onSync,
  onToggleActive,
}: {
  companies: MonitoredCompany[];
  syncingId: number | null;
  updatingId: number | null;
  onSync: (id: number) => void;
  onToggleActive: (id: number, active: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const activeCount = companies.filter((company) => company.active).length;

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const visible = companies
      .filter((company) => status === "all" || company.active === (status === "active"))
      .filter(
        (company) =>
          !needle ||
          company.company.toLowerCase().includes(needle) ||
          company.sourceCompanyKey.toLowerCase().includes(needle)
      )
      .sort((a, b) => a.priority - b.priority || a.company.localeCompare(b.company));
    const byPriority = new Map<number, MonitoredCompany[]>();
    for (const company of visible) byPriority.set(company.priority, [...(byPriority.get(company.priority) ?? []), company]);
    return [...byPriority.entries()];
  }, [companies, query, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative block sm:w-72">
          <span className="sr-only">Search companies</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search companies"
            className="h-9 pl-8"
          />
        </label>
        <SegmentedControl
          label="Monitoring status"
          value={status}
          onChange={setStatus}
          segments={[
            { value: "all", label: "All", count: companies.length },
            { value: "active", label: "Monitoring", count: activeCount },
            { value: "paused", label: "Paused", count: companies.length - activeCount },
          ]}
        />
      </div>

      {groups.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          No companies match {query.trim() ? `"${query.trim()}"` : "this filter"}.
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          {groups.map(([priority, members]) => (
            <section key={priority} aria-label={`Priority ${priority}`}>
              <h3 className="flex items-baseline justify-between border-b bg-muted/50 px-4 py-1.5 text-xs font-medium text-muted-foreground">
                Priority {priority}
                <span className="tabular-nums">{members.length}</span>
              </h3>
              <ul>
                {members.map((company) => (
                  <CompanyRow
                    key={company._id}
                    company={company}
                    syncing={syncingId === company._id}
                    updating={updatingId === company._id}
                    onSync={() => onSync(company._id)}
                    onToggleActive={() => onToggleActive(company._id, !company.active)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function CompanyRow({
  company,
  syncing,
  updating,
  onSync,
  onToggleActive,
}: {
  company: MonitoredCompany;
  syncing: boolean;
  updating: boolean;
  onSync: () => void;
  onToggleActive: () => void;
}) {
  const checked = company.lastCheckedAt ? relativeTime(company.lastCheckedAt) : undefined;
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 border-b px-4 py-3 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_9rem_8rem_4.5rem] sm:items-center">
      <ProofMark
        status={company.active ? "pass" : "none"}
        label={company.active ? "Monitoring" : "Paused"}
        className="mt-0.5 sm:mt-0"
      />
      <div className={cn("min-w-0 transition-opacity duration-150", !company.active && "opacity-60")}>
        <a
          href={company.careersUrl}
          target="_blank"
          rel="noreferrer"
          className="group inline-flex max-w-full items-center gap-1.5 font-medium hover:underline"
        >
          <span className="truncate">{company.company}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </a>
        {company.notes ? <p className="line-clamp-1 text-xs text-muted-foreground">{company.notes}</p> : null}
        <p className="text-xs text-muted-foreground sm:hidden">
          {ATS_LABELS[company.atsType] ?? company.atsType}
          {checked ? `, checked ${checked}` : ""}
        </p>
      </div>
      <div className={cn("hidden min-w-0 text-sm transition-opacity duration-150 sm:block", !company.active && "opacity-60")}>
        {ATS_LABELS[company.atsType] ?? company.atsType}
        <span className="block truncate font-mono text-xs text-muted-foreground">{company.atsSlug ?? company.sourceCompanyKey}</span>
      </div>
      <span
        className="hidden text-xs text-muted-foreground tabular-nums sm:block"
        title={company.lastCheckedAt ? new Date(company.lastCheckedAt).toLocaleString() : undefined}
      >
        {checked ? `Checked ${checked}` : "Never checked"}
      </span>
      <div className="flex justify-end gap-1">
        {isSupportedAts(company.atsType) ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            disabled={!company.active || syncing}
            onClick={onSync}
            aria-label={`Sync ${company.company}`}
            title="Sync now"
          >
            {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          disabled={updating}
          onClick={onToggleActive}
          aria-label={`${company.active ? "Pause" : "Resume"} ${company.company}`}
          title={company.active ? "Pause monitoring" : "Resume monitoring"}
        >
          {updating ? <Loader2 className="animate-spin" /> : company.active ? <Pause /> : <Play />}
        </Button>
      </div>
    </li>
  );
}

function relativeTime(timestamp: number) {
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
