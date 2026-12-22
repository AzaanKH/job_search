"use client";

import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { APPLICATION_CHANNEL_LABELS, APPLICATION_CHANNELS, type ApplicationChannel } from "@/lib/application-channels";

/**
 * "Mark applied" that asks how you applied, so the funnel can compare routes.
 * One extra click; the choice is the whole point of the record. `open` lets a
 * keyboard shortcut open it (then arrows and Enter pick the channel).
 */
export function MarkAppliedMenu({
  onApply,
  onUnsure,
  disabled,
  variant = "outline",
  label = "Mark applied",
  icon = <Check className="h-4 w-4" />,
  open,
  onOpenChange,
}: {
  onApply: (channel: ApplicationChannel) => void;
  /** Offers "Not sure", which leaves the channel unrecorded. */
  onUnsure?: () => void;
  disabled?: boolean;
  variant?: "default" | "outline";
  label?: string;
  icon?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant={variant} disabled={disabled}>
          {icon}
          {label}
          <ChevronDown className="h-3.5 w-3.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">How did you apply?</DropdownMenuLabel>
        {APPLICATION_CHANNELS.map((channel) => (
          <DropdownMenuItem key={channel} onSelect={() => onApply(channel)}>
            {APPLICATION_CHANNEL_LABELS[channel]}
          </DropdownMenuItem>
        ))}
        {onUnsure ? <DropdownMenuItem onSelect={onUnsure}>Not sure</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
