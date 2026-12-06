"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardList, ExternalLink, Loader2, Plus, Search, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TargetSummary } from "@/lib/targets";
import { cn } from "@/lib/utils";

export default function TargetsClient() {
  const [targets, setTargets] = useState<TargetSummary[] | null>(null);
  const [employer, setEmployer] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setTargets((await request<{ targets: TargetSummary[] }>("/api/targets")).targets);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load targets");
      setTargets([]);
    }
  }, []);

  useEffect(() => {
    // The list owns its data; fetch once on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function change(body: { action: "add" | "remove"; employer: string }, message: string) {
    setBusy(true);
    try {
      setTargets((await request<{ targets: TargetSummary[] }>("/api/targets", body)).targets);
      toast.success(message);
      if (body.action === "add") setEmployer("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const withoutPeople = targets?.filter((target) => !target.contacts.some((contact) => contact.name)).length ?? 0;

  return (
    <div className="space-y-6">
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={(event) => {
          event.preventDefault();
          void change({ action: "add", employer }, `${employer.trim()} is a target`);
        }}
      >
        <Input
          value={employer}
          onChange={(event) => setEmployer(event.target.value)}
          placeholder="Company name, as Matches shows it"
          aria-label="Company to target"
          className="sm:max-w-sm"
        />
        <Button type="submit" size="sm" disabled={busy || !employer.trim()}>
          <Plus aria-hidden="true" /> Add target
        </Button>
        {targets && targets.length > 0 ? (
          <p className="text-sm text-muted-foreground sm:ml-3">
            {targets.length} targets; {withoutPeople === 0 ? "every one has a person saved." : `${withoutPeople} without a named person yet.`}
          </p>
        ) : null}
      </form>

      {targets === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading targets…
        </p>
      ) : targets.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          No targets yet. Add the 25 to 30 companies you most want to work at; outreach goes there first.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {targets.map((target) => (
            <TargetRow
              key={target.key}
              target={target}
              onRemove={() => void change({ action: "remove", employer: target.employer }, `Removed ${target.employer}`)}
              onSaved={load}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function TargetRow({ target, onRemove, onSaved }: { target: TargetSummary; onRemove: () => void; onSaved: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const people = target.contacts.filter((contact) => contact.name);
  const inboxes = target.contacts.filter((contact) => !contact.name && contact.email);
  const apps = target.applications;

  return (
    <li className="space-y-3 px-4 py-4">
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{target.employer}</span>
            {target.board === null ? (
              <Badge variant="outline">No board synced</Badge>
            ) : target.board.failing ? (
              <Badge className="bg-rejected/15 text-rejected hover:bg-rejected/15">Board failing</Badge>
            ) : null}
            {people.length === 0 ? <Badge className="bg-pending/15 text-pending hover:bg-pending/15">No person yet</Badge> : null}
          </div>
          <p className="text-sm tabular-nums text-muted-foreground">
            {target.activeMatches} open {target.activeMatches === 1 ? "match" : "matches"} · {apps.total} applied
            {apps.total ? ` (${apps.open} waiting, ${apps.rejected} rejected${apps.advanced ? `, ${apps.advanced} advanced` : ""})` : ""}
            {apps.lastAt ? ` · last ${formatDate(apps.lastAt)}` : ""}
          </p>
          {target.note ? <p className="max-w-3xl text-sm text-foreground/80">{target.note}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setAdding((value) => !value)} aria-expanded={adding}>
            <UserPlus aria-hidden="true" /> Save a person
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={onRemove} aria-label={`Stop targeting ${target.employer}`}>
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="grid gap-4 text-sm lg:grid-cols-3">
        <section aria-label="Top matches" className="space-y-1.5">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Best open roles</h3>
          {target.topMatches.length === 0 ? (
            <p className="text-muted-foreground">None open right now.</p>
          ) : (
            <ul className="space-y-1">
              {target.topMatches.map((match) => (
                <li key={match.url} className="flex items-baseline gap-2">
                  <a href={match.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-primary underline-offset-4 hover:underline">
                    {match.title}
                  </a>
                  {match.canonicalJobId ? (
                    <a
                      href={`/prepare/${match.canonicalJobId}`}
                      className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <ClipboardList className="h-3 w-3" aria-hidden="true" /> Prepare
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="People" className="space-y-1.5">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">People saved</h3>
          {people.length === 0 && inboxes.length === 0 ? (
            <p className="text-muted-foreground">Nobody yet. Search, then save the one or two who fit best.</p>
          ) : (
            <ul className="space-y-1">
              {people.map((person) => (
                <li key={person.id} className={cn(person.confidence === "uncertain" && "text-muted-foreground")}>
                  {person.profileUrl ? (
                    <a href={person.profileUrl} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
                      {person.name}
                    </a>
                  ) : (
                    person.name
                  )}
                  {person.title ? <span className="text-muted-foreground">, {person.title}</span> : null}
                  {person.confidence === "uncertain" ? <span className="text-xs"> (unconfirmed)</span> : null}
                </li>
              ))}
              {inboxes.map((inbox) => (
                <li key={inbox.id} className="text-muted-foreground">
                  {inbox.email} <span className="text-xs">(inbox)</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Find people" className="space-y-1.5">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Find people on LinkedIn</h3>
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {target.peopleSearches.map((search) => (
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
        </section>
      </div>

      {adding ? (
        <SavePerson
          employer={target.employer}
          onSaved={async () => {
            setAdding(false);
            await onSaved();
          }}
        />
      ) : null}
    </li>
  );
}

function SavePerson({ employer, onSaved }: { employer: string; onSaved: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [profileUrl, setProfileUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await request("/api/contacts", { employer, name, title, profileUrl });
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

function formatDate(value: number) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

async function request<T = unknown>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(
    url,
    body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}
