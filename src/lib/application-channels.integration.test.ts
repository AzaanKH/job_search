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

  it("fills every missing channel at once, leaves recorded ones, and undoes only its own change", () => {
    const { clearApplicationChannels, fillMissingChannels, listApplications } = applications;
    const { id } = store.upsertCompany({
      company: "Larkmere",
      careersUrl: "https://jobs.lever.co/larkmere",
      atsType: "lever",
      sourceCompanyKey: "larkmere",
      priority: 1,
    });
    store.storeCompanyJobs(
      store.getCompanyForSync(id)!,
      ["Billing", "Search", "Maps"].map((team) => ({
        externalJobId: team,
        title: `Software Engineer, ${team}`,
        location: "Seattle, WA",
        url: `https://jobs.lever.co/larkmere/${team}`,
        score: 30,
        scoreReasons: ["Early-career level"],
      })),
      1_000,
      { feedComplete: true }
    );
    const jobs = store.listJobs({ status: "new", limit: 20, offset: 0 }).jobs.filter((entry) => entry.company === "Larkmere");
    store.setJobStatus(jobs[0]._id, "applied", { applicationChannel: "referral" });
    store.setJobStatus(jobs[1]._id, "applied");
    store.setJobStatus(jobs[2]._id, "applied");
    const mine = () => listApplications().filter((application) => application.employer === "Larkmere");
    const channels = () => mine().map((application) => application.applicationChannel ?? null).sort();

    const filled = fillMissingChannels(mine().map((application) => application.id), "simplify");
    expect(filled).toHaveLength(2);
    expect(channels()).toEqual(["referral", "simplify", "simplify"]);

    // Undo clears what was filled, and nothing recorded as something else.
    expect(clearApplicationChannels(mine().map((application) => application.id), "simplify").sort()).toEqual(filled.sort());
    expect(channels().filter(Boolean)).toEqual(["referral"]);
  });
});
