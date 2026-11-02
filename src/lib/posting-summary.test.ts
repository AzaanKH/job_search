import { describe, expect, it } from "vitest";
import { summarizePosting } from "./posting-summary";

describe("posting summary", () => {
  it("reads sections from a posting with line breaks", () => {
    const summary = summarizePosting(
      [
        "About the Team",
        "We build payments infrastructure.",
        "What You'll Do",
        "- Build backend services in Go",
        "- Own on-call for your services",
        "Basic Qualifications",
        "• Bachelor's degree in Computer Science",
        "• Experience with Python or Java",
        "Preferred Qualifications",
        "• Kubernetes experience",
        "Benefits",
        "• Health insurance",
      ].join("\n")
    );

    expect(summary.sections).toEqual([
      { kind: "responsibilities", items: ["Build backend services in Go", "Own on-call for your services"] },
      { kind: "requirements", items: ["Bachelor's degree in Computer Science", "Experience with Python or Java"] },
      { kind: "preferred", items: ["Kubernetes experience"] },
    ]);
  });

  it("reads inline headings from flattened text and splits sentences", () => {
    const summary = summarizePosting(
      "Fictional Robotics builds warehouse robots and is hiring new graduates for its fleet software team in Bellevue. " +
        "You Will: Design fleet scheduling services. Debug production incidents with the on-call team. Write tests for every change you make to the planner. " +
        "Qualifications: A bachelor's degree in computer science or a related field. Experience with C++ or Rust. " +
        "Benefits: Medical, dental, and vision."
    );

    expect(summary.sections.map((section) => section.kind)).toEqual(["responsibilities", "requirements"]);
    expect(summary.sections[0].items).toEqual([
      "Design fleet scheduling services.",
      "Debug production incidents with the on-call team.",
      "Write tests for every change you make to the planner.",
    ]);
    expect(summary.sections[1].items).toHaveLength(2);
  });

  it("does not treat prose as a heading", () => {
    const summary = summarizePosting(
      "As an engineer you will contribute to the foundational pieces of our system and you will collaborate with hardware teams."
    );
    expect(summary.sections).toEqual([]);
  });

  it("finds pay ranges and ignores company figures", () => {
    expect(summarizePosting("We raised $15 - $250 million. Pay: $69,900 - $111,700 per year.").compensation).toBe(
      "$69,900 - $111,700 per year"
    );
    expect(summarizePosting("The hourly rate is $45 to $55/hour.").compensation).toBe("$45 to $55/hour");
    expect(summarizePosting("Base salary $120k–$150k").compensation).toBe("$120k–$150k");
    expect(summarizePosting("Salary range: $120000 - $150000 a year.").compensation).toBe("$120000 - $150000 a year");
    expect(summarizePosting("No pay listed.").compensation).toBeUndefined();
  });

  it("detects workplace from the location first, then the text", () => {
    expect(summarizePosting("", "Remote - US").workplace).toBe("Remote");
    expect(summarizePosting("This is a hybrid role, 3 days in office.", "Seattle, WA").workplace).toBe("Hybrid");
    expect(summarizePosting("Minimum 4 days per week onsite in our Seattle office.", "Seattle, WA").workplace).toBe("On-site");
    expect(summarizePosting("We run hybrid cloud infrastructure.", "Seattle, WA").workplace).toBeUndefined();
  });
});
