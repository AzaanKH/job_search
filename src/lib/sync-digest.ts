// After a sync, reports the matches that are new since the last report so
// the scheduled task can raise a desktop notification. The marker lives in
// `app_metadata`; nothing here changes a role's state.

import { spawn } from "node:child_process";
import path from "node:path";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { listActiveRecommendations } from "@/lib/job-store";
import { LOCATION_AREAS, type LocationArea } from "@/lib/location-area";
import { DEFAULT_MATCH_AGE_DAYS } from "@/lib/posting-dates";

const MARKER_KEY = "notify:last_digest_at";

export type SyncDigest = {
  area: LocationArea;
  /** Null on the first run: the marker is set and nothing is reported. */
  since: number | null;
  roles: Array<{ title: string; employer: string; location: string }>;
};

/** `SYNC_NOTIFY_AREA`: seattle, washington (default), all, or off. */
export function digestAreaFromEnv(value = process.env.SYNC_NOTIFY_AREA): LocationArea | null {
  const area = (value ?? "").trim().toLowerCase() || "washington";
  if (area === "off") return null;
  if (!LOCATION_AREAS.includes(area as LocationArea)) {
    throw new Error("SYNC_NOTIFY_AREA must be seattle, washington, all, or off");
  }
  return area as LocationArea;
}

/**
 * Matches first recommended since the previous digest, then moves the
 * marker. The first call only sets the marker, so an existing backlog is
 * not announced as new.
 */
export function collectSyncDigest(area: LocationArea, now = Date.now(), database: Database.Database = getDb()): SyncDigest {
  const stored = database.prepare("SELECT value FROM app_metadata WHERE key = ?").get(MARKER_KEY) as { value: string } | undefined;
  const since = stored ? Number(stored.value) : null;
  database
    .prepare(
      `INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(MARKER_KEY, String(now), now);
  if (since === null || !Number.isFinite(since)) return { area, since: null, roles: [] };
  // The interval is filtered before ranking and nothing is capped, so new
  // roles ranked below a full page of older ones are still reported.
  const roles = listActiveRecommendations(
    { area, maxAgeDays: DEFAULT_MATCH_AGE_DAYS, firstRecommended: { after: since, through: now }, now },
    database
  ).map((role) => ({ title: role.title, employer: role.employer ?? role.company, location: role.location }));
  return { area, since, roles };
}

export function digestMessage(digest: SyncDigest) {
  const count = digest.roles.length;
  const place = digest.area === "seattle" ? " in the Seattle area" : digest.area === "washington" ? " in Washington" : "";
  const shown = digest.roles.slice(0, 3).map((role) => `${role.title}, ${role.employer}`);
  if (count > shown.length) shown.push(`and ${count - shown.length} more`);
  return { title: `${count} new ${count === 1 ? "match" : "matches"}${place}`, body: shown.join("\n") };
}

/** Raises a Windows toast. Other platforms have no notifier; the digest is still printed by the sync. */
/** `url` is what a click opens; the script defaults to Matches. */
export function showDesktopNotification(message: { title: string; body: string; url?: string }, cwd = process.cwd()) {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(cwd, "scripts", "show-toast.ps1"),
        ...(message.url ? ["-Url", message.url] : []),
      ],
      {
        // Text travels in the environment so it is never parsed as a command.
        env: { ...process.env, JOB_SEARCH_TOAST_TITLE: message.title, JOB_SEARCH_TOAST_BODY: message.body },
        stdio: "ignore",
        windowsHide: true,
      }
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}
