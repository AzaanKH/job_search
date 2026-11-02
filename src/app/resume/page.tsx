import { listResumeDocuments } from "@/lib/resume-documents";
import ResumeClient from "./ResumeClient";
import { PageHeader } from "@/components/PageHeader";

export const dynamic = "force-dynamic";

export default async function ResumePage({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  const { job } = await searchParams;
  const canonicalJobId = job && /^\d+$/.test(job) ? Number(job) : undefined;
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Resume evidence"
        description="Every line of a tailored resume cites a fact you approved. Check the extracted text, approve what it states, then tailor for a job."
      />
      <ResumeClient initialDocuments={listResumeDocuments()} initialJobId={canonicalJobId} />
    </main>
  );
}
