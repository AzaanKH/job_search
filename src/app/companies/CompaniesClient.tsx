"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type {
  AtsType,
  MorningReportRole,
  MonitoredCompany,
  MonitoredJobSummary,
  RecommendationSummary,
  SyncAllResult,
  SyncCompanyResult,
} from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  MoreHorizontal,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Sprout,
} from "lucide-react";
import { toast } from "sonner";
import { formatPostingDate } from "@/lib/posting-dates";
import { cn } from "@/lib/utils";
import DailyQueuePanel from "./DailyQueuePanel";

const emptyCompanyForm = {
  company: "",
  careersUrl: "",
  atsType: "greenhouse" as AtsType,
  sourceCompanyKey: "",
  atsSlug: "",
  priority: "2",
  notes: "",
};

function isSupportedAts(atsType: AtsType) {
  return (
    atsType === "greenhouse" ||
    atsType === "lever" ||
    atsType === "ashby" ||
    atsType === "workday" ||
    atsType === "smartrecruiters"
  );
}

type CompaniesClientProps = {
  initialCompanies: MonitoredCompany[];
  initialMorningReportRoles: MorningReportRole[];
  initialRecommendations: RecommendationSummary[];
  initialJobs: MonitoredJobSummary[];
  initialHasMoreJobs: boolean;
  initialNextJobsOffset: number;
};

