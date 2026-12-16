// Reads application-related mail over IMAP. The mailbox is opened read-only:
// nothing is marked read, moved, labelled, or deleted. Only messages that a
// narrow search returns are fetched, and their text is handed to
// mail-outcomes in memory; it is never written to disk.

import { ImapFlow, type MessageStructureObject } from "imapflow";
import { getDb } from "@/lib/db";
import { htmlToText } from "@/lib/html-text";
import { localCalendarDate } from "@/lib/local-date";
import { recordMailAlerts } from "@/lib/mail-alerts";
import { isUnloggedApplicationMail, recordUnloggedApplications } from "@/lib/mail-unlogged";
import {
  loadMailApplications,
  mailCheckStart,
  markMailChecked,
  processMailMessages,
  type MailMessage,
  type MailReport,
} from "@/lib/mail-outcomes";

export type MailConfig = { user: string; password: string; host: string; port: number };

/** Enough of a message to classify it; rejections state their decision early. */
const MAX_BODY_BYTES = 12_000;
/** Messages read per check; a larger backlog continues on the next check. */
const MAX_MESSAGES = 2000;
/** How far back a first check reads when no application is logged yet. */
const FIRST_CHECK_LOOKBACK_MS = 30 * 86_400_000;

/** `truncated`: the search found more than one check reads; these are the oldest. */
export type FetchedMail = MailMessage[] & { truncated?: boolean };
/** Bodies are fetched this many messages per request; one request each took seconds. */
const BODY_BATCH = 100;

// Gmail search syntax, sent as X-GM-RAW. Sent mail and chats are excluded.
const GMAIL_QUERY =
  '-in:sent -in:chats -category:promotions -category:social {application applying applied candidacy interview assessment "next steps" recruiting}';

/** Settings from the environment, or null when mail checking is not set up. */
export function mailConfigFromEnv(env: Record<string, string | undefined> = process.env): MailConfig | null {
  const user = env.GMAIL_USER?.trim();
  // Google shows app passwords in groups of four separated by spaces.
  const password = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !password) return null;
  const port = Number(env.MAIL_IMAP_PORT?.trim() || 993);
  return { user, password, host: env.MAIL_IMAP_HOST?.trim() || "imap.gmail.com", port: Number.isInteger(port) ? port : 993 };
}

export type TextPart = { part: string; html: boolean; encoding: string; charset: string };

/** The text part to read: plain text when the message has one, otherwise HTML. */
export function findTextPart(structure: MessageStructureObject | undefined): TextPart | null {
  if (!structure) return null;
  const parts: Array<TextPart & { type: string }> = [];
  const walk = (node: MessageStructureObject) => {
    if (node.disposition?.toLowerCase() === "attachment") return;
    if (node.childNodes?.length) node.childNodes.forEach(walk);
    else {
      const type = node.type.toLowerCase();
      parts.push({
        part: node.part ?? "1",
        type,
        html: type === "text/html",
        encoding: node.encoding?.toLowerCase() ?? "7bit",
        charset: node.parameters?.charset ?? "utf-8",
      });
    }
  };
  walk(structure);
  const found = parts.find((part) => part.type === "text/plain") ?? parts.find((part) => part.type === "text/html");
  if (!found) return null;
  const { part, html, encoding, charset } = found;
  return { part, html, encoding, charset };
}

/**
 * Raw part bytes as text. A batched fetch returns the part still encoded, and
 * it may be cut off mid-way at the byte limit, so decoding is lenient.
 */
export function decodeBodyPart(raw: Buffer, encoding: string, charset: string): string {
  let bytes = raw;
  if (encoding === "base64") {
    bytes = Buffer.from(raw.toString("latin1").replace(/[^A-Za-z0-9+/]/g, ""), "base64");
  } else if (encoding === "quoted-printable") {
    const text = raw.toString("latin1").replace(/=\r?\n/g, "");
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const hex = text[i] === "=" ? text.slice(i + 1, i + 3) : "";
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        i += 2;
      } else out.push(text.charCodeAt(i) & 0xff);
    }
    bytes = Buffer.from(out);
  }
  try {
    return new TextDecoder(charset.trim().toLowerCase()).decode(bytes);
  } catch {
    // An unknown charset label; most mail is UTF-8 or ASCII anyway.
    return bytes.toString("utf8");
  }
}

