import { describe, expect, it } from "vitest";
import { formatPostingDate, postingDateLabels } from "./posting-dates";

describe("posting dates", () => {
  const firstSeenAt = Date.parse("2026-10-05T18:00:00Z");

  it("labels posted, updated, and first-seen dates", () => {
    expect(
      postingDateLabels({ postedAt: "2026-09-03T13:30:34-04:00", updatedAt: "2026-10-21T14:53:01-04:00", firstSeenAt })
    ).toEqual(["Posted Sep 3, 2026", "Updated Oct 21, 2026", "First seen Oct 5, 2026"]);
  });

  it("drops dates that repeat the posted day", () => {
    expect(postingDateLabels({ postedAt: "2026-10-05T12:00:00Z", updatedAt: "2026-10-05T15:00:00Z", firstSeenAt })).toEqual([
      "Posted Oct 5, 2026",
    ]);
  });

  it("falls back to first seen when the board reports nothing usable", () => {
    expect(postingDateLabels({ postedAt: "Posted 20 Days Ago", firstSeenAt })).toEqual(["First seen Oct 5, 2026"]);
    expect(formatPostingDate(undefined)).toBeUndefined();
  });
});
