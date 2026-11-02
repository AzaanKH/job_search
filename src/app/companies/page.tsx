import CompaniesClient from "@/app/companies/CompaniesClient";
import {
  getMorningReportRoles,
  getRecommendationAreaCounts,
  getRecommendations,
  listCompanies,
} from "@/lib/job-store";

export const dynamic = "force-dynamic";

export default function CompaniesPage() {
  return (
    <CompaniesClient
      initialCompanies={listCompanies()}
      initialMorningReportRoles={getMorningReportRoles({ limit: 500 })}
      initialRecommendations={getRecommendations({
        status: "active",
        limit: 50,
      })}
      initialAreaCounts={getRecommendationAreaCounts()}
    />
  );
}
