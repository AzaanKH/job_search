import { beforeAll, describe, expect, it } from "vitest";
import { applicationChannelLabel, parseApplicationChannel } from "./application-channels";

describe("application channels", () => {
  it("accepts known channels, leaves absent ones unrecorded, and refuses the rest", () => {
    expect(parseApplicationChannel("referral")).toBe("referral");
    expect(parseApplicationChannel(undefined)).toBeUndefined();
    expect(parseApplicationChannel("")).toBeUndefined();
    expect(() => parseApplicationChannel("carrier pigeon")).toThrow(/applicationChannel must be one of/);
    expect(applicationChannelLabel("simplify")).toBe("Simplify autofill");
    expect(applicationChannelLabel("legacy_value")).toBe("legacy value");
  });

  let store: typeof import("./job-store");
  let applications: typeof import("./applications");

  // Opening the database runs every migration; keep that out of the test's time limit.
  beforeAll(async () => {
    store = await import("./job-store");
    applications = await import("./applications");
    store.listCompanies();
  });

  it("records the channel at submission, fills in a missing one, and never overwrites", () => {
    const { listApplications, setApplicationChannel } = applications;
    const { id } = store.upsertCompany({
      company: "Quillfield",
      careersUrl: "https://jobs.lever.co/quillfield",
      atsType: "lever",
      sourceCompanyKey: "quillfield",
      priority: 1,
    });
    const company = store.getCompanyForSync(id)!;
    const job = (externalJobId: string) => ({
      externalJobId,
      title: `Software Engineer ${externalJobId}`,
      location: "Seattle, WA",
      url: `https://jobs.lever.co/quillfield/${externalJobId}`,
      score: 30,
      scoreReasons: ["Early-career level"],
    });
    store.storeCompanyJobs(company, [job("a"), job("b")], 1_000, { feedComplete: true });
    const jobs = store.listJobs({ status: "new", limit: 10, offset: 0 }).jobs.filter((entry) => entry.company === "Quillfield");
    const [first, second] = jobs;

    store.setJobStatus(first._id, "applied", { applicationChannel: "simplify" });
    store.setJobStatus(second._id, "applied");
    const byTitle = () => new Map(listApplications().map((application) => [application.title, application]));

    expect(byTitle().get(first.title)?.applicationChannel).toBe("simplify");
    const unrecorded = byTitle().get(second.title)!;
    expect(unrecorded.applicationChannel).toBeUndefined();

    setApplicationChannel(unrecorded.id, "referral");
    expect(byTitle().get(second.title)?.applicationChannel).toBe("referral");
    expect(() => setApplicationChannel(unrecorded.id, "employer_site")).toThrow(/already records/);
  });
});
