import { describe, expect, it } from "vitest";
import { peopleSearches, schoolNames, targetKey } from "./targets";

describe("targets", () => {
  it("treats 'The Harbor Labs Company' and 'Harbor Labs' as one employer", () => {
    expect(targetKey("The Harbor Labs Company")).toBe(targetKey("Harbor Labs"));
  });

  it("reads school names from education facts and drops the city", () => {
    expect(
      schoolNames(["Harbor State University Tempe, AZ", "Master of Computer Science Expected 2027", "University of Quillfield Seattle, WA"])
    ).toEqual(["Harbor State University", "University of Quillfield"]);
  });

  it("builds LinkedIn people searches, one per school for alumni", () => {
    const searches = peopleSearches("Harbor Labs", ["Harbor State University"]);
    expect(searches.map((search) => search.label)).toEqual([
      "University recruiters",
      "Technical recruiters",
      "Engineering managers",
      "Harbor State University alumni",
    ]);
    expect(searches.every((search) => search.url.startsWith("https://www.linkedin.com/search/results/people/?keywords="))).toBe(true);
    expect(decodeURIComponent(searches[3].url.split("keywords=")[1])).toBe("Harbor Labs Harbor State University");
  });

  it("stores targets once per employer, summarizes matches and saved people, and removes them", async () => {
    const store = await import("./job-store");
    const targets = await import("./targets");
    const { addUserContact } = await import("./contacts");
    const { id } = store.upsertCompany({
      company: "Pier Systems",
      careersUrl: "https://boards.greenhouse.io/piersystems",
      atsType: "greenhouse",
      sourceCompanyKey: "piersystems",
      priority: 1,
    });
    store.storeCompanyJobs(
      store.getCompanyForSync(id)!,
      [
        {
          externalJobId: "pier-1",
          title: "Software Engineer I",
          location: "Seattle, WA",
          url: "https://boards.greenhouse.io/piersystems/jobs/1",
          score: 30,
          scoreReasons: ["Early-career level"],
        },
      ],
      1_000,
      { feedComplete: true }
    );
    addUserContact({ employer: "Pier Systems", name: "Rowan Vale", title: "University Recruiter", profileUrl: "https://example.com/rowan" });

    targets.addTarget("Pier Systems");
    targets.addTarget("The Pier Systems Company");
    expect(targets.listStoredTargets()).toHaveLength(1);

    const [summary] = targets.listTargets();
    expect(summary.employer).toBe("Pier Systems");
    expect(summary.board).toMatchObject({ company: "Pier Systems", atsType: "greenhouse", active: true });
    expect(summary.activeMatches).toBe(1);
    expect(summary.topMatches[0]?.title).toBe("Software Engineer I");
    expect(summary.contacts.map((contact) => contact.name)).toEqual(["Rowan Vale"]);
    expect(summary.applications.total).toBe(0);

    targets.removeTarget("pier systems");
    expect(targets.listTargets()).toEqual([]);
  });
});
