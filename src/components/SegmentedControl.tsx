import { cn } from "@/lib/utils";

export type Segment<T extends string> = { value: T; label: string; count?: number };

export function SegmentedControl<T extends string>({
  label,
  value,
  segments,
  onChange,
}: {
  label: string;
  value: T;
  segments: Array<Segment<T>>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-md border p-0.5 text-sm">
      {segments.map((segment) => (
        <button
          key={segment.value}
          type="button"
          aria-pressed={value === segment.value}
          onClick={() => onChange(segment.value)}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-3 py-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
            value === segment.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {segment.label}
          {segment.count !== undefined ? <span className="tabular-nums opacity-75">{segment.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
