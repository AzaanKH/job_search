import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type ProofMarkStatus = "pass" | "query" | "fail" | "none";

const MARKS: Record<ProofMarkStatus, { glyph: ReactNode; className: string }> = {
  pass: { glyph: <Check className="h-3.5 w-3.5" strokeWidth={2.5} />, className: "text-approved" },
  query: { glyph: "?", className: "text-pending" },
  fail: { glyph: <X className="h-3.5 w-3.5" strokeWidth={2.5} />, className: "text-rejected" },
  none: { glyph: "–", className: "text-muted-foreground" },
};

/** A margin proof mark: ✓ approved, ? query, ✕ rejected, – not checked. */
export function ProofMark({ status, label, className }: { status: ProofMarkStatus; label?: string; className?: string }) {
  const mark = MARKS[status];
  return (
    <span
      className={cn(
        "inline-flex h-5 w-5 shrink-0 items-center justify-center font-serif text-base font-bold leading-none",
        mark.className,
        className
      )}
      title={label}
    >
      <span aria-hidden="true">{mark.glyph}</span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}
