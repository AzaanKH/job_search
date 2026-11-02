"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type {
  AtsType,
  MorningReportRole,
  MonitoredCompany,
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
import RecommendationsPanel from "./RecommendationsPanel";
import type { LocationArea, LocationAreaCounts } from "@/lib/location-area";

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
  initialAreaCounts: LocationAreaCounts;
};

type RecommendationsResponse = { recommendations: RecommendationSummary[]; areaCounts: LocationAreaCounts };

// Everywhere shows the best-fitting slice; an area shows all of its roles.
function recommendationsUrl(area: LocationArea) {
  return `/api/recommendations?status=active&limit=${area === "all" ? 50 : 250}&area=${area}`;
}

export default function CompaniesClient({
  initialCompanies,
  initialMorningReportRoles,
  initialRecommendations,
  initialAreaCounts,
}: CompaniesClientProps) {
  const [companies, setCompanies] =
    useState<MonitoredCompany[]>(initialCompanies);
  const [morningReportRoles, setMorningReportRoles] = useState<
    MorningReportRole[]
  >(initialMorningReportRoles);
  const [recommendations, setRecommendations] = useState<
    RecommendationSummary[]
  >(initialRecommendations);
  const [areaCounts, setAreaCounts] = useState(initialAreaCounts);
  // Shared by Today and Matches. The ref holds the latest choice so a slow
  // response for an earlier area is dropped instead of shown.
  const [area, setArea] = useState<LocationArea>("all");
  const areaRef = useRef<LocationArea>("all");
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
  const feedbackTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const activeCompanyCount = companies.filter((company) => company.active).length;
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
    const requestedArea = areaRef.current;
    try {
      const [
        companiesResult,
        morningReportResult,
        recommendationsResult,
      ] =
        await Promise.all([
          apiRequest<{ companies: MonitoredCompany[] }>("/api/companies"),
          apiRequest<{ roles: MorningReportRole[] }>(
            "/api/morning-report?limit=500"
          ),
          apiRequest<RecommendationsResponse>(recommendationsUrl(requestedArea)),
        ]);

      setCompanies(companiesResult.companies);
      setMorningReportRoles(morningReportResult.roles);
      if (areaRef.current === requestedArea) {
        setRecommendations(recommendationsResult.recommendations);
        setAreaCounts(recommendationsResult.areaCounts);
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to load dashboard"
      );
    }
  }, []);

  const handleAreaChange = async (next: LocationArea) => {
    areaRef.current = next;
    setArea(next);
    try {
      const result = await apiRequest<RecommendationsResponse>(recommendationsUrl(next));
      // A later choice wins over a slower earlier response.
      if (areaRef.current !== next) return;
      setRecommendations(result.recommendations);
      setAreaCounts(result.areaCounts);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load matches");
    }
  };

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
        promotedRecommendations: number;
        staleRecommendations: number;
      }>("/api/jobs/rescore", {
        method: "POST",
        body: JSON.stringify({ limit: 500 }),
      });
      toast.success(
        `Rescored ${result.rescored} roles, added ${result.promotedRecommendations} and hid ${result.staleRecommendations} recommendations`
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

  return (
    <main className="mx-auto max-w-[1680px] px-6 py-8">
      <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            Job matches
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Review today&apos;s best roles, browse every match, and manage the company boards they come from.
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
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>New-role report</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={morningReportRoles.length === 0}
                onSelect={handleExportMorningReport}
              >
                <Download className="h-4 w-4" />
                Export {morningReportRoles.length} new roles (CSV)
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMarkingMorningReport || morningReportRoles.length === 0}
                onSelect={(event) => {
                  event.preventDefault();
                  void handleMarkMorningReportReported();
                }}
              >
                {isMarkingMorningReport ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Mark them reported
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Maintenance</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={isRescoring}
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
          <TabsTrigger value="queue">Today</TabsTrigger>
          <TabsTrigger value="recommendations">
            Matches
            <Badge variant="secondary">{recommendations.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="companies">
            Companies
            <Badge variant="secondary">{`${activeCompanyCount}/${companies.length}`}</Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="queue">
          <DailyQueuePanel area={area} onAreaChange={(next) => void handleAreaChange(next)} />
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
          <RecommendationsPanel
            recommendations={recommendations}
            onChanged={loadDashboard}
            area={area}
            areaCounts={areaCounts}
            onAreaChange={(next) => void handleAreaChange(next)}
          />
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
