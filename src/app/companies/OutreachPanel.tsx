"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  BadgeCheck,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  MessageSquareReply,
  RefreshCw,
  ScanSearch,
  Send,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PeopleSearchLinks } from "@/components/SavePerson";
import { connectionNote } from "@/lib/connection-note";
import type { PeopleSearch } from "@/lib/targets";
import type { JobContact } from "@/lib/contacts";
import type { OutreachThread } from "@/lib/outreach";

type OutreachData = {
  canonicalJobId: number;
  job: { employer: string; title: string };
  contacts: JobContact[];
  threads: OutreachThread[];
  applicationId?: number;
  peopleSearches: PeopleSearch[];
};

/** Contacts and outreach drafts for one role, shown beside it in the queue. */
export default function OutreachPanel({ canonicalJobId }: { canonicalJobId: number }) {
  const [data, setData] = useState<OutreachData | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await request<OutreachData>(`/api/contacts?canonicalJobId=${canonicalJobId}`));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to load contacts");
    }
  }, [canonicalJobId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await action();
      if (success) toast.success(success);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  const scanPosting = () =>
    run(async () => {
      const result = await request<{ created: number; seen: number }>("/api/contacts/discover", {
        method: "POST",
        body: JSON.stringify({ canonicalJobId }),
      });
      toast.info(result.created || result.seen ? `${result.created} new, ${result.seen} already known` : "No contacts named in the posting");
    });

  const scanPage = () => {
    const url = window.prompt(`URL of a ${data?.job.employer ?? "employer"} team or recruiting page`);
    if (!url?.trim()) return;
    void run(async () => {
      const result = await request<{ found: number; created: number }>("/api/contacts/discover", {
        method: "POST",
        body: JSON.stringify({ url, employer: data?.job.employer, canonicalJobId }),
      });
      toast.info(`${result.found} recruiting contacts on the page, ${result.created} new`);
    });
  };

  if (!data) {
    return (
      <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading contacts…
      </div>
    );
  }

  const threadByContact = new Map(data.threads.map((thread) => [thread.contact.id, thread]));

  return (
    <div className="space-y-4 rounded-md border bg-muted/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          Contacts at {data.job.employer}
          {data.applicationId ? <span className="ml-2 text-xs text-muted-foreground">tracked with application #{data.applicationId}</span> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void scanPosting()}>
            <ScanSearch className="h-4 w-4" /> Scan posting
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={scanPage}>
            <Globe className="h-4 w-4" /> Scan team page
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setShowAdd((value) => !value)}>
            <UserPlus className="h-4 w-4" /> Add
          </Button>
        </div>
      </div>

      <div className="space-y-1.5 text-sm">
        <p className="text-muted-foreground">
          Find someone on LinkedIn, then use Add to save them with their profile link. Alumni and engineers can refer you.
        </p>
        <PeopleSearchLinks searches={data.peopleSearches} />
      </div>

      {showAdd ? (
        <AddContactForm
          busy={busy}
          onSubmit={(input) =>
            run(async () => {
              await request("/api/contacts", { method: "POST", body: JSON.stringify({ ...input, canonicalJobId }) });
              setShowAdd(false);
            }, "Contact added")
          }
        />
      ) : null}

      {data.contacts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nobody saved yet. You can also scan the posting for a named recruiter, or scan an employer team page.
        </p>
      ) : (
        <ul className="space-y-3">
          {data.contacts.map((contact) => (
            <li key={contact.id} className="rounded-md border bg-background p-3">
              <ContactRow
                contact={contact}
                note={
                  contact.name
                    ? connectionNote({
                        name: contact.name,
                        relevance: contact.relevance,
                        title: data.job.title,
                        employer: data.job.employer,
                        applied: Boolean(data.applicationId),
                      })
                    : undefined
                }
                busy={busy}
                onConfirm={() =>
                  run(() => request(`/api/contacts/${contact.id}`, { method: "PATCH", body: JSON.stringify({ confidence: "confirmed" }) }), "Marked as confirmed")
                }
                onArchive={() =>
                  run(() => request(`/api/contacts/${contact.id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) }), "Contact archived")
                }
                onRecheck={() =>
                  run(async () => {
                    const result = await request<{ result: string; reason?: string }>(`/api/contacts/${contact.id}`, {
                      method: "POST",
                      body: JSON.stringify({ action: "recheck" }),
                    });
                    toast.info(`Recheck: ${result.result}${result.reason ? ` (${result.reason})` : ""}`);
                  })
                }
                onDraft={
                  threadByContact.has(contact.id)
                    ? undefined
                    : () =>
                        run(
                          () => request("/api/outreach", { method: "POST", body: JSON.stringify({ contactId: contact.id, canonicalJobId }) }),
                          "Draft created"
                        )
                }
              />
              {threadByContact.has(contact.id) ? (
                <ThreadView thread={threadByContact.get(contact.id)!} busy={busy} run={run} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ContactRow({
  contact,
  note,
  busy,
  onConfirm,
  onArchive,
  onRecheck,
  onDraft,
}: {
  contact: JobContact;
  /** Short enough for a LinkedIn connection request. */
  note?: string;
  busy: boolean;
  onConfirm: () => void;
  onArchive: () => void;
  onRecheck: () => void;
  onDraft?: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{contact.name ?? contact.email}</span>
          {contact.title ? <span className="text-muted-foreground">{contact.title}</span> : null}
          <Badge variant="secondary">{contact.relevance.replace("_", " ")}</Badge>
          {contact.roleMatch === "named_in_posting" ? <Badge variant="outline">named in posting</Badge> : null}
          {contact.roleMatch === "added_for_role" ? <Badge variant="outline">added for this role</Badge> : null}
          {contact.uncertain ? (
            <Badge variant="destructive" title={contact.matchNote ?? "Not named in this role's posting"}>
              uncertain match
            </Badge>
          ) : null}
        </div>
        {contact.name && contact.email ? <div className="text-xs text-muted-foreground">{contact.email}</div> : null}
        <div className="mt-1 text-xs text-muted-foreground">
          <span className="italic">&ldquo;{contact.sourceExcerpt}&rdquo;</span>
          {" · "}
          {contact.sourceUrl ? (
            <a href={contact.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:underline">
              {contact.sourceKind.replace("_", " ")} <ExternalLink className="h-3 w-3" />
            </a>
          ) : (
            contact.sourceKind
          )}
          {" · verified "}
          {new Date(contact.verifiedAt).toLocaleDateString()}
          {contact.matchNote ? ` · ${contact.matchNote}` : ""}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1">
        {onDraft ? (
          <Button size="sm" disabled={busy} onClick={onDraft}>
            <Mail className="h-4 w-4" /> Draft
          </Button>
        ) : null}
        {note ? (
          <Button
            size="sm"
            variant="outline"
            title={note}
            onClick={() =>
              void navigator.clipboard
                .writeText(note)
                .then(() => toast.success("Connection note copied", { description: note }))
                .catch(() => toast.error("Could not copy the note"))
            }
          >
            <Copy className="h-4 w-4" /> Connection note
          </Button>
        ) : null}
        {contact.confidence === "uncertain" ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onConfirm} title="I checked this person is relevant">
            <BadgeCheck className="h-4 w-4" />
          </Button>
        ) : null}
        {contact.sourceUrl ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRecheck} title="Recheck the source">
            <RefreshCw className="h-4 w-4" />
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onArchive} title="Archive">
          <Archive className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function ThreadView({
  thread,
  busy,
  run,
}: {
  thread: OutreachThread;
  busy: boolean;
  run: (action: () => Promise<unknown>, success?: string) => Promise<void>;
}) {
  const latest = thread.messages.at(-1);
  const [subject, setSubject] = useState(latest?.subject ?? "");
  const [body, setBody] = useState(latest?.body ?? "");
  const [showHistory, setShowHistory] = useState(false);
  const [syncedId, setSyncedId] = useState(latest?.id);
  // Reset the editor when a new version arrives.
  if (latest && latest.id !== syncedId) {
    setSyncedId(latest.id);
    setSubject(latest.subject);
    setBody(latest.body);
  }
  const post = (payload: Record<string, unknown>, success: string) =>
    run(() => request(`/api/outreach/${thread.id}`, { method: "POST", body: JSON.stringify(payload) }), success);
  const isDraft = latest?.status === "draft";
  const dirty = latest ? subject !== latest.subject || body !== latest.body : false;

  return (
    <div className="mt-3 space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge variant="outline">{thread.status}</Badge>
        {thread.followUpAt ? (
          <Badge variant={thread.followUpDue ? "destructive" : "secondary"}>
            follow up {new Date(thread.followUpAt).toLocaleDateString()}
          </Badge>
        ) : null}
        {thread.application ? <Badge variant="secondary">application {thread.application.latestEvent ?? "submitted"}</Badge> : null}
        {thread.events.map((event) => (
          <span key={event.id} className="text-muted-foreground">
            {event.eventType.replace("_", " ")} {new Date(event.occurredAt).toLocaleDateString()}
            {event.notes ? ` (${event.notes})` : ""}
          </span>
        ))}
      </div>

      {latest ? (
        <>
          <Input value={subject} onChange={(event) => setSubject(event.target.value)} disabled={!isDraft} aria-label="Subject" />
          <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={12} disabled={!isDraft} className="font-mono text-xs" />
          <ValidationSummary message={latest} />
        </>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {isDraft && dirty ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void post({ action: "edit", subject, body }, "Saved as a new version")}>
            Save edit
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void post({ action: "regenerate", purpose: thread.lastSentAt ? "follow_up" : "initial" }, "New draft generated")}
        >
          <RefreshCw className="h-4 w-4" /> {thread.lastSentAt ? "Draft follow-up" : "Regenerate"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`).then(() => toast.success("Copied"))}
        >
          <Copy className="h-4 w-4" /> Copy
        </Button>
        {isDraft && !dirty ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              const issues = latest?.validation.issueCount ?? 0;
              if (issues && !window.confirm(`This draft has ${issues} unsupported claim(s). Mark it sent anyway?`)) return;
              void post({ action: "sent", acknowledgeIssues: issues > 0 }, "Marked sent; follow-up scheduled");
            }}
          >
            <Send className="h-4 w-4" /> Mark sent
          </Button>
        ) : null}
        {thread.lastSentAt && thread.status === "sent" ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                const notes = window.prompt("Reply notes (optional)") ?? undefined;
                void post({ action: "reply", notes }, "Reply recorded");
              }}
            >
              <MessageSquareReply className="h-4 w-4" /> Got reply
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void post({ action: "no_response" }, "Closed with no response")}>
              No response
            </Button>
          </>
        ) : null}
        {thread.messages.length > 1 ? (
          <Button size="sm" variant="ghost" onClick={() => setShowHistory((value) => !value)}>
            History ({thread.messages.length})
          </Button>
        ) : null}
      </div>

      {showHistory ? (
        <ol className="space-y-2 text-xs">
          {thread.messages
            .slice()
            .reverse()
            .map((message) => (
              <li key={message.id} className="rounded border p-2">
                <div className="mb-1 text-muted-foreground">
                  v{message.version} · {message.origin} · {message.status}
                  {message.sentAt ? ` ${new Date(message.sentAt).toLocaleDateString()}` : ""} ·{" "}
                  {message.validation.issueCount ? `${message.validation.issueCount} issue(s)` : "consistent"}
                </div>
                <pre className="whitespace-pre-wrap font-mono">{message.body}</pre>
              </li>
            ))}
        </ol>
      ) : null}
    </div>
  );
}

