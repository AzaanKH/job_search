"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

// Mark applied, Dismiss, and Defer take effect on screen at once and offer
// Undo instead of asking for confirmation. The request is only sent when the
// undo window closes: marking a role applied records an application and its
// submitted event, which a later status change would not take back. The
// window is the toast's own lifetime (it pauses while hovered), so Undo works
// for as long as it is on screen. Leaving the page sends anything waiting.

export const UNDO_WINDOW_MS = 6000;
/** Matches the row's exit animation (duration-150). */
const EXIT_MS = 150;

type Action = {
  /** Toast title, e.g. "Marked applied". */
  message: string;
  /** Usually the role, so the toast says what was affected. */
  description: string;
  /** Sends the change. Use `keepalive` so it survives leaving the page. */
  commit: () => Promise<void>;
};

type Entry = { commit: Action["commit"]; message: string; toastId: string | number };

export function useUndoableActions(onCommitted: () => Promise<void>) {
  // Exiting rows are still listed while they animate out; hidden ones are not.
  // A saved action stays hidden for good: the server has the change, so the
  // role must not come back from data that is older than the save.
  const [exitingIds, setExitingIds] = useState<ReadonlySet<number>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<number>>(new Set());
  const entries = useRef(new Map<number, Entry>());
  const onCommittedRef = useRef(onCommitted);
  useEffect(() => {
    onCommittedRef.current = onCommitted;
  }, [onCommitted]);

  const release = useCallback((id: number) => {
    setExitingIds((current) => without(current, id));
    setHiddenIds((current) => without(current, id));
  }, []);

  const commitNow = useCallback(
    async (id: number) => {
      const entry = entries.current.get(id);
      if (!entry) return;
      entries.current.delete(id);
      try {
        await entry.commit();
      } catch (error) {
        release(id);
        reportFailure(entry.message, error);
        return;
      }
      setExitingIds((current) => without(current, id));
      setHiddenIds((current) => new Set(current).add(id));
      // Refreshes counts and the next roles; the hidden id covers stale data.
      await onCommittedRef.current();
    },
    [release]
  );

  const run = useCallback(
    (id: number, action: Action) => {
      if (entries.current.has(id)) return;
      setExitingIds((current) => new Set(current).add(id));
      setTimeout(() => {
        if (!entries.current.has(id)) return;
        setExitingIds((current) => without(current, id));
        setHiddenIds((current) => new Set(current).add(id));
      }, EXIT_MS);
      const toastId = toast.success(action.message, {
        description: action.description,
        duration: UNDO_WINDOW_MS,
        // Undo closes the toast without onDismiss; timing out or closing it sends.
        onAutoClose: () => void commitNow(id),
        onDismiss: () => void commitNow(id),
        action: {
          label: "Undo",
          onClick: () => {
            if (!entries.current.delete(id)) return;
            release(id);
          },
        },
      });
      entries.current.set(id, { commit: action.commit, message: action.message, toastId });
    },
    [commitNow, release]
  );

  // Send waiting actions when the page is left; their Undo no longer applies.
  useEffect(() => {
    const pending = entries.current;
    const flush = () => {
      const commits = [...pending].map(([id, entry]) => {
        // Remove first so the dismissal below does not send it twice.
        pending.delete(id);
        toast.dismiss(entry.toastId);
        return entry.commit().catch((error: unknown) => {
          // The panel may still be mounted (back/forward cache), so bring the role back.
          release(id);
          reportFailure(entry.message, error);
        });
      });
      // The panel may be gone (tab switch), so the parent's data has to be
      // reloaded or the handled roles return when the tab is shown again.
      if (commits.length > 0) void Promise.all(commits).then(() => onCommittedRef.current());
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [release]);

  return { exitingIds, hiddenIds, run };
}

function reportFailure(message: string, error: unknown) {
  toast.error(`${message} did not save`, {
    description: error instanceof Error ? error.message : "The role is back in your list.",
  });
}

function without(set: ReadonlySet<number>, id: number) {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}
