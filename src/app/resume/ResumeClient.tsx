"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Download, FileText, Loader2, Pencil, RotateCcw, Upload, X } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EvidenceRecord } from "@/lib/evidence-bank";
import type { ValidationReport } from "@/lib/fact-validation";
import type { ResumeDocument, ResumeDocumentDetail } from "@/lib/resume-documents";
import type { RequirementMatch, SuggestionResult } from "@/lib/resume-suggestions";
import type { ResumeVariant } from "@/lib/resume-variants";

type Props = { initialDocuments: ResumeDocument[]; initialJobId?: number };
type Detail = { document: ResumeDocumentDetail; evidence: EvidenceRecord[] };

export default function ResumeClient({ initialDocuments, initialJobId }: Props) {
  const [documents, setDocuments] = useState(initialDocuments);
  const [selectedId, setSelectedId] = useState<number | null>(initialDocuments[0]?.id ?? null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refreshDocuments = useCallback(async () => {
    setDocuments((await request<{ documents: ResumeDocument[] }>("/api/resume/documents")).documents);
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    setDetail(await request(`/api/resume/documents/${id}`));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (selectedId) void loadDetail(selectedId).catch(showError);
  }, [selectedId, loadDetail]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  };

  const upload = (file: File) =>
    run("upload", async () => {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/resume/documents", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Upload failed");
      await refreshDocuments();
      setSelectedId(data.document.id);
      if (data.document.status !== "extracted") {
        toast.warning(`Extraction ${data.document.status.replace("_", " ")}`, { description: data.document.error });
      }
    });

  const documentAction = (action: "approve" | "reject" | "propose" | "reextract") =>
    run(`doc-${action}`, async () => {
      const result = await request<{ inserted?: number; removedEvidence?: number }>(`/api/resume/documents/${selectedId}`, {
        method: "POST",
        body: JSON.stringify({ action, useJobbie: action === "propose" }),
      });
      if (action === "propose") toast.success(`Proposed ${result.inserted ?? 0} new facts`);
      if (action === "approve") toast.success("Text approved");
      if (action === "reextract") {
        toast.success("Extracted again", {
          description: `Check the new text, then propose evidence. ${result.removedEvidence ?? 0} unreviewed facts were cleared.`,
        });
      }
      await Promise.all([refreshDocuments(), loadDetail(selectedId!)]);
    });

  const reviewEvidence = (records: EvidenceRecord[], body: Record<string, unknown>, key = `ev-${records[0]?.id}`) =>
    run(key, async () => {
      for (const record of records) {
        await request(`/api/resume/evidence/${record.id}`, { method: "POST", body: JSON.stringify(body) });
      }
      await loadDetail(selectedId!);
    });

  const evidence = detail?.evidence.filter((record) => record.reviewStatus !== "superseded") ?? [];
  const counts = {
    approved: evidence.filter((record) => record.reviewStatus === "approved").length,
    pending: evidence.filter((record) => record.reviewStatus === "pending").length,
    rejected: evidence.filter((record) => record.reviewStatus === "rejected").length,
  };
  // Rejected without a review date: swept aside when an extraction was rejected.
  const staleRejected = evidence.filter((record) => record.reviewStatus === "rejected" && !record.reviewedAt).length;
  const textApproved = detail?.document.reviewStatus === "approved";

  return (
    <div className="space-y-12">
      <ol className="grid gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-3" aria-label="Steps">
        <Step number={1} href="#check-text" title="Check the text" done={textApproved}>
          {!detail ? "Upload a resume to start" : textApproved ? "Matches the original" : "Waiting for your review"}
        </Step>
        <Step
          number={2}
          href="#approve-evidence"
          title="Approve evidence"
          done={counts.pending === 0 && counts.approved > counts.rejected}
        >
          {evidence.length
            ? [
                `${counts.approved} approved`,
                counts.pending ? `${counts.pending} to review` : null,
                counts.rejected ? `${counts.rejected} rejected` : null,
              ]
                .filter(Boolean)
                .join(", ")
            : "Nothing proposed yet"}
        </Step>
        <Step number={3} href="#tailor" title="Tailor for a job" done={false}>
          Only approved facts are used
        </Step>
      </ol>

      <section id="check-text" className="scroll-mt-20 space-y-4">
        <SectionHeading number={1} title="Check the extracted text">
          <DocumentPicker
            documents={documents}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onUpload={(file) => void upload(file)}
            uploading={busy === "upload"}
          />
        </SectionHeading>

        {detail ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="max-w-prose text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{detail.document.filename}</span>
                {describeDocument(detail.document)}
              </p>
              <div className="flex flex-wrap gap-2">
                {!textApproved ? (
                  <Button
                    size="sm"
                    disabled={!!busy || detail.document.status === "failed" || detail.document.status === "needs_ocr"}
                    onClick={() => void documentAction("approve")}
                  >
                    {busy === "doc-approve" ? <Loader2 className="animate-spin" /> : <Check />} Text matches the original
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void documentAction("reject")}>
                  <X /> Reject text
                </Button>
                <ReextractButton busy={busy === "doc-reextract"} disabled={!!busy} onConfirm={() => void documentAction("reextract")} />
              </div>
            </div>

            {detail.document.error ? (
              <Notice tone="rejected">{detail.document.error}</Notice>
            ) : null}
            {detail.document.quality.warnings.map((warning) => (
              <Notice key={warning} tone="pending">{warning}</Notice>
            ))}

            <details className="group rounded-md border bg-card" open={!textApproved}>
              <summary className="cursor-pointer select-none rounded-md px-4 py-2.5 text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                Extracted text, {detail.document.sections.length} sections
              </summary>
              <div className="max-h-[28rem] overflow-auto border-t">
                {detail.document.sections.map((section) => (
                  <div key={section.ordinal} className="border-b px-4 py-3 last:border-b-0">
                    <div className="mb-1.5 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{section.heading}</span>
                      {section.page ? `, page ${section.page}` : ""}, lines {section.lineStart}–{section.lineEnd}
                    </div>
                    <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">{section.text}</pre>
                  </div>
                ))}
              </div>
            </details>
          </div>
        ) : (
          <EmptyState>Upload a PDF, DOCX, TXT, or Markdown resume. Its text is extracted for you to check against the original.</EmptyState>
        )}
      </section>

      <section id="approve-evidence" className="scroll-mt-20 space-y-4">
        <SectionHeading number={2} title="Approve the facts it states">
          <Button
            size="sm"
            variant={textApproved && evidence.length === 0 ? "default" : "outline"}
            disabled={!!busy || !textApproved}
            onClick={() => void documentAction("propose")}
          >
            {busy === "doc-propose" ? <Loader2 className="animate-spin" /> : null} Propose evidence
          </Button>
        </SectionHeading>
        {staleRejected > 0 ? (
          <Notice tone="pending">
            {staleRejected} {staleRejected === 1 ? "fact was" : "facts were"} set aside with an earlier extraction, not rejected by
            you. Use Extract again in step 1 to read the file with the current parser and propose them afresh.
          </Notice>
        ) : null}
        {!detail ? null : !textApproved && evidence.length === 0 ? (
          <EmptyState>Approve the extracted text first. Facts are only proposed from text you have checked.</EmptyState>
        ) : evidence.length === 0 ? (
          <EmptyState>Propose evidence to pull each role, bullet, and skill out of the approved text for review.</EmptyState>
        ) : (
          <EvidenceLedger evidence={evidence} busy={busy} textApproved={textApproved} onReview={reviewEvidence} />
        )}
      </section>

      <TailorPanel initialJobId={initialJobId} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 1: documents

function Step({ number, href, title, done, children }: { number: number; href: string; title: string; done: boolean; children: ReactNode }) {
  return (
    <li className="bg-card">
      <a href={href} className="flex h-full gap-3 px-4 py-3 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60">
        <span
          className={cn(
            "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-serif text-sm",
            done ? "border-approved bg-approved text-background" : "text-muted-foreground"
          )}
          aria-hidden="true"
        >
          {done ? <Check className="h-3.5 w-3.5" /> : number}
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">{children}</span>
        </span>
      </a>
    </li>
  );
}

function SectionHeading({ number, title, children }: { number: number; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b pb-3">
      <h2 className="font-serif text-xl font-semibold tracking-tight">
        <span className="mr-2 text-muted-foreground">{number}.</span>
        {title}
      </h2>
      {children}
    </div>
  );
}

function DocumentPicker({
  documents,
  selectedId,
  onSelect,
  onUpload,
  uploading,
}: {
  documents: ResumeDocument[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onUpload: (file: File) => void;
  uploading: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {documents.map((document) => (
        <button
          key={document.id}
          type="button"
          onClick={() => onSelect(document.id)}
          aria-pressed={selectedId === document.id}
          className={cn(
            "inline-flex max-w-64 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
            selectedId === document.id ? "border-primary bg-primary/10" : "hover:bg-accent"
          )}
          title={`${document.filename}: text ${document.reviewStatus}`}
        >
          <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{document.filename}</span>
          <ProofMark status={document.reviewStatus} />
        </button>
      ))}
      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-within:ring-2 focus-within:ring-ring/60">
        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
        Upload resume
        <input
          type="file"
          accept=".pdf,.docx,.txt,.md,.markdown"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onUpload(file);
            event.target.value = "";
          }}
        />
      </label>
    </div>
  );
}

function ReextractButton({ busy, disabled, onConfirm }: { busy: boolean; disabled: boolean; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled}>
          {busy ? <Loader2 className="animate-spin" /> : <RotateCcw />} Extract again
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Extract this file again?</AlertDialogTitle>
          <AlertDialogDescription>
            The stored original is read with the current parser. You will need to check the text again. Facts you approved or
            rejected one by one are kept; facts nobody reviewed are cleared so they can be proposed from the new text.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Extract again</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------------------
// Step 2: the evidence ledger, laid out the way the resume is

type Review = (records: EvidenceRecord[], body: Record<string, unknown>, key?: string) => Promise<void>;

const GROUPS: Array<{ kind: EvidenceRecord["kind"]; title: string }> = [
  { kind: "identity", title: "Name and contact" },
  { kind: "experience", title: "Experience" },
  { kind: "project", title: "Projects" },
  { kind: "education", title: "Education" },
];

function EvidenceLedger({
  evidence,
  busy,
  textApproved,
  onReview,
}: {
  evidence: EvidenceRecord[];
  busy: string | null;
  textApproved: boolean;
  onReview: Review;
}) {
  const [showRejected, setShowRejected] = useState(false);
  const rejectedCount = evidence.filter((record) => record.reviewStatus === "rejected").length;
  const visible = (record: EvidenceRecord) => showRejected || record.reviewStatus !== "rejected";

  const { children, orphans, skills } = useMemo(() => {
    const keys = new Set(evidence.map((record) => record.evidenceKey));
    const children = new Map<string, EvidenceRecord[]>();
    const orphans: EvidenceRecord[] = [];
    for (const record of evidence.filter((item) => item.kind === "accomplishment")) {
      if (record.parentKey && keys.has(record.parentKey)) {
        children.set(record.parentKey, [...(children.get(record.parentKey) ?? []), record]);
      } else {
        orphans.push(record);
      }
    }
    const skills = new Map<string, EvidenceRecord[]>();
    for (const record of evidence.filter((item) => item.kind === "skill")) {
      const category = record.fields.category ?? (record.origin === "jobbie" ? "Suggested by Jobbie" : "Skills");
      skills.set(category, [...(skills.get(category) ?? []), record]);
    }
    return { children, orphans, skills };
  }, [evidence]);

  const disabled = !!busy || !textApproved;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Legend status="approved">approved, used when tailoring</Legend>
          <Legend status="pending">waiting for review</Legend>
          <Legend status="rejected">rejected</Legend>
        </p>
        {rejectedCount ? (
          <Button size="sm" variant="ghost" onClick={() => setShowRejected((value) => !value)} aria-pressed={showRejected}>
            {showRejected ? "Hide" : "Show"} {rejectedCount} rejected
          </Button>
        ) : null}
      </div>

      {GROUPS.map(({ kind, title }) => {
        const entries = evidence.filter(
          (record) => record.kind === kind && (visible(record) || (children.get(record.evidenceKey) ?? []).some(visible))
        );
        if (!entries.length) return null;
        const groupRecords = entries.flatMap((entry) => [entry, ...(children.get(entry.evidenceKey) ?? [])]);
        return (
          <LedgerGroup key={kind} title={title} records={groupRecords} disabled={disabled} busy={busy} onReview={onReview}>
            {entries.map((entry) => (
              <div key={entry.id}>
                <EvidenceRow record={entry} heading disabled={disabled} busy={busy} onReview={onReview} />
                {(children.get(entry.evidenceKey) ?? []).filter(visible).map((child) => (
                  <EvidenceRow key={child.id} record={child} nested disabled={disabled} busy={busy} onReview={onReview} />
                ))}
              </div>
            ))}
          </LedgerGroup>
        );
      })}

      {skills.size ? (
        <LedgerGroup title="Skills" records={[...skills.values()].flat()} disabled={disabled} busy={busy} onReview={onReview}>
          <div className="space-y-3 py-3">
            {[...skills.entries()].map(([category, records]) =>
              records.some(visible) ? (
                <div key={category} className="grid gap-2 px-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
                  <div className="pt-1 text-sm text-muted-foreground">{category}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {records.filter(visible).map((record) => (
                      <SkillChip key={record.id} record={record} disabled={disabled} onReview={onReview} />
                    ))}
                  </div>
                </div>
              ) : null
            )}
          </div>
        </LedgerGroup>
      ) : null}

      {orphans.some(visible) ? (
        <LedgerGroup title="Other claims" records={orphans} disabled={disabled} busy={busy} onReview={onReview}>
          {orphans.filter(visible).map((record) => (
            <EvidenceRow key={record.id} record={record} disabled={disabled} busy={busy} onReview={onReview} />
          ))}
        </LedgerGroup>
      ) : null}
    </div>
  );
}

function LedgerGroup({
  title,
  records,
  disabled,
  busy,
  onReview,
  children,
}: {
  title: string;
  records: EvidenceRecord[];
  disabled: boolean;
  busy: string | null;
  onReview: Review;
  children: ReactNode;
}) {
  const pending = records.filter((record) => record.reviewStatus === "pending");
  const key = `group-${title}`;
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="font-serif text-lg font-semibold">{title}</h3>
        {pending.length ? (
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => void onReview(pending, { action: "approve" }, key)}>
            {busy === key ? <Loader2 className="animate-spin" /> : <Check />} Approve {pending.length} waiting
          </Button>
        ) : null}
      </div>
      <div className="divide-y rounded-md border bg-card">{children}</div>
    </div>
  );
}

