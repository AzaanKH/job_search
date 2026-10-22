import CompaniesClient from "@/app/companies/CompaniesClient";
import {
  getMorningReportRoles,
  getRecommendations,
  listCompanies,
  listJobs,
} from "@/lib/job-store";

export const dynamic = "force-dynamic";

export default function CompaniesPage() {
  const jobsResult = listJobs({ limit: 25, offset: 0 });

  return (
    <CompaniesClient
      initialCompanies={listCompanies()}
      initialMorningReportRoles={getMorningReportRoles({ limit: 500 })}
      initialRecommendations={getRecommendations({
        status: "active",
        limit: 50,
      })}
      initialJobs={jobsResult.jobs}
      initialHasMoreJobs={jobsResult.hasMore}
      initialNextJobsOffset={jobsResult.nextOffset}
    />
  );
}
