import { PageHeader } from "@/components/PageHeader";
import HnClient from "./HnClient";

export const dynamic = "force-dynamic";

export default function HackerNewsPage() {
  return (
    <main className="mx-auto max-w-[1680px] space-y-8 px-6 py-8">
      <PageHeader
        title="Hacker News"
        description="Every post from the monthly “Ask HN: Who is hiring?” threads, in full: the roles, places and pay each company lists, and where to apply. Founders and engineers write these posts, so an email or a direct application usually reaches a person."
      />
      <HnClient />
    </main>
  );
}
