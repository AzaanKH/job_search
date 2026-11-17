import { PageHeader } from "@/components/PageHeader";
import { readCandidateProfile } from "@/lib/job-store";
import { ProfileClient } from "./ProfileClient";

export const dynamic = "force-dynamic";

export default function ProfilePage() {
  const stored = readCandidateProfile();
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Your profile"
        description="The facts hard eligibility is checked against. Saving creates a new version and rechecks every open role; anything left unset is reported as uncertain."
      />
      <ProfileClient initial={stored.profile} version={stored.version} />
    </main>
  );
}
