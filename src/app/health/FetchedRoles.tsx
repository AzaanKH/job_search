"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { ApplicationChannel } from "@/lib/application-channels";
import type { MonitoredJobSummary } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { MarkAppliedMenu } from "@/components/MarkAppliedMenu";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

// Every role the last syncs stored, including ones that were excluded or
// scored below the bar. Use it to check why a role did not reach Matches.

type JobsPage = { jobs: MonitoredJobSummary[]; hasMore: boolean; nextOffset: number };

export function FetchedRoles({ initial }: { initial: JobsPage }) {
  const [jobs, setJobs] = useState(initial.jobs);
  const [hasMore, setHasMore] = useState(initial.hasMore);
  const [nextOffset, setNextOffset] = useState(initial.nextOffset);
  const [isLoading, setIsLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadMore = async () => {
    setIsLoading(true);
    try {
      const page = await request<JobsPage>(`/api/jobs?limit=25&offset=${nextOffset}`);
      setJobs((current) => [...current, ...page.jobs]);
      setHasMore(page.hasMore);
      setNextOffset(page.nextOffset);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load roles");
    } finally {
      setIsLoading(false);
    }
  };

  const setStatus = async (job: MonitoredJobSummary, status: "applied" | "dismissed", applicationChannel?: ApplicationChannel) => {
    setBusyId(job._id);
    try {
      await request(`/api/jobs/${job._id}/status`, { method: "PATCH", body: JSON.stringify({ status, applicationChannel }) });
      setJobs((current) => current.map((entry) => (entry._id === job._id ? { ...entry, status } : entry)));
      toast.success(status === "applied" ? "Marked applied" : "Dismissed");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update the role");
    } finally {
      setBusyId(null);
    }
  };

  if (jobs.length === 0) {
    return <p className="text-sm text-muted-foreground">No roles fetched yet. Run a sync to fetch roles from monitored boards.</p>;
  }

  return (
    <div className="space-y-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Role</TableHead>
            <TableHead>Company</TableHead>
            <TableHead>Location</TableHead>
            <TableHead>Score</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((job) => (
            <TableRow key={job._id}>
              <TableCell>
                <a href={job.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium hover:underline">
                  {job.title}
                  <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                </a>
                <div className="text-xs text-muted-foreground">{job.department ?? job.atsType}</div>
              </TableCell>
              <TableCell>{job.company}</TableCell>
              <TableCell className="max-w-xs whitespace-normal text-muted-foreground">{job.location}</TableCell>
              <TableCell>
                <div className="font-medium tabular-nums">{job.score}</div>
                {job.excludedReason ? <div className="text-xs text-muted-foreground">{job.excludedReason}</div> : null}
              </TableCell>
              <TableCell>
                <Badge variant={job.status === "new" ? "default" : "outline"}>{job.status}</Badge>
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-2">
                  <MarkAppliedMenu
                    disabled={busyId === job._id || job.status === "applied"}
                    onApply={(channel) => void setStatus(job, "applied", channel)}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyId === job._id || job.status === "dismissed"}
                    onClick={() => void setStatus(job, "dismissed")}
                  >
                    Dismiss
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {hasMore ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={isLoading} onClick={() => void loadMore()}>
            {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Load more roles
          </Button>
        </div>
      ) : null}
    </div>
  );
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
