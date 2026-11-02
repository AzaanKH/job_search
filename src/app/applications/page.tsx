import ApplicationsClient from "./ApplicationsClient";
import { PageHeader } from "@/components/PageHeader";

export const dynamic = "force-dynamic";

export default function ApplicationsPage() {
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Applications"
        description="Log outcomes as they happen, then compare conversion and time to interview by source, role type, resume variant, channel, and outreach."
      />
      <ApplicationsClient />
    </main>
  );
}
