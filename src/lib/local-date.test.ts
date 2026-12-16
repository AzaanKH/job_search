import { afterEach, describe, expect, it } from "vitest";
import { localCalendarDate, queueTimezone } from "./local-date";

const PACIFIC = "America/Los_Angeles";

describe("calendar dates for the terminal", () => {
  const original = process.env.QUEUE_TIMEZONE;
  afterEach(() => {
    if (original === undefined) delete process.env.QUEUE_TIMEZONE;
    else process.env.QUEUE_TIMEZONE = original;
  });

  it("keeps a late-evening deadline on its own day", () => {
    // 11:59 PM Pacific on December 8 is already December 9 in UTC.
    const lateDeadline = Date.parse("2026-12-09T07:59:00Z");
    expect(localCalendarDate(lateDeadline, PACIFIC)).toBe("2026-12-08");
    expect(localCalendarDate(String(lateDeadline), PACIFIC)).toBe("2026-12-08");
    expect(localCalendarDate("2026-12-09T03:00:00Z", PACIFIC)).toBe("2026-12-08");
    // A sync at 5 PM Pacific did not run "tomorrow".
    expect(localCalendarDate(Date.parse("2026-12-15T01:00:00Z"), PACIFIC)).toBe("2026-12-14");
  });

  it("leaves date-only strings and unreadable values as they are", () => {
    expect(localCalendarDate("2026-12-08", PACIFIC)).toBe("2026-12-08");
    expect(localCalendarDate("2026-12-08", "Asia/Tokyo")).toBe("2026-12-08");
    expect(localCalendarDate("soon", PACIFIC)).toBe("soon");
    expect(localCalendarDate(null, PACIFIC)).toBeUndefined();
    expect(localCalendarDate("", PACIFIC)).toBeUndefined();
  });

  it("uses the queue's time zone setting", () => {
    process.env.QUEUE_TIMEZONE = "Asia/Tokyo";
    expect(queueTimezone()).toBe("Asia/Tokyo");
    expect(localCalendarDate(Date.parse("2026-12-08T20:00:00Z"))).toBe("2026-12-09");
    delete process.env.QUEUE_TIMEZONE;
    expect(queueTimezone()).toBe(PACIFIC);
  });
});