export default function CompaniesClient({
  initialCompanies,
  initialMorningReportRoles,
  initialRecommendations,
  initialJobs,
  initialHasMoreJobs,
  initialNextJobsOffset,
}: CompaniesClientProps) {
  const [companies, setCompanies] =
    useState<MonitoredCompany[]>(initialCompanies);
  const [morningReportRoles, setMorningReportRoles] = useState<
    MorningReportRole[]
  >(initialMorningReportRoles);
  const [recommendations, setRecommendations] = useState<
    RecommendationSummary[]
  >(initialRecommendations);
  const [recentJobs, setRecentJobs] =
    useState<MonitoredJobSummary[]>(initialJobs);
  const [hasMoreJobs, setHasMoreJobs] = useState(initialHasMoreJobs);
  const [nextJobsOffset, setNextJobsOffset] = useState(initialNextJobsOffset);
  const [isFetchedJobsLoading, setIsFetchedJobsLoading] = useState(false);
  const [isSeeding, setIsSeeding] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [isMarkingMorningReport, setIsMarkingMorningReport] = useState(false);
  const [isRescoring, setIsRescoring] = useState(false);
  const [isCleaningLegacyData, setIsCleaningLegacyData] = useState(false);
  const [syncAllJustCompleted, setSyncAllJustCompleted] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [companyForm, setCompanyForm] = useState(emptyCompanyForm);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [jobActionId, setJobActionId] = useState<number | null>(null);
  const [recentlyAppliedIds, setRecentlyAppliedIds] = useState<number[]>([]);
  const feedbackTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const activeCompanyCount = companies.filter((company) => company.active).length;
  const topMorningReportScore = Math.max(
    1,
    ...morningReportRoles.map((role) => role.score)
  );
  const topRecommendationScore = Math.max(
    1,
    ...recommendations.map((recommendation) => recommendation.score)
  );

  useEffect(() => {
    const feedbackTimeouts = feedbackTimeoutsRef.current;

    return () => {
      for (const timeout of feedbackTimeouts.values()) {
        clearTimeout(timeout);
      }
      feedbackTimeouts.clear();
    };
  }, []);

  const scheduleFeedbackReset = useCallback((key: string, callback: () => void) => {
    const existingTimeout = feedbackTimeoutsRef.current.get(key);
    if (existingTimeout) {
      clearTimeout(existingTimeout);
    }

    const timeout = setTimeout(() => {
      feedbackTimeoutsRef.current.delete(key);
      callback();
    }, 1200);

    feedbackTimeoutsRef.current.set(key, timeout);
  }, []);

  const loadDashboard = useCallback(async () => {
    try {
      const [
        companiesResult,
        morningReportResult,
        recommendationsResult,
        jobsResult,
      ] =
        await Promise.all([
          apiRequest<{ companies: MonitoredCompany[] }>("/api/companies"),
          apiRequest<{ roles: MorningReportRole[] }>(
            "/api/morning-report?limit=500"
          ),
          apiRequest<{ recommendations: RecommendationSummary[] }>(
            "/api/recommendations?status=active&limit=50"
          ),
          apiRequest<{
            jobs: MonitoredJobSummary[];
            hasMore: boolean;
            nextOffset: number;
          }>("/api/jobs?limit=25&offset=0"),
        ]);

      setCompanies(companiesResult.companies);
      setMorningReportRoles(morningReportResult.roles);
      setRecommendations(recommendationsResult.recommendations);
      setRecentJobs(jobsResult.jobs);
      setHasMoreJobs(jobsResult.hasMore);
      setNextJobsOffset(jobsResult.nextOffset);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to load dashboard"
      );
    }
  }, []);

  const refreshAfterMutation = async () => {
    await loadDashboard();
  };

  const handleSeed = async () => {
    setIsSeeding(true);
    try {
      const result = await apiRequest<{ inserted: number; updated: number }>(
        "/api/companies/seed",
        { method: "POST" }
      );
      toast.success(
        `Seeded ${result.inserted} companies, updated ${result.updated}`
      );
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to seed");
    } finally {
      setIsSeeding(false);
    }
  };

  const handleAddCompany = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsAdding(true);

    try {
      await apiRequest("/api/companies", {
        method: "POST",
        body: JSON.stringify({
          company: companyForm.company.trim(),
          careersUrl: companyForm.careersUrl.trim(),
          atsType: companyForm.atsType,
          sourceCompanyKey: companyForm.sourceCompanyKey.trim(),
          atsSlug: companyForm.atsSlug.trim() || undefined,
          priority: Number(companyForm.priority),
          notes: companyForm.notes.trim() || undefined,
        }),
      });
      toast.success("Company saved");
      setCompanyForm(emptyCompanyForm);
      setIsAddOpen(false);
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save");
    } finally {
      setIsAdding(false);
    }
  };

  const handleToggleActive = async (id: number, active: boolean) => {
    setUpdatingId(id);
    try {
      await apiRequest(`/api/companies/${id}/active`, {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      toast.success(active ? "Company enabled" : "Company paused");
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSyncAll = async () => {
    setIsSyncingAll(true);
    try {
      const result = await apiRequest<SyncAllResult>("/api/sync", {
        method: "POST",
        body: JSON.stringify({}),
      });
      const synced = result.results.filter((entry) => entry.ok).length;
      const failedEntries = result.results.filter((entry) => !entry.ok);

      if (failedEntries.length > 0) {
        toast.warning(
          `Synced ${synced} supported boards, ${failedEntries.length} failed`,
          {
            description: failedEntries
              .map((entry) => `${entry.company}: ${entry.error}`)
              .join("\n"),
          }
        );
      } else {
        toast.success(`Synced ${synced} supported boards`);
        setSyncAllJustCompleted(true);
        scheduleFeedbackReset("sync-all", () => setSyncAllJustCompleted(false));
      }

      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to sync");
    } finally {
      setIsSyncingAll(false);
    }
  };

  const handleExportMorningReport = () => {
    if (morningReportRoles.length === 0) {
      toast.info("No morning report roles to export");
      return;
    }

    const csv = toMorningReportCsv(morningReportRoles);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `morning-report-${formatDateForFilename(new Date())}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${morningReportRoles.length} roles`);
  };

  const handleMarkMorningReportReported = async () => {
    if (morningReportRoles.length === 0) return;

    setIsMarkingMorningReport(true);
    try {
      const result = await apiRequest<{ marked: number; notifiedAt: number }>(
        "/api/morning-report",
        {
          method: "POST",
          body: JSON.stringify({
            recommendationIds: morningReportRoles.map((role) => role._id),
          }),
        }
      );
      toast.success(`Marked ${result.marked} roles as reported`);
      await refreshAfterMutation();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to mark report"
      );
    } finally {
      setIsMarkingMorningReport(false);
    }
  };

  const handleRescore = async () => {
    setIsRescoring(true);
    try {
      const result = await apiRequest<{
        rescored: number;
        staleRecommendations: number;
      }>("/api/jobs/rescore", {
        method: "POST",
        body: JSON.stringify({ limit: 500 }),
      });
      toast.success(
        `Rescored ${result.rescored} roles, hid ${result.staleRecommendations} recommendations`
      );
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to rescore");
    } finally {
      setIsRescoring(false);
    }
  };

  const handleCleanupLegacyDescriptions = async () => {
    setIsCleaningLegacyData(true);
    try {
      const result = await apiRequest<{
        scanned: number;
        updated: number;
        done: boolean;
      }>("/api/jobs/cleanup", { method: "POST" });
      toast.success(`Cleaned ${result.updated} legacy job descriptions`, {
        description: result.done
          ? `Scanned ${result.scanned} fetched roles`
          : `Scanned ${result.scanned} roles; run again to continue`,
      });
      await refreshAfterMutation();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to clean legacy data"
      );
    } finally {
      setIsCleaningLegacyData(false);
    }
  };

  const handleSyncCompany = async (id: number) => {
    setSyncingId(id);
    try {
      const result = await apiRequest<SyncCompanyResult>(
        `/api/companies/${id}/sync`,
        { method: "POST" }
      );
      toast.success(
        `${result.company}: ${result.inserted} new, ${result.updated} updated`
      );
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to sync");
    } finally {
      setSyncingId(null);
    }
  };

  const handleJobStatus = async (
    id: number,
    status: "seen" | "dismissed" | "applied"
  ) => {
    if (status === "applied") {
      setJobActionId(id);
    }

    try {
      await apiRequest(`/api/jobs/${id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      toast.success("Role updated");
      if (status === "applied") {
        setRecentlyAppliedIds((current) =>
          current.includes(id) ? current : [...current, id]
        );
        scheduleFeedbackReset(`applied-${id}`, () =>
          setRecentlyAppliedIds((current) => current.filter((entry) => entry !== id))
        );
      }
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update");
    } finally {
      if (status === "applied") {
        setJobActionId((current) => (current === id ? null : current));
      }
    }
  };

  const handleLoadMoreJobs = async () => {
    setIsFetchedJobsLoading(true);
    try {
      const result = await apiRequest<{
        jobs: MonitoredJobSummary[];
        hasMore: boolean;
        nextOffset: number;
      }>(`/api/jobs?limit=25&offset=${nextJobsOffset}`);

      setRecentJobs((current) => [...current, ...result.jobs]);
      setHasMoreJobs(result.hasMore);
      setNextJobsOffset(result.nextOffset);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load");
    } finally {
      setIsFetchedJobsLoading(false);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            Monitored companies
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Manage company career boards and fetch roles from supported ATS APIs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          <Button
            variant="outline"
            onClick={handleSyncAll}
            disabled={
              isSyncingAll ||
              !companies.some(
                (company) => company.active && isSupportedAts(company.atsType)
              )
            }
            className={cn(
              "relative overflow-hidden transition-[transform,box-shadow,background-color,color] duration-300",
              syncAllJustCompleted &&
                "sync-feedback-pop border-emerald-500/60 bg-emerald-500/12 text-emerald-700 shadow-lg shadow-emerald-500/15 dark:text-emerald-300"
            )}
          >
            {isSyncingAll ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : syncAllJustCompleted ? (
              <CheckCircle2 className="h-4 w-4 sync-feedback-check" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            {syncAllJustCompleted ? "Boards Synced" : "Sync Boards"}
          </Button>

          <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
            <DialogTrigger asChild>
              <Button variant="outline">
                <Plus className="h-4 w-4" />
                Add Company
              </Button>
            </DialogTrigger>
            <DialogContent>
              <form onSubmit={handleAddCompany} className="space-y-4">
                <DialogHeader>
                  <DialogTitle>Add monitored company</DialogTitle>
                  <DialogDescription>
                    Add a public ATS board or custom career source to monitor.
                  </DialogDescription>
                </DialogHeader>

                <div className="grid gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="company">Company</Label>
                    <Input
                      id="company"
                      required
                      value={companyForm.company}
                      onChange={(event) =>
                        setCompanyForm((current) => ({
                          ...current,
                          company: event.target.value,
                        }))
                      }
                      placeholder="Databricks"
                    />
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="careersUrl">Careers URL</Label>
                    <Input
                      id="careersUrl"
                      required
                      type="url"
                      value={companyForm.careersUrl}
                      onChange={(event) =>
                        setCompanyForm((current) => ({
                          ...current,
                          careersUrl: event.target.value,
                        }))
                      }
                      placeholder="https://www.company.com/careers"
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="atsType">Source type</Label>
                      <Select
                        value={companyForm.atsType}
                        onValueChange={(value) =>
                          setCompanyForm((current) => ({
                            ...current,
                            atsType: value as AtsType,
                          }))
                        }
                      >
                        <SelectTrigger id="atsType" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="greenhouse">Greenhouse</SelectItem>
                          <SelectItem value="lever">Lever</SelectItem>
                          <SelectItem value="ashby">Ashby</SelectItem>
                          <SelectItem value="workday">Workday</SelectItem>
                          <SelectItem value="smartrecruiters">
                            SmartRecruiters
                          </SelectItem>
                          <SelectItem value="custom">Custom</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid gap-2">
                      <Label htmlFor="priority">Priority</Label>
                      <Input
                        id="priority"
                        required
                        min="1"
                        max="5"
                        type="number"
                        value={companyForm.priority}
                        onChange={(event) =>
                          setCompanyForm((current) => ({
                            ...current,
                            priority: event.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="sourceCompanyKey">
                        Source company key
                      </Label>
                      <Input
                        id="sourceCompanyKey"
                        required
                        value={companyForm.sourceCompanyKey}
                        onChange={(event) =>
                          setCompanyForm((current) => ({
                            ...current,
                            sourceCompanyKey: event.target.value,
                          }))
                        }
                        placeholder="databricks"
                      />
                    </div>

                    <div className="grid gap-2">
                      <Label htmlFor="atsSlug">ATS slug</Label>
                      <Input
                        id="atsSlug"
                        value={companyForm.atsSlug}
                        onChange={(event) =>
                          setCompanyForm((current) => ({
                            ...current,
                            atsSlug: event.target.value,
                          }))
                        }
                        placeholder="databricks"
                      />
                    </div>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="notes">Notes</Label>
                    <Textarea
                      id="notes"
                      value={companyForm.notes}
                      onChange={(event) =>
                        setCompanyForm((current) => ({
                          ...current,
                          notes: event.target.value,
                        }))
                      }
                      placeholder="Why this company is worth monitoring"
                    />
                  </div>
                </div>

                <DialogFooter>
                  <Button type="submit" disabled={isAdding}>
                    {isAdding ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                    Save Company
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label="More company tools">
                <MoreHorizontal className="h-4 w-4" />
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>Maintenance</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={isRescoring || recentJobs.length === 0}
                onSelect={(event) => {
                  event.preventDefault();
                  void handleRescore();
                }}
              >
                {isRescoring ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                Rescore jobs
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isCleaningLegacyData}
                onSelect={(event) => {
                  event.preventDefault();
                  void handleCleanupLegacyDescriptions();
                }}
              >
                {isCleaningLegacyData ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Database className="h-4 w-4" />
                )}
                Clean data
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={isSeeding}
                onSelect={(event) => {
                  event.preventDefault();
                  void handleSeed();
                }}
              >
                {isSeeding ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sprout className="h-4 w-4" />
                )}
                Seed initial companies
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Tabs defaultValue="queue" className="gap-6">
        <TabsList className="w-full justify-start overflow-x-auto">
          <TabsTrigger value="queue">Today&apos;s Queue</TabsTrigger>
          <TabsTrigger value="morning-report">
            Morning Report
            <Badge variant="secondary">{morningReportRoles.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="recommendations">
            Recommendations
            <Badge variant="secondary">{recommendations.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="companies">
            Companies
            <Badge variant="secondary">{`${activeCompanyCount}/${companies.length}`}</Badge>
          </TabsTrigger>
          <TabsTrigger value="fetched">
            Fetched Roles
            <Badge variant="secondary">{recentJobs.length}</Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="queue">
          <DailyQueuePanel />
        </TabsContent>

        <TabsContent value="morning-report">
          <section>
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">
                  Morning Report
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Unreported roles at or above the current recommendation threshold
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  {morningReportRoles.length} unreported
                </Badge>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={morningReportRoles.length === 0}
                  onClick={handleExportMorningReport}
                >
                  <Download className="h-4 w-4" />
                  Export CSV
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    isMarkingMorningReport || morningReportRoles.length === 0
                  }
                  onClick={handleMarkMorningReportReported}
                >
                  {isMarkingMorningReport ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  Mark Reported
                </Button>
              </div>
            </div>

            {morningReportRoles.length === 0 ? (
              <EmptyState
                title="Morning report is clear"
                description="No unreported roles currently meet the recommendation threshold."
              />
            ) : (
              <div className="divide-y rounded-lg border">
                {morningReportRoles.map((role) => (
                  <div
                    key={role._id}
                    className="grid gap-4 p-4 lg:grid-cols-[7rem_minmax(0,1fr)_18rem_11rem] lg:items-start"
                  >
                    <div className="min-w-0">
                      <div className="flex items-end gap-2 lg:block">
                        <div>
                          <div className="text-[0.65rem] font-semibold uppercase text-muted-foreground">
                            Score
                          </div>
                          <div className="text-3xl font-bold leading-none tabular-nums">
                            {role.score}
                          </div>
                        </div>
                        <div className="min-w-24 flex-1 lg:mt-3 lg:min-w-0">
                          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{
                                width: `${getScorePercentage(
                                  role.score,
                                  topMorningReportScore
                                )}%`,
                              }}
                            />
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {getRecommendationScoreLabel(role.score)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="text-xs font-medium text-muted-foreground">
                        {role.company}
                      </div>
                      <a
                        href={role.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 inline-flex max-w-full items-center gap-1.5 font-medium hover:underline"
                      >
                        <span className="truncate">{role.title}</span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      </a>
                      <p className="mt-2 text-sm leading-6 text-muted-foreground">
                        {role.reason}
                      </p>
                    </div>

                    <div className="min-w-0 text-sm">
                      <div className="text-[0.65rem] font-semibold uppercase text-muted-foreground">
                        Location
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        {role.location}
                      </div>
                      <div className="mt-3 text-[0.65rem] font-semibold uppercase text-muted-foreground">
                        Posted
                      </div>
                      <div className="mt-1 font-mono text-xs text-muted-foreground">
                        {formatPostingDate(role.postedAt) ?? "Not reported"}
                      </div>
                      {formatPostingDate(role.updatedAt) ? (
                        <>
                          <div className="mt-3 text-[0.65rem] font-semibold uppercase text-muted-foreground">
                            Updated
                          </div>
                          <div className="mt-1 font-mono text-xs text-muted-foreground">
                            {formatPostingDate(role.updatedAt)}
                          </div>
                        </>
                      ) : null}
                      <div className="mt-3 text-[0.65rem] font-semibold uppercase text-muted-foreground">
                        First Seen
                      </div>
                      <div className="mt-1 font-mono text-xs text-muted-foreground">
                        {formatDateTime(role.firstSeenAt)}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 lg:justify-end">
                      <Button asChild variant="outline" size="sm">
                        <a href={role.url} target="_blank" rel="noreferrer">
                          <ExternalLink className="h-4 w-4" />
                          Open
                        </a>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={jobActionId === role.monitoredJobId}
                        className={cn(
                          "transition-[transform,box-shadow,background-color,color] duration-300",
                          recentlyAppliedIds.includes(role.monitoredJobId) &&
                            "applied-feedback-pop border-emerald-500/60 bg-emerald-500/12 text-emerald-700 shadow-md shadow-emerald-500/15 dark:text-emerald-300"
                        )}
                        onClick={() =>
                          handleJobStatus(role.monitoredJobId, "applied")
                        }
                      >
                        {jobActionId === role.monitoredJobId ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2
                            className={cn(
                              "h-4 w-4",
                              recentlyAppliedIds.includes(role.monitoredJobId) &&
                                "applied-feedback-check"
                            )}
                          />
                        )}
                        {jobActionId === role.monitoredJobId
                          ? "Applying..."
                          : recentlyAppliedIds.includes(role.monitoredJobId)
                            ? "Applied!"
                            : "Applied"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </TabsContent>

        <TabsContent value="companies">
          {companies.length === 0 ? (
            <EmptyState
              title="No companies yet"
              description="Seed the initial list to start monitoring public ATS boards."
            />
          ) : (
            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Company</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Priority</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {companies
                    .slice()
                    .sort(
                      (a, b) =>
                        a.priority - b.priority ||
                        a.company.localeCompare(b.company)
                    )
                    .map((company) => (
                      <TableRow key={company._id}>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <a
                              href={company.careersUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 font-medium hover:underline"
                            >
                              {company.company}
                              <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                            </a>
                            <span className="font-mono text-xs text-muted-foreground">
                              {company.sourceCompanyKey}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <Badge variant="outline">{company.atsType}</Badge>
                            {company.atsSlug ? (
                              <span className="font-mono text-xs text-muted-foreground">
                                {company.atsSlug}
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>{company.priority}</TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <Badge
                              variant={company.active ? "secondary" : "outline"}
                            >
                              {company.active ? "Active" : "Paused"}
                            </Badge>
                            {company.lastCheckedAt ? (
                              <span className="text-xs text-muted-foreground">
                                Checked{" "}
                                {new Date(
                                  company.lastCheckedAt
                                ).toLocaleString()}
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-sm whitespace-normal text-muted-foreground">
                          {company.notes ?? ""}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            {isSupportedAts(company.atsType) ? (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={
                                  !company.active || syncingId === company._id
                                }
                                onClick={() => handleSyncCompany(company._id)}
                              >
                                {syncingId === company._id ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <RefreshCw className="h-4 w-4" />
                                )}
                                Sync
                              </Button>
                            ) : null}
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={updatingId === company._id}
                              onClick={() =>
                                handleToggleActive(
                                  company._id,
                                  !company.active
                                )
                              }
                            >
                              {updatingId === company._id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : company.active ? (
                                <PowerOff className="h-4 w-4" />
                              ) : (
                                <Power className="h-4 w-4" />
                              )}
                              {company.active ? "Pause" : "Enable"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="recommendations">
          <section>
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">
                  Recommendations
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Roles that passed the relevance gate and score threshold
                </p>
              </div>
              <Badge variant="outline">
                {recommendations.length} shown
              </Badge>
            </div>

            {recommendations.length === 0 ? (
              <EmptyState
                title="No recommendations yet"
                description="Run a board sync to score roles from monitored companies."
              />
            ) : (
              <div className="divide-y rounded-lg border">
                {recommendations.map((recommendation) => (
                  <div
                    key={recommendation._id}
                    className="grid gap-4 p-4 lg:grid-cols-[7rem_minmax(0,1fr)_18rem]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-end gap-2 lg:block">
                        <div>
                          <div className="text-[0.65rem] font-semibold uppercase text-muted-foreground">
                            Score
                          </div>
                          <div className="text-3xl font-bold leading-none tabular-nums">
                            {recommendation.score}
                          </div>
                        </div>
                        <div className="min-w-24 flex-1 lg:mt-3 lg:min-w-0">
                          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{
                                width: `${getScorePercentage(
                                  recommendation.score,
                                  topRecommendationScore
                                )}%`,
                              }}
                            />
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {getRecommendationScoreLabel(recommendation.score)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-col gap-1">
                        <a
                          href={recommendation.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
                        >
                          <span className="truncate">
                            {recommendation.title}
                          </span>
                          <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                        </a>
                        <span className="text-xs text-muted-foreground">
                          {recommendation.company} - {recommendation.location}
                        </span>
                        <EligibilityBadge recommendation={recommendation} />
                        <span className="text-xs text-muted-foreground">
                          {recommendation.department ?? recommendation.atsType}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {recommendation.scoreReasons
                          .slice(0, 3)
                          .map((reason) => (
                            <Badge key={reason} variant="secondary">
                              {reason}
                            </Badge>
                          ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-start justify-start gap-2 lg:justify-end">
                      <Dialog>
                        <DialogTrigger asChild>
                          <Button variant="outline" size="sm">
                            <FileText className="h-4 w-4" />
                            Details
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
                          <DialogHeader>
                            <DialogTitle>{recommendation.title}</DialogTitle>
                            <DialogDescription>
                              {recommendation.company} -{" "}
                              {recommendation.location}
                            </DialogDescription>
                          </DialogHeader>
                          <div className="space-y-4">
                            <div className="flex flex-wrap gap-2">
                              {recommendation.scoreReasons.map((reason) => (
                                <Badge key={reason} variant="secondary">
                                  {reason}
                                </Badge>
                              ))}
                            </div>
                            <div className="whitespace-pre-wrap rounded-md border bg-muted/30 p-4 text-sm leading-6">
                              {recommendation.description}
                            </div>
                          </div>
                          <DialogFooter>
                            <Button asChild variant="outline">
                              <a
                                href={recommendation.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <ExternalLink className="h-4 w-4" />
                                Open Posting
                              </a>
                            </Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={recommendation.status === "dismissed"}
                        onClick={() =>
                          handleJobStatus(
                            recommendation.monitoredJobId,
                            "dismissed"
                          )
                        }
                      >
                        Dismiss
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={
                          recommendation.status === "applied" ||
                          jobActionId === recommendation.monitoredJobId
                        }
                        className={cn(
                          "transition-[transform,box-shadow,background-color,color] duration-300",
                          recentlyAppliedIds.includes(recommendation.monitoredJobId) &&
                            "applied-feedback-pop border-emerald-500/60 bg-emerald-500/12 text-emerald-700 shadow-md shadow-emerald-500/15 dark:text-emerald-300"
                        )}
                        onClick={() =>
                          handleJobStatus(
                            recommendation.monitoredJobId,
                            "applied"
                          )
                        }
                      >
                        {jobActionId === recommendation.monitoredJobId ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <CheckCircle2
                            className={cn(
                              "h-4 w-4",
                              recentlyAppliedIds.includes(recommendation.monitoredJobId) &&
                                "applied-feedback-check"
                            )}
                          />
                        )}
                        {jobActionId === recommendation.monitoredJobId
                          ? "Applying..."
                          : recentlyAppliedIds.includes(recommendation.monitoredJobId)
                            ? "Applied!"
                            : "Applied"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </TabsContent>

        <TabsContent value="fetched">
          <section>
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">
                  Fetched Roles
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Recent roles stored from monitored job boards
                </p>
              </div>
              <Badge variant="outline">{recentJobs.length} shown</Badge>
            </div>

            {isFetchedJobsLoading && recentJobs.length === 0 ? (
              <LoadingState label="Loading roles..." compact />
            ) : recentJobs.length === 0 ? (
              <EmptyState
                title="No fetched roles yet"
                description="Run a board sync to fetch public job board roles into the local database."
              />
            ) : (
              <div className="rounded-lg border">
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
                    {recentJobs.map((job) => (
                      <TableRow key={job._id}>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <a
                              href={job.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 font-medium hover:underline"
                            >
                              {job.title}
                              <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                            </a>
                            <span className="text-xs text-muted-foreground">
                              {job.department ?? job.atsType}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>{job.company}</TableCell>
                        <TableCell className="max-w-xs whitespace-normal text-muted-foreground">
                          {job.location}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <span className="font-medium tabular-nums">
                              {job.score}
                            </span>
                            {job.excludedReason ? (
                              <span className="text-xs text-muted-foreground">
                                {job.excludedReason}
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              job.status === "new" ? "default" : "outline"
                            }
                          >
                            {job.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={job.status === "seen"}
                              onClick={() => handleJobStatus(job._id, "seen")}
                            >
                              Seen
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={job.status === "dismissed"}
                              onClick={() =>
                                handleJobStatus(job._id, "dismissed")
                              }
                            >
                              Dismiss
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={
                                job.status === "applied" || jobActionId === job._id
                              }
                              className={cn(
                                "transition-[transform,box-shadow,background-color,color] duration-300",
                                recentlyAppliedIds.includes(job._id) &&
                                  "applied-feedback-pop border-emerald-500/60 bg-emerald-500/12 text-emerald-700 shadow-md shadow-emerald-500/15 dark:text-emerald-300"
                              )}
                              onClick={() =>
                                handleJobStatus(job._id, "applied")
                              }
                            >
                              {jobActionId === job._id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <CheckCircle2
                                  className={cn(
                                    "h-4 w-4",
                                    recentlyAppliedIds.includes(job._id) &&
                                      "applied-feedback-check"
                                  )}
                                />
                              )}
                              {jobActionId === job._id
                                ? "Applying..."
                                : recentlyAppliedIds.includes(job._id)
                                  ? "Applied!"
                                  : "Applied"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {hasMoreJobs ? (
                  <div className="flex justify-center border-t p-3">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isFetchedJobsLoading}
                      onClick={handleLoadMoreJobs}
                    >
                      {isFetchedJobsLoading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="h-4 w-4" />
                      )}
                      Load More
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        </TabsContent>
      </Tabs>
    </main>
  );
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : "Request failed"
    );
  }

  return data as T;
}

function getScorePercentage(score: number, topScore: number) {
  return Math.min(100, Math.max(10, Math.round((score / topScore) * 100)));
}

function getRecommendationScoreLabel(score: number) {
  if (score >= 20) return "Highest fit";
  if (score >= 15) return "Strong fit";
  if (score >= 10) return "Good fit";
  return "Qualified";
}

function toMorningReportCsv(roles: MorningReportRole[]) {
  const rows = [
    ["company", "title", "location", "postedAt", "updatedAt", "firstSeenAt", "url", "score", "reason"],
    ...roles.map((role) => [
      role.company,
      role.title,
      role.location,
      formatPostingDate(role.postedAt) ?? "",
      formatPostingDate(role.updatedAt) ?? "",
      formatDateTime(role.firstSeenAt),
      role.url,
      String(role.score),
      role.reason,
    ]),
  ];

  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}

function csvEscape(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function formatDateTime(timestamp: number) {
  return new Date(timestamp).toLocaleString();
}

function formatDateForFilename(date: Date) {
  return date.toISOString().slice(0, 10);
}

function LoadingState({
  label,
  compact = false,
}: {
  label: string;
  compact?: boolean;
}) {
  return (
    <div
      className={
        compact
          ? "flex flex-col items-center justify-center rounded-lg border border-dashed py-12 text-muted-foreground"
          : "flex flex-col items-center justify-center py-24 text-muted-foreground"
      }
    >
      <Loader2 className="mb-3 h-6 w-6 animate-spin" />
      <p className="text-sm">{label}</p>
    </div>
  );
}

function EligibilityBadge({
  recommendation,
}: {
  recommendation: RecommendationSummary;
}) {
  if (!recommendation.eligibilityStatus) return null;
  const detail = (recommendation.eligibilityFindings ?? [])
    .filter((finding) => finding.status !== "eligible")
    .map((finding) => `${finding.reason}${finding.evidence ? ` — "${finding.evidence}"` : ""}`)
    .join("\n");
  if (recommendation.eligibilityStatus === "eligible") {
    return <Badge variant="secondary">eligible</Badge>;
  }
  return (
    <Badge
      variant={recommendation.eligibilityStatus === "ineligible" ? "destructive" : "outline"}
      title={detail || undefined}
    >
      {recommendation.eligibilityStatus === "ineligible" ? "ineligible" : "eligibility unknown"}
    </Badge>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-dashed p-10 text-center">
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