function EvidenceRow({
  record,
  heading = false,
  nested = false,
  disabled,
  busy,
  onReview,
}: {
  record: EvidenceRecord;
  heading?: boolean;
  nested?: boolean;
  disabled: boolean;
  busy: string | null;
  onReview: Review;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const rejected = record.reviewStatus === "rejected";
  const working = busy === `ev-${record.id}`;
  const showExcerpt = normalize(record.excerpt) !== normalize(record.statement);

  return (
    <div className={cn("grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-start gap-2 py-2.5 pr-3", nested ? "pl-8" : "pl-3")}>
      <ProofMark status={record.reviewStatus} className="mt-0.5" />
      <div className="min-w-0">
        {draft !== null ? (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim() && draft.trim() !== record.statement) void onReview([record], { action: "revise", statement: draft });
              setDraft(null);
            }}
          >
            <Label htmlFor={`edit-${record.id}`} className="sr-only">
              Statement
            </Label>
            <Textarea id={`edit-${record.id}`} value={draft} onChange={(event) => setDraft(event.target.value)} className="document-text text-[0.95rem]" autoFocus />
            <div className="flex gap-2">
              <Button size="xs" type="submit">Save as new version</Button>
              <Button size="xs" type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <p
            className={cn(
              "document-text text-[0.95rem]",
              heading && "font-semibold",
              rejected && "text-muted-foreground line-through decoration-rejected/60"
            )}
          >
            {record.statement}
          </p>
        )}
        <RecordNotes record={record} showExcerpt={showExcerpt} />
      </div>
      {draft === null ? (
        <div className="flex gap-0.5">
          {working ? <Loader2 className="m-1.5 h-4 w-4 animate-spin text-muted-foreground" /> : null}
          {record.reviewStatus !== "approved" ? (
            <Button size="icon-sm" variant="ghost" disabled={disabled} onClick={() => void onReview([record], { action: "approve" })} aria-label="Approve" title="Approve">
              <Check className="text-approved" />
            </Button>
          ) : null}
          <Button size="icon-sm" variant="ghost" disabled={disabled} onClick={() => setDraft(record.statement)} aria-label="Edit" title="Edit (saves a new approved version)">
            <Pencil />
          </Button>
          {!rejected ? (
            <Button size="icon-sm" variant="ghost" disabled={disabled} onClick={() => void onReview([record], { action: "reject" })} aria-label="Reject" title="Reject">
              <X className="text-rejected" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RecordNotes({ record, showExcerpt }: { record: EvidenceRecord; showExcerpt: boolean }) {
  const notes: ReactNode[] = [];
  if (record.version > 1) notes.push(`Edited, version ${record.version}`);
  if (record.origin === "jobbie") notes.push("Suggested by Jobbie");
  if (record.fields.excerptVerified === false) {
    notes.push(<span key="unverified" className="text-rejected">Not found in the document text</span>);
  }
  if (!showExcerpt && !notes.length) return null;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
      {showExcerpt ? (
        <p className="whitespace-pre-line">
          Source{record.section ? ` (${record.section}${record.page ? `, page ${record.page}` : ""})` : ""}: “{record.excerpt}”
        </p>
      ) : null}
      {notes.length ? <p className="flex flex-wrap gap-x-3">{notes.map((note, index) => <span key={index}>{note}</span>)}</p> : null}
    </div>
  );
}

function SkillChip({ record, disabled, onReview }: { record: EvidenceRecord; disabled: boolean; onReview: Review }) {
  const approved = record.reviewStatus === "approved";
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={approved}
      title={approved ? "Approved. Select to reject." : "Select to approve."}
      onClick={() => void onReview([record], { action: approved ? "reject" : "approve" })}
      className={cn(
        "inline-flex items-center gap-1 rounded border px-2 py-0.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60",
        approved && "border-approved/50 bg-approved/10 hover:bg-approved/15",
        record.reviewStatus === "pending" && "border-dashed border-pending/60 hover:bg-pending/10",
        record.reviewStatus === "rejected" && "text-muted-foreground line-through hover:bg-accent"
      )}
    >
      {approved ? <Check className="h-3 w-3 text-approved" aria-hidden="true" /> : null}
      {record.statement}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Step 3: tailoring

function TailorPanel({ initialJobId }: { initialJobId?: number }) {
  const [jobId, setJobId] = useState(initialJobId ? String(initialJobId) : "");
  const [result, setResult] = useState<SuggestionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [variant, setVariant] = useState<ResumeVariant | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (id: string) => {
    setBusy("load");
    setVariant(null);
    setError(null);
    try {
      const data = await request<SuggestionResult>(`/api/resume/suggestions?canonicalJobId=${encodeURIComponent(id)}&jobbie=true`);
      setResult(data);
      setSelected(
        new Set(
          data.draft.sections.flatMap((section) =>
            (section.entries ?? []).flatMap((entry) => entry.bullets.flatMap((bullet) => bullet.citations.map((citation) => citation.evidenceKey)))
          )
        )
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load suggestions");
      setResult(null);
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (initialJobId) void load(String(initialJobId));
  }, [initialJobId, load]);

  const createVariant = async () => {
    setBusy("variant");
    try {
      const data = await request<{ variant: ResumeVariant }>("/api/resume/variants", {
        method: "POST",
        body: JSON.stringify({ canonicalJobId: Number(jobId), selectedBulletKeys: [...selected] }),
      });
      setVariant(data.variant);
      toast.success("Variant saved", { description: "It keeps a snapshot of the evidence it cites." });
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  const exportVariant = async () => {
    if (!variant) return;
    setBusy("export");
    try {
      const data = await request<{ variant: ResumeVariant }>(`/api/resume/variants/${variant.id}`, {
        method: "POST",
        body: JSON.stringify({ action: "export" }),
      });
      setVariant(data.variant);
      if (data.variant.exportCheck?.passed) toast.success("Exported. The PDF's text matches the variant.");
      else toast.warning("Exported with issues. See the export check below.");
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section id="tailor" className="scroll-mt-20 space-y-5">
      <SectionHeading number={3} title="Tailor for a job">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (jobId) void load(jobId);
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="tailor-job" className="text-xs text-muted-foreground">
              Job ID
            </Label>
            <Input id="tailor-job" inputMode="numeric" value={jobId} onChange={(event) => setJobId(event.target.value)} className="h-8 w-32" />
          </div>
          <Button type="submit" size="sm" disabled={!jobId || busy === "load"}>
            {busy === "load" ? <Loader2 className="animate-spin" /> : null} Match requirements
          </Button>
        </form>
      </SectionHeading>

      {error ? <Notice tone="pending">{error}</Notice> : null}
      {!result && !error ? (
        <EmptyState>
          Pick a role from Today&apos;s queue with Tailor, or enter its job ID. Requirements are matched to approved facts; anything
          unsupported is listed as a gap, never written in.
        </EmptyState>
      ) : null}

      {result ? (
        <div className="space-y-8">
          <div className="space-y-3">
            <h3 className="font-serif text-2xl font-semibold tracking-tight">
              {result.job.title} <span className="font-normal text-muted-foreground">at {result.job.employer}</span>
            </h3>
            <CoverageBar coverage={result.coverage} />
          </div>

          <div className="grid gap-8 lg:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium">What the posting asks for</h4>
              {result.requirements.length === 0 ? (
                <EmptyState>No requirement lines were found in this posting.</EmptyState>
              ) : (
                <ul className="divide-y rounded-md border bg-card">
                  {result.requirements.map((match) => (
                    <RequirementRow key={match.requirement.id} match={match} />
                  ))}
                </ul>
              )}
              {result.keywordGaps.length ? (
                <div className="mt-3 text-sm">
                  <p className="text-muted-foreground">Posting terms your draft doesn&apos;t use. Add them only where a fact supports it.</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {result.keywordGaps.map((gap) => (
                      <span key={gap.keyword} className="rounded border px-2 py-0.5 text-sm">
                        {gap.keyword}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            <div>
              <h4 className="mb-2 text-sm font-medium">Bullets to include, most relevant first</h4>
              {result.bullets.length === 0 ? (
                <EmptyState>No approved bullets yet. Approve the bullets under your roles and projects in step 2.</EmptyState>
              ) : (
                <ul className="divide-y rounded-md border bg-card">
                  {result.bullets.map((bullet) => (
                    <li key={bullet.evidenceKey}>
                      <label className="flex cursor-pointer gap-3 px-3 py-2.5 hover:bg-accent/50" title={`Cites ${bullet.evidenceKey} v${bullet.version}`}>
                        <input
                          type="checkbox"
                          className="mt-1.5 h-4 w-4 accent-[var(--primary)]"
                          checked={selected.has(bullet.evidenceKey)}
                          onChange={(event) => {
                            const next = new Set(selected);
                            if (event.target.checked) next.add(bullet.evidenceKey);
                            else next.delete(bullet.evidenceKey);
                            setSelected(next);
                          }}
                        />
                        <span className="min-w-0">
                          <span className="document-text block text-[0.95rem]">{bullet.suggested}</span>
                          {bullet.suggested !== bullet.original ? (
                            <span className="mt-1 block text-xs text-muted-foreground">Your wording: “{bullet.original}”</span>
                          ) : null}
                          {bullet.rationale.map((reason) => (
                            <span key={reason} className="block text-xs text-muted-foreground">{reason}</span>
                          ))}
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {bullet.matchedRequirements.length
                              ? `Supports ${bullet.matchedRequirements.length} requirement${bullet.matchedRequirements.length === 1 ? "" : "s"}`
                              : "Doesn't match a listed requirement"}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <Button className="mt-3" disabled={busy === "variant" || selected.size === 0} onClick={() => void createVariant()}>
                {busy === "variant" ? <Loader2 className="animate-spin" /> : null} Create variant with {selected.size} bullet{selected.size === 1 ? "" : "s"}
              </Button>
            </div>
          </div>

          {variant ? (
            <div className="space-y-3 rounded-md border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-serif text-lg font-semibold">{variant.name}</div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void exportVariant()} disabled={busy === "export"}>
                    {busy === "export" ? <Loader2 className="animate-spin" /> : null} Export PDF and check it
                  </Button>
                  {variant.exportPath ? (
                    <Button size="sm" variant="outline" asChild>
                      <a href={`/api/resume/variants/${variant.id}?download=pdf`}>
                        <Download /> Download PDF
                      </a>
                    </Button>
                  ) : null}
                </div>
              </div>
              <ValidationSummary title="Variant" report={variant.validation} />
              {variant.exportCheck ? (
                <div className="space-y-2 border-t pt-3 text-sm">
                  <p className="flex items-center gap-2 font-medium">
                    <ProofMark status={variant.exportCheck.passed ? "approved" : "rejected"} />
                    {variant.exportCheck.passed ? "The exported PDF reads back exactly as the variant" : "The exported PDF differs from the variant"}
                  </p>
                  {variant.exportCheck.missing.map((claim) => (
                    <p key={claim} className="text-rejected">Missing from the PDF: “{claim}”</p>
                  ))}
                  {variant.exportCheck.outOfOrder.map((entry) => (
                    <p key={entry.claim} className="text-rejected">Out of order: “{entry.claim}”</p>
                  ))}
                  <ValidationSummary title="Exported text" report={variant.exportCheck.validation} />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function RequirementRow({ match }: { match: RequirementMatch }) {
  const pending = new Set(match.pendingTechnologies ?? []);
  const missing = match.missingTechnologies.filter((technology) => !pending.has(technology));
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-2 py-2.5 pl-3 pr-4">
      <ProofMark status={match.status} className="mt-0.5" />
      <div className="min-w-0">
        <p className="document-text text-[0.95rem]">
          {match.requirement.text}
          {match.requirement.importance === "preferred" ? <span className="ml-1.5 font-sans text-xs text-muted-foreground">preferred</span> : null}
        </p>
        <div className="mt-1 space-y-0.5 text-xs">
          {match.evidence[0] ? <p className="text-muted-foreground">Backed by: “{match.evidence[0].statement}”</p> : null}
          {match.note ? <p className="text-muted-foreground">{match.note}</p> : null}
          {pending.size ? (
            <p className="text-pending">
              {[...pending].join(", ")} {pending.size === 1 ? "is" : "are"} in your evidence, waiting for approval in step 2.
            </p>
          ) : null}
          {missing.length ? <p className="text-rejected">Not in your approved evidence: {missing.join(", ")}</p> : null}
        </div>
      </div>
    </li>
  );
}

function CoverageBar({ coverage }: { coverage: SuggestionResult["coverage"] }) {
  const parts = [
    { key: "approved", label: "supported", value: coverage.supported, className: "bg-approved" },
    { key: "pending", label: "partly supported", value: coverage.partial, className: "bg-pending" },
    { key: "rejected", label: coverage.gaps === 1 ? "gap" : "gaps", value: coverage.gaps, className: "bg-rejected" },
    { key: "muted", label: "not assessed", value: coverage.notAssessed, className: "bg-muted-foreground/40" },
  ];
  if (!coverage.total) return null;
  return (
    <div className="max-w-xl space-y-1.5">
      <div className="flex h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={parts.map((part) => `${part.value} ${part.label}`).join(", ")}>
        {parts.map((part) => (part.value ? <div key={part.key} className={part.className} style={{ width: `${(part.value / coverage.total) * 100}%` }} /> : null))}
      </div>
      <p className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5">
            <span className={cn("h-2 w-2 rounded-full", part.className)} aria-hidden="true" />
            <span className="tabular-nums text-foreground">{part.value}</span> {part.label}
          </span>
        ))}
      </p>
    </div>
  );
}

function ValidationSummary({ title, report }: { title: string; report: ValidationReport }) {
  const flagged = report.claims.filter((claim) => claim.issues.length);
  return (
    <div className="text-sm">
      <p className="flex items-center gap-2 font-medium">
        <ProofMark status={report.issueCount === 0 ? "approved" : "partial"} />
        {title}: {report.issueCount === 0 ? "consistent with approved evidence" : `${report.issueCount} issue${report.issueCount === 1 ? "" : "s"}`}
      </p>
      {flagged.map((claim) => (
        <div key={`${claim.line}-${claim.text}`} className="ml-7 mt-1.5 text-xs">
          <span className="document-text text-muted-foreground">“{claim.text}”</span>
          {claim.issues.map((issue) => (
            <div key={`${issue.type}-${issue.value}`} className="text-rejected">{issue.message}</div>
          ))}
        </div>
      ))}
      <p className="ml-7 mt-1.5 text-xs text-muted-foreground">{report.disclaimer}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared marks

type MarkStatus = EvidenceRecord["reviewStatus"] | RequirementMatch["status"];

const MARKS: Record<MarkStatus, { glyph: ReactNode; label: string; className: string }> = {
  approved: { glyph: <Check className="h-3.5 w-3.5" strokeWidth={2.5} />, label: "Approved", className: "text-approved" },
  supported: { glyph: <Check className="h-3.5 w-3.5" strokeWidth={2.5} />, label: "Supported", className: "text-approved" },
  pending: { glyph: "?", label: "Waiting for review", className: "text-pending" },
  partial: { glyph: "~", label: "Partly supported", className: "text-pending" },
  rejected: { glyph: <X className="h-3.5 w-3.5" strokeWidth={2.5} />, label: "Rejected", className: "text-rejected" },
  gap: { glyph: <X className="h-3.5 w-3.5" strokeWidth={2.5} />, label: "Gap", className: "text-rejected" },
  not_assessed: { glyph: "–", label: "Not assessed", className: "text-muted-foreground" },
  superseded: { glyph: "–", label: "Superseded", className: "text-muted-foreground" },
};

/** A proofreader's margin mark: one glyph and color per review state. */
function ProofMark({ status, className }: { status: MarkStatus; className?: string }) {
  const mark = MARKS[status];
  return (
    <span className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center font-serif text-base font-bold leading-none", mark.className, className)} title={mark.label}>
      <span aria-hidden="true">{mark.glyph}</span>
      <span className="sr-only">{mark.label}</span>
    </span>
  );
}

function Legend({ status, children }: { status: MarkStatus; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      <ProofMark status={status} />
      {children}
    </span>
  );
}

function Notice({ tone, children }: { tone: "pending" | "rejected"; children: ReactNode }) {
  return (
    <div className={cn("flex gap-2 rounded-md border px-3 py-2.5 text-sm", tone === "rejected" ? "border-rejected/40 text-rejected" : "border-pending/40")}>
      <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0", tone === "rejected" ? "text-rejected" : "text-pending")} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return <p className="max-w-prose rounded-md border border-dashed px-4 py-5 text-sm text-muted-foreground">{children}</p>;
}

// ---------------------------------------------------------------------------

function describeDocument(document: ResumeDocument) {
  const pages = document.pageCount ? `${document.pageCount} page${document.pageCount === 1 ? "" : "s"}, ` : "";
  const status =
    document.status === "extracted"
      ? "Extracted cleanly"
      : document.status === "partial"
        ? "Extracted with warnings"
        : document.status === "needs_ocr"
          ? "Needs OCR"
          : "Extraction failed";
  return ` is ${pages}${document.quality.charCount.toLocaleString()} characters. ${status}; compare it with the original before approving.`;
}

function normalize(text: string) {
  return text.toLowerCase().replace(/[•●▪◦‣∙·*–—|-]/g, " ").replace(/\s+/g, " ").trim();
}

function showError(error: unknown) {
  toast.error(error instanceof Error ? error.message : "Request failed");
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