export async function fetchApplicationMail(config: MailConfig, since: Date): Promise<FetchedMail> {
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: true,
    auth: { user: config.user, pass: config.password },
    logger: false,
  });
  try {
    await client.connect();
  } catch (error) {
    // The library reports a refused sign-in as a bare "Command failed".
    const failure = error as Error & { authenticationFailed?: boolean; responseText?: string };
    throw new Error(
      failure.authenticationFailed
        ? "The mail server refused the sign-in. Check GMAIL_USER, and that GMAIL_APP_PASSWORD is an app password, not your account password."
        : `Could not connect to ${config.host}: ${failure.responseText ?? failure.message}`
    );
  }
  try {
    // Gmail's "All Mail" also holds archived replies; its name is localized,
    // so it is found by its special-use flag.
    const folders = await client.list();
    const folder = folders.find((entry) => entry.specialUse === "\\All")?.path ?? "INBOX";
    const gmail = /gmail|googlemail/i.test(config.host);
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const found = await client.search(gmail ? { since, gmraw: GMAIL_QUERY } : { since }, { uid: true });
      // Oldest first, so a backlog is read in order across checks.
      const uids = (found || []).slice(0, MAX_MESSAGES);
      if (uids.length === 0) return [];

      // Headers first, to learn which part of each message holds its text.
      const headers = await client.fetchAll(uids, { envelope: true, bodyStructure: true, internalDate: true }, { uid: true });
      const textParts = new Map(headers.map((header) => [header.uid, findTextPart(header.bodyStructure)]));

      // Then the text parts in batches, grouped by part number, since one
      // FETCH names the same part for every message in it.
      const byPart = new Map<string, number[]>();
      for (const [uid, textPart] of textParts) {
        if (textPart) byPart.set(textPart.part, [...(byPart.get(textPart.part) ?? []), uid]);
      }
      const bodies = new Map<number, string>();
      for (const [part, partUids] of byPart) {
        for (let index = 0; index < partUids.length; index += BODY_BATCH) {
          const batch = partUids.slice(index, index + BODY_BATCH);
          const rows = await client.fetchAll(batch, { bodyParts: [{ key: part, maxLength: MAX_BODY_BYTES }] }, { uid: true });
          for (const row of rows) {
            const textPart = textParts.get(row.uid);
            const raw = row.bodyParts?.get(part);
            if (!textPart || !raw) continue;
            const decoded = decodeBodyPart(raw, textPart.encoding, textPart.charset);
            bodies.set(row.uid, textPart.html ? htmlToText(decoded) : decoded);
          }
        }
      }

      const messages: FetchedMail = [];
      messages.truncated = (found || []).length > MAX_MESSAGES;
      for (const header of headers) {
        const envelope = header.envelope;
        const messageId = envelope?.messageId?.trim();
        if (!envelope || !messageId) continue;
        const sender = envelope.from?.[0];
        const received = header.internalDate ?? envelope.date;
        const date = received ? new Date(received).getTime() : Number.NaN;
        if (!Number.isFinite(date)) continue;
        const text = bodies.get(header.uid) ?? "";
        messages.push({
          messageId,
          fromName: sender?.name ?? "",
          fromAddress: sender?.address ?? "",
          subject: envelope.subject ?? "",
          text,
          date,
        });
      }
      return messages;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export type MailCheckResult = MailReport & {
  since: string;
  dryRun: boolean;
  alerts: ReturnType<typeof recordMailAlerts>;
  /** Applications the mail shows that were never logged, offered on Applications. */
  unlogged: ReturnType<typeof recordUnloggedApplications>;
};

/**
 * One pass over the mailbox: read replies since the last check and record
 * what they show. A dry run writes nothing and does not move the marker.
 */
export async function checkMailForOutcomes(
  options: { dryRun?: boolean; since?: Date; config?: MailConfig; fetchMail?: typeof fetchApplicationMail } = {}
): Promise<MailCheckResult> {
  const config = options.config ?? mailConfigFromEnv();
  if (!config) throw new Error("Mail checking is not set up: add GMAIL_USER and GMAIL_APP_PASSWORD to .env.local");
  // Alerts and never-logged applications need no logged application to start from.
  const since = new Date(options.since?.getTime() ?? mailCheckStart() ?? Date.now() - FIRST_CHECK_LOOKBACK_MS);
  const startedAt = Date.now();
  const messages = await (options.fetchMail ?? fetchApplicationMail)(config, since);
  const alerts = recordMailAlerts(messages, { dryRun: options.dryRun, selfAddress: config.user, applications: loadMailApplications() });
  // One routing decision, applied in one transaction: mail about an
  // application never logged goes to that list alone, never also to outcomes.
  const { report, unlogged } = getDb().transaction(() => ({
    report: processMailMessages(messages, { dryRun: options.dryRun, skip: isUnloggedApplicationMail }),
    unlogged: recordUnloggedApplications(messages, { dryRun: options.dryRun }),
  }))();
  // A backlog stops at the newest message read, so the next check picks up the rest.
  const checkpoint = messages.truncated ? Math.max(...messages.map((message) => message.date)) : startedAt;
  // A backlog with no readable message keeps the previous checkpoint.
  if (!options.dryRun && Number.isFinite(checkpoint)) markMailChecked(checkpoint);
  return { ...report, since: localCalendarDate(since.getTime()) ?? "", dryRun: !!options.dryRun, alerts, unlogged };
}
