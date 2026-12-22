"use client";

import { useState } from "react";
import { ExternalLink, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PeopleSearch } from "@/lib/targets";

/** LinkedIn people searches; they open in the user's browser and the app never reads them. */
export function PeopleSearchLinks({ searches }: { searches: PeopleSearch[] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
      {searches.map((search) => (
        <li key={search.url}>
          <a
            href={search.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            <Search className="h-3 w-3" aria-hidden="true" /> {search.label}
            <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Saves someone you found, with their profile link as the source. */
export function SavePerson({ employer, onSaved }: { employer: string; onSaved: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [profileUrl, setProfileUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employer, name, title, profileUrl }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Could not save this person");
      }
      toast.success(`Saved ${name.trim()}`);
      await onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save this person");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-2 sm:grid-cols-[1fr_1fr_1.5fr_auto]">
      <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" aria-label="Name" required />
      <Input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Title, e.g. University Recruiter"
        aria-label="Title"
      />
      <Input
        value={profileUrl}
        onChange={(event) => setProfileUrl(event.target.value)}
        placeholder="Profile link (where you found them)"
        aria-label="Profile link"
        type="url"
        required
      />
      <Button type="submit" size="sm" disabled={busy || !name.trim() || !profileUrl.trim()}>
        {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        Save
      </Button>
    </form>
  );
}
