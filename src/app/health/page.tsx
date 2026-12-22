import { AlertTriangle, CheckCircle2, Clock3, Database, Radar } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getSyncHealth, listDuplicateCandidates, listJobs } from "@/lib/job-store";
import { DuplicateReview } from "./DuplicateReview";
import { FetchedRoles } from "./FetchedRoles";
import { HealthActions } from "./HealthActions";
import { PageHeader } from "@/components/PageHeader";

export const dynamic = "force-dynamic";

export default function HealthPage() {
  const health = getSyncHealth();
  const metrics = [
    { label: "Healthy", value: health.totals.healthyCompanies, icon: CheckCircle2 },
    { label: "Due or stale", value: health.totals.staleCompanies, icon: Clock3 },
    { label: "Failing", value: health.totals.failingCompanies, icon: AlertTriangle },
    { label: "New jobs / 24h", value: health.totals.jobsLast24Hours, icon: Radar },
    { label: "Active sources", value: health.totals.activeCompanies, icon: Database },
  ];

  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Sync health"
        description="Freshness, failures, scheduled source coverage, and every role the syncs fetched."
        actions={<HealthActions />}
      />

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {metrics.map(({ label, value, icon: Icon }) => (
          <Card key={label}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
              <Icon className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent><div className="text-3xl font-bold tabular-nums">{value}</div></CardContent>
          </Card>
        ))}
      </section>

      {health.workdayPauses.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Workday pauses</CardTitle>
            <p className="text-sm text-muted-foreground">
              Workday refused requests from these server groups, so their boards wait and stored roles may be out of date.
              Boards on other groups still sync.
            </p>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {health.workdayPauses.map((pause) => (
                <li key={pause.pod}>
                  <span className="font-medium">{pause.pod}</span> until {formatTimestamp(pause.until)}: {pause.response},{" "}
                  {pause.refusals === 1 ? "first refusal" : `${pause.refusals} refusals in a row`}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader><CardTitle>Company freshness</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Company</TableHead><TableHead>Source</TableHead><TableHead>Priority</TableHead><TableHead>Last checked</TableHead><TableHead>Next due</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {health.companies.map((company) => (
                <TableRow key={company.id}>
                  <TableCell className="font-medium">{company.company}</TableCell>
                  <TableCell>{company.atsType}</TableCell>
                  <TableCell>{company.priority}</TableCell>
                  <TableCell>{formatTimestamp(company.lastCheckedAt)}</TableCell>
                  <TableCell>{formatTimestamp(company.nextDueAt)}</TableCell>
                  <TableCell>
                    <div className="flex max-w-md flex-col gap-1">
                      <Badge className="w-fit" variant={company.lastStatus === "success" ? "secondary" : company.lastStatus && company.lastStatus !== "rate_limited" ? "destructive" : "outline"}>{company.lastStatus === "rate_limited" ? "rate limited" : company.lastStatus ?? "never run"}</Badge>
                      {company.lastError ? <span className="text-xs text-destructive">{company.lastError}</span> : null}
                      {company.consecutiveFailures > 1 ? (
                        <span className="text-xs text-muted-foreground">
                          Failed {company.consecutiveFailures} times in a row; retries are spaced out. Pause the board or fix its
                          address on Companies.
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Possible duplicates</CardTitle>
          <p className="text-sm text-muted-foreground">
            Roles from one employer with similar titles and no shared posting id. Merging keeps one entry in Matches and
            one application.
          </p>
        </CardHeader>
        <CardContent>
          <DuplicateReview initial={listDuplicateCandidates(200)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Fetched roles</CardTitle>
          <p className="text-sm text-muted-foreground">
            Everything the syncs stored, newest first, including roles that were excluded or scored below the bar.
          </p>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <FetchedRoles initial={listJobs({ limit: 25, offset: 0 })} />
        </CardContent>
      </Card>
    </main>
  );
}

function formatTimestamp(value?: number) {
  return value ? new Date(value).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "Never";
}
