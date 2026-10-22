import { describe, expect, it } from "vitest";
import { parseEntryHeading, proposeEvidenceFromJobbieFacts } from "./evidence-bank";

describe("evidence parsing", () => {
  it("parses role headings with right-aligned dates", () => {
    expect(
      parseEntryHeading("Software Engineer Intern (Contractor) | Microsoft | Redmond, WA  Oct 2024 - Jan 2025", "experience")
    ).toMatchObject({
      title: "Software Engineer Intern (Contractor)",
      employer: "Microsoft",
      location: "Redmond, WA",
      startDate: "2024-10",
      endDate: "2025-01",
    });
    expect(parseEntryHeading("Backend Engineer | Acme  Jun 2025 - Present", "experience")).toMatchObject({
      employer: "Acme",
      endDate: "present",
    });
    expect(parseEntryHeading("Northfield College | B.S. Computer Science | Portland, OR  May 2022", "education")).toMatchObject({
      institution: "Northfield College",
      degree: "B.S. Computer Science",
      endDate: "2022-05",
    });
  });

  it("flags Jobbie facts whose excerpt is not in the reviewed text", () => {
    const text = "Jordan Lee\nSKILLS\nGo, Python\nEXPERIENCE\n- Built REST APIs in Go";
    const proposals = proposeEvidenceFromJobbieFacts(
      7,
      text,
      {
        facts: [
          { type: "skill", value: "Python", source: { section: "Skills", excerpt: "Python" } },
          { type: "highlight", value: "Led a team of 12", source: { section: "Experience", excerpt: "Led a team of 12" } },
          { type: "skill", value: "Go", source: { excerpt: "Go" } },
          { type: "unknown", value: "ignored" },
        ],
      },
      new Set(["go"])
    );
    expect(proposals.map((proposal) => [proposal.statement, proposal.fields.excerptVerified, proposal.origin])).toEqual([
      ["Python", true, "jobbie"],
      ["Led a team of 12", false, "jobbie"],
    ]);
  });
});
