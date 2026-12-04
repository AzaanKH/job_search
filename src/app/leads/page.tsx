import { PageHeader } from "@/components/PageHeader";
import { formDConfigFromEnv } from "@/lib/company-signals";
import LeadsClient from "./LeadsClient";

export const dynamic = "force-dynamic";

export default function LeadsPage() {
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Leads"
        description="Companies hiring now or newly funded, from Hacker News “Who is hiring?” posts and SEC Form D filings. Track one to sync its job board into Matches, or paste job links you found elsewhere."
      />
      <LeadsClient formDConfigured={formDConfigFromEnv() !== null} />
    </main>
  );
}
