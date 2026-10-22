import { describe, expect, it } from "vitest";
import { findDates, findMetrics, findTechnologies } from "./tech-terms";

describe("technology, metric, and date detection", () => {
  it("numbers every month correctly", () => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    months.forEach((month, index) => {
      expect(findDates(`${month} 2024`)).toEqual([`2024-${String(index + 1).padStart(2, "0")}`]);
    });
    expect(findDates("Sept 2024 - present")).toEqual(["2024-09"]);
    expect(findDates("October 2024 to 2025")).toEqual(["2024-10", "2025"]);
  });

  it("avoids ordinary-word false positives", () => {
    expect(findTechnologies("Summer and Spring 2027 internships; we go live soon; the rest of the team")).toEqual([]);
    expect(findTechnologies("Built REST APIs in Go on AKS with Postgres")).toEqual(
      expect.arrayContaining(["REST", "Go", "Kubernetes", "PostgreSQL"])
    );
    expect(findTechnologies("Designed C#/.NET services")).toEqual(expect.arrayContaining(["C#", ".NET"]));
  });

  it("normalizes metrics", () => {
    expect(findMetrics("Cut latency 40 percent, from 5.1s to 1.2s (4.2x), for 10,000+ records and 24 students")).toEqual(
      expect.arrayContaining(["40%", "5.1s", "1.2s", "4.2x", "10000+", "24students"])
    );
  });
});
