import CompaniesClient from "@/app/companies/CompaniesClient";
import {
  getMorningReportRoles,
  getRecommendationAreaCounts,
  getRecommendationRoleCounts,
  getRecommendationSizeCounts,
  getRecommendations,
  listCompanies,
} from "@/lib/job-store";

import { DEFAULT_MATCH_AGE_DAYS } from "@/lib/posting-dates";
import { getReferralPlan } from "@/lib/referrals";
import { getTodaySummary } from "@/lib/today-summary";

export const dynamic = "force-dynamic";

export default function CompaniesPage() {
  return (
    <CompaniesClient
      initialCompanies={listCompanies()}
      initialMorningReportRoles={getMorningReportRoles({ limit: 500 })}
      initialRecommendations={getRecommendations({
        status: "active",
        limit: 50,
        maxAgeDays: DEFAULT_MATCH_AGE_DAYS,
        groupRepeats: true,
      })}
      initialAreaCounts={getRecommendationAreaCounts({ maxAgeDays: DEFAULT_MATCH_AGE_DAYS })}
      initialRoleCounts={getRecommendationRoleCounts({ maxAgeDays: DEFAULT_MATCH_AGE_DAYS })}
      initialSizeCounts={getRecommendationSizeCounts({ maxAgeDays: DEFAULT_MATCH_AGE_DAYS })}
      initialToday={getTodaySummary()}
      initialReferrals={getReferralPlan()}
    />
  );
}
