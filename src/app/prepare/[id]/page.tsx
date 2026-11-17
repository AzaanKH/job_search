import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import PrepareClient from "./PrepareClient";

export const dynamic = "force-dynamic";

type JobRow = {
  id: number;
  employer: string;
  title: string;
  location: string;
  user_state: string;
  availability: string;
  primary_source_job_id: number | null;
  url: string | null;
};

// Everything between finding a role and submitting it, on one page: how the
// resume lines up with the posting, a tailored copy, a note to a contact,
// and the application itself.
export default async function PreparePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const job = getDb()
    .prepare(
      `SELECT c.id, c.employer, c.title, c.location, c.user_state, c.availability, c.primary_source_job_id, j.url
       FROM canonical_jobs c LEFT JOIN monitored_jobs j ON j.id = c.primary_source_job_id
       WHERE c.id = ?`
    )
    .get(Number(id)) as JobRow | undefined;
  if (!job || !job.primary_source_job_id) notFound();

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <PrepareClient
        job={{
          canonicalJobId: job.id,
          monitoredJobId: job.primary_source_job_id,
          employer: job.employer,
          title: job.title,
          location: job.location,
          url: job.url ?? "",
          applied: job.user_state === "applied",
          closed: job.availability === "closed",
        }}
      />
    </main>
  );
}
