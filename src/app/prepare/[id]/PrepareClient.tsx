"use client";

import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Download, ExternalLink, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import OutreachPanel from "@/app/companies/OutreachPanel";
import { ProofMark, type ProofMarkStatus } from "@/components/ProofMark";
import { MarkAppliedMenu } from "@/components/MarkAppliedMenu";
import { Button } from "@/components/ui/button";
import type { ApplicationChannel } from "@/lib/application-channels";
import type { RequirementMatch, SuggestionResult } from "@/lib/resume-suggestions";
import type { ResumeVariant } from "@/lib/resume-variants";

type Job = {
  canonicalJobId: number;
  monitoredJobId: number;
  employer: string;
  title: string;
  location: string;
  url: string;
  applied: boolean;
  closed: boolean;
};

const MATCH_MARKS: Record<RequirementMatch["status"], { status: ProofMarkStatus; label: string }> = {
  supported: { status: "pass", label: "Your resume supports this" },
  partial: { status: "query", label: "Partly supported" },
  gap: { status: "fail", label: "Not in your resume" },
  not_assessed: { status: "none", label: "Not something a resume shows" },
};

export default function PrepareClient({ job }: { job: Job }) {
  const [fit, setFit] = useState<SuggestionResult | null>(null);
  const [fitError, setFitError] = useState<string | null>(null);
  const [variant, setVariant] = useState<ResumeVariant | null>(null);
  const [busy, setBusy] = useState<"resume" | "apply" | null>(null);
  const [applied, setApplied] = useState(job.applied);
  const [showAllRequirements, setShowAllRequirements] = useState(false);

  const load = useCallback(async () => {
    try {
      setFit(await request<SuggestionResult>(`/api/resume/suggestions?canonicalJobId=${job.canonicalJobId}`));
      setFitError(null);
    } catch (error) {
      setFitError(error instanceof Error ? error.message : "Could not compare your resume with this posting");
    }
    try {
      // The newest saved copy for this role, so a return visit picks up where it left off.
      const { variants } = await request<{ variants: ResumeVariant[] }>(
        `/api/resume/variants?canonicalJobId=${job.canonicalJobId}`
      );
      if (variants[0]) setVariant(variants[0]);
    } catch {
      // The fit comparison already reports what is wrong.
    }
  }, [job.canonicalJobId]);

  useEffect(() => {
    // Initial fetch; the page owns its data.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // One click: save a tailored copy from the suggested bullets, then render
  // and check the PDF.
  const buildResume = async () => {
    setBusy("resume");
    try {
      const created = await request<{ variant: ResumeVariant }>("/api/resume/variants", {
        method: "POST",
        body: JSON.stringify({ canonicalJobId: job.canonicalJobId }),
      });
      setVariant(created.variant);
      const exported = await request<{ variant: ResumeVariant }>(`/api/resume/variants/${created.variant.id}`, {
        method: "POST",
        body: JSON.stringify({ action: "export" }),
      });
      setVariant(exported.variant);
      if (exported.variant.exportCheck?.passed) toast.success("Tailored resume is ready to download");
      else toast.warning("The PDF was made, but its text differs from the tailored copy", { description: "Review it on the Resume page." });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not build the resume");
    } finally {
      setBusy(null);
    }
  };

  const markApplied = async (applicationChannel: ApplicationChannel) => {
    setBusy("apply");
    try {
      await request(`/api/jobs/${job.monitoredJobId}/status`, {
        method: "PATCH",
        body: JSON.stringify({
          status: "applied",
          resumeVariantId: variant ? `variant:${variant.id}` : undefined,
          applicationChannel,
        }),
      });
      setApplied(true);
      toast.success("Marked applied", { description: variant ? "Recorded with the tailored resume you used." : undefined });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not mark applied");
    } finally {
      setBusy(null);
    }
  };

  const assessed = fit?.requirements.filter((match) => match.status !== "not_assessed") ?? [];
  const shownRequirements = showAllRequirements ? assessed : assessed.slice(0, 8);
  const noEvidence = fitError?.startsWith("No approved evidence") ?? false;

  return (
    <div className="space-y-8">
      <header>
        <Link href="/companies" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Matches
        </Link>
        <p className="mt-4 text-sm font-medium text-muted-foreground">
          {job.employer}, {job.location}
        </p>
        <h1 className="document-text mt-1 text-3xl font-semibold leading-tight tracking-tight">{job.title}</h1>
        {job.closed ? (
          <p className="mt-3 rounded-md border border-rejected/40 px-3 py-2 text-sm">This posting has closed.</p>
        ) : null}
      </header>

      <Step number={1} id="referral" title="Ask for a referral">
        <p className="mb-3 text-sm text-muted-foreground">
          {applied
            ? "You have applied. Someone inside can still put in a word."
            : "Do this before you apply: many employers only accept a referral for someone who has not applied yet."}
        </p>
        <OutreachPanel canonicalJobId={job.canonicalJobId} />
      </Step>

      <Step number={2} title="How your resume lines up">
        {fitError ? (
          <div className="rounded-md border border-pending/40 px-4 py-3 text-sm">
            <p>{fitError}</p>
            {noEvidence || /evidence/i.test(fitError) ? (
              <Button asChild size="sm" variant="outline" className="mt-3">
                <Link href="/resume">
                  <FileText className="h-4 w-4" /> Set up resume evidence
                </Link>
              </Button>
            ) : null}
          </div>
        ) : !fit ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Comparing your resume with the posting…
          </p>
        ) : assessed.length === 0 ? (
          <p className="text-sm text-muted-foreground">The posting lists no requirements a resume can be checked against.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {fit.coverage.supported} of {assessed.length} requirements are supported by facts you approved
              {fit.coverage.gaps ? `, ${fit.coverage.gaps} are not` : ""}.
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {shownRequirements.map((match) => {
                const mark = MATCH_MARKS[match.status];
                return (
                  <li key={match.requirement.id} className="flex items-start gap-2">
                    <ProofMark status={mark.status} label={mark.label} />
                    <span className="document-text">
                      {match.requirement.text}
                      {match.missingTechnologies.length ? (
                        <span className="block text-muted-foreground">Not in your resume: {match.missingTechnologies.join(", ")}</span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
            {assessed.length > 8 ? (
              <Button variant="ghost" size="sm" className="mt-2 -ml-2" onClick={() => setShowAllRequirements((value) => !value)}>
                {showAllRequirements ? "Show fewer" : `Show all ${assessed.length}`}
              </Button>
            ) : null}
          </>
        )}
      </Step>

      <Step number={3} title="Tailored resume">
        <p className="text-sm text-muted-foreground">
          Picks the bullets that answer this posting. Every line cites a fact you approved; nothing is invented.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy === "resume" || !!fitError || !fit} onClick={() => void buildResume()}>
            {busy === "resume" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
            {variant ? "Build again" : "Build tailored resume"}
          </Button>
          {variant?.exportPath ? (
            <Button size="sm" variant="outline" asChild>
              <a href={`/api/resume/variants/${variant.id}?download=pdf`}>
                <Download className="h-4 w-4" /> Download PDF
              </a>
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/resume?job=${job.canonicalJobId}#tailor`}>Choose bullets yourself</Link>
          </Button>
        </div>
        {variant ? (
          <p className="mt-3 flex items-start gap-2 text-sm">
            <ProofMark
              status={variant.exportCheck ? (variant.exportCheck.passed ? "pass" : "fail") : "none"}
              label={variant.exportCheck?.passed ? "PDF checked" : "PDF not checked"}
            />
            <span>
              {variant.name}
              <span className="block text-muted-foreground">
                {variant.exportCheck
                  ? variant.exportCheck.passed
                    ? "The PDF reads back exactly as the tailored copy."
                    : "The PDF differs from the tailored copy. Review it on the Resume page before sending."
                  : "Saved, not exported yet."}
              </span>
            </span>
          </p>
        ) : null}
      </Step>

      <Step number={4} title="Apply">
        <div className="flex flex-wrap items-center gap-2">
          {job.url ? (
            <Button size="sm" variant={applied ? "outline" : "default"} asChild>
              <a href={job.url} target="_blank" rel="noreferrer">
                <ExternalLink className="h-4 w-4" /> Open posting
              </a>
            </Button>
          ) : null}
          {applied ? (
            <Button size="sm" variant="outline" disabled>
              <Check className="h-4 w-4" /> Applied
            </Button>
          ) : (
            <MarkAppliedMenu
              disabled={busy === "apply"}
              icon={busy === "apply" ? <Loader2 className="h-4 w-4 animate-spin" /> : undefined}
              onApply={(channel) => void markApplied(channel)}
            />
          )}
        </div>
        {applied ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Recorded. Log what happens next on{" "}
            <Link href="/applications" className="underline underline-offset-2">
              Applications
            </Link>
            .
          </p>
        ) : null}
      </Step>
    </div>
  );
}

function Step({ number, id, title, children }: { number: number; id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 grid gap-x-4 gap-y-3 border-t pt-6 sm:grid-cols-[2rem_minmax(0,1fr)]">
      <span className="font-serif text-2xl font-semibold leading-none text-muted-foreground tabular-nums">{number}</span>
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <div className="mt-3">{children}</div>
      </div>
    </section>
  );
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
