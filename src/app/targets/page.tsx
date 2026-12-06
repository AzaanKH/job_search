import { PageHeader } from "@/components/PageHeader";
import TargetsClient from "./TargetsClient";

export const dynamic = "force-dynamic";

export default function TargetsPage() {
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Targets"
        description="The companies where each application gets a person behind it. Each one shows its open matches, your history there, the people you have saved, and searches to find more. Searches open LinkedIn in your browser; the app never reads LinkedIn."
      />
      <TargetsClient />
    </main>
  );
}
