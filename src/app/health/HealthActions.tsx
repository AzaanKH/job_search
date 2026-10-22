"use client";

import { useState } from "react";
import { RefreshCw, Radar } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function HealthActions() {
  const [running, setRunning] = useState<"due" | "discovery" | null>(null);

  const run = async (kind: "due" | "discovery") => {
    setRunning(kind);
    try {
      const response = await fetch(kind === "due" ? "/api/sync" : "/api/discovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: kind === "due" ? JSON.stringify({ dueOnly: true, limit: 50 }) : undefined,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Sync failed");
      toast.success(kind === "due" ? "Due boards synchronized" : "Discovery sources synchronized");
      window.location.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sync failed");
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={running !== null} onClick={() => run("due")}>
        <RefreshCw className={running === "due" ? "animate-spin" : ""} />
        Sync Due Boards
      </Button>
      <Button disabled={running !== null} onClick={() => run("discovery")}>
        <Radar className={running === "discovery" ? "animate-pulse" : ""} />
        Run Discovery
      </Button>
    </div>
  );
}
