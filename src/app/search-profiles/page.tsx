import { listSearchProfiles } from "@/lib/job-store";
import { SearchProfilesClient } from "./SearchProfilesClient";
import { PageHeader } from "@/components/PageHeader";

export const dynamic = "force-dynamic";

export default function SearchProfilesPage() {
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Search profiles"
        description="Control aggregator queries, locations, freshness, exclusions, and recommendation thresholds without changing code."
      />
      <SearchProfilesClient initialProfiles={listSearchProfiles()} />
    </main>
  );
}