function ValidationSummary({ message }: { message: OutreachThread["messages"][number] }) {
  const cited = message.claims.filter((claim) => claim.citations.length > 0).length;
  return (
    <div className="text-xs">
      {message.validation.issueCount === 0 ? (
        <span className="text-muted-foreground">
          {cited} claim(s) about you, each citing approved evidence. {message.validation.disclaimer}
        </span>
      ) : (
        <ul className="space-y-0.5 text-destructive">
          {message.validation.issues.map((issue, index) => (
            <li key={index}>{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddContactForm({
  busy,
  onSubmit,
}: {
  busy: boolean;
  onSubmit: (input: Record<string, string>) => Promise<void>;
}) {
  const [fields, setFields] = useState({ name: "", title: "", email: "", profileUrl: "", sourceUrl: "", note: "" });
  const set = (key: keyof typeof fields) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setFields((current) => ({ ...current, [key]: event.target.value }));
  return (
    <form
      className="grid gap-2 rounded-md border bg-background p-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(fields);
      }}
    >
      <Input placeholder="Name" value={fields.name} onChange={set("name")} />
      <Input placeholder="Title (e.g. Technical Recruiter)" value={fields.title} onChange={set("title")} />
      <Input placeholder="Email" value={fields.email} onChange={set("email")} />
      <Input placeholder="Profile URL" value={fields.profileUrl} onChange={set("profileUrl")} />
      <Input placeholder="Source URL (where you found them)" value={fields.sourceUrl} onChange={set("sourceUrl")} />
      <Input placeholder="Or a note on the source (e.g. met at career fair)" value={fields.note} onChange={set("note")} />
      <div className="sm:col-span-2">
        <Button size="sm" type="submit" disabled={busy}>
          Add contact
        </Button>
      </div>
    </form>
  );
}

async function request<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed");
  return data as T;
}
