import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { isFundFiling, parseFormDXml, parseHnPost, remoteForUs, type SignalInput } from "./company-signals";
import { parseLinks } from "./job-links";
import type { FetchedJob } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-04T18:00:00Z");

describe("reading a Who is hiring post", () => {
  const post = (text: string) => ({ id: 101, created_at_i: Math.floor((NOW - DAY) / 1000), text });

  it("takes the company, places, and level from the first line and body", () => {
    const signal = parseHnPost(
      post(
        'Harbor Labs (Series A) | Software Engineer, New Grad | Seattle, WA | ONSITE | Full-time<p>We build ship tracking. Apply: <a href="https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;harbor&#x2F;1">https://jobs.ashbyhq.com/harbor/1</a>'
      )
    );
    expect(signal).toMatchObject({
      source: "hn",
      externalId: "101",
      company: "Harbor Labs",
      local: true,
      remote: false,
      entryLevel: true,
      url: "https://news.ycombinator.com/item?id=101",
      website: "https://jobs.ashbyhq.com/harbor/1",
      location: "Seattle, WA | ONSITE",
    });
    expect(signal?.detail).toMatch(/^Stage: Series A\. We build ship tracking/);
  });

  it("skips posts that do not follow the form and cleans stray URLs from names", () => {
    expect(parseHnPost(post("We are hiring lots of people, email me"))).toBeNull();
    expect(parseHnPost({ id: 2, created_at_i: 0, text: null })).toBeNull();
    expect(parseHnPost(post("Quay Works: https://quay.example | Backend Engineer | REMOTE (US)"))?.company).toBe("Quay Works");
  });

  it("counts remote work only when it is open to the US", () => {
    expect(remoteForUs("Pier | Engineer | REMOTE (US)")).toBe(true);
    expect(remoteForUs("Pier | Engineer | Remote (Global)")).toBe(true);
    expect(remoteForUs("Pier | Engineer | REMOTE")).toBe(true);
    expect(remoteForUs("Pier | Engineer | REMOTE (UK)")).toBe(false);
    expect(remoteForUs("Pier | Engineer | Remote(Canada)")).toBe(false);
    expect(remoteForUs("Pier | Engineer | Berlin | ONSITE")).toBe(false);
  });
});

describe("reading a Form D filing", () => {
  const xml = `<?xml version="1.0"?><edgarSubmission><primaryIssuer><cik>0009999999</cik><entityName>HARBOR LABS, INC.</entityName>
    <issuerAddress><street1>1 Pier St</street1><city>SEATTLE</city><stateOrCountry>WA</stateOrCountry></issuerAddress>
    <yearOfInc><withinFiveYears>true</withinFiveYears><value>2024</value></yearOfInc></primaryIssuer>
    <relatedPersonsList><relatedPersonInfo><relatedPersonName><firstName>Ada</firstName><lastName>Quill</lastName></relatedPersonName>
    <relatedPersonRelationshipList><relationship>Executive Officer</relationship><relationship>Director</relationship></relatedPersonRelationshipList></relatedPersonInfo>
    <relatedPersonInfo><relatedPersonName><firstName>Ben</firstName><lastName>Oar</lastName></relatedPersonName>
    <relatedPersonRelationshipList><relationship>Director</relationship></relatedPersonRelationshipList></relatedPersonInfo></relatedPersonsList>
    <offeringData><industryGroup><industryGroupType>Other Technology</industryGroupType></industryGroup>
    <typeOfFiling><newOrAmendment><isAmendment>false</isAmendment></newOrAmendment><dateOfFirstSale><value>2026-11-02</value></dateOfFirstSale></typeOfFiling>
    <offeringSalesAmounts><totalOfferingAmount>5000000</totalOfferingAmount><totalAmountSold>4200000</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;

  it("takes the amount sold, industry, and officers", () => {
    expect(parseFormDXml(xml)).toEqual({
      entityName: "HARBOR LABS, INC.",
      city: "SEATTLE",
      state: "WA",
      industry: "Other Technology",
      amountSold: 4_200_000,
      offeringAmount: 5_000_000,
      firstSale: "2026-11-02",
      yearOfInc: "2024",
      isAmendment: false,
      officers: ["Ada Quill"],
    });
    expect(parseFormDXml("<edgarSubmission></edgarSubmission>")).toBeNull();
    expect(parseFormDXml(xml.replace("<totalAmountSold>4200000", "<totalAmountSold>Indefinite"))?.amountSold).toBeUndefined();
  });

  it("recognizes investment funds, which are not employers", () => {
    expect(isFundFiling({ items: ["06B", "3C", "3C.1"], display_names: ["Harbor Labs, Inc.  (CIK 0009999999)"] })).toBe(true);
    expect(isFundFiling({ items: ["06B"], display_names: ["Pier Ventures Fund I, LP  (CIK 0009999998)"] })).toBe(true);
    expect(isFundFiling({ items: ["06B"], display_names: ["Harbor Labs, Inc.  (CIK 0009999999)"] })).toBe(false);
  });
});

describe("pasted links", () => {
  it("finds each distinct link in pasted text", () => {
    expect(
      parseLinks("see https://jobs.lever.co/pier/1, and https://jobs.lever.co/pier/1.\nhttps://jobs.ashbyhq.com/quay/2")
    ).toEqual(["https://jobs.lever.co/pier/1", "https://jobs.ashbyhq.com/quay/2"]);
  });
});

describe("leads", () => {
  let signals: typeof import("./company-signals");
  let links: typeof import("./job-links");
  let store: typeof import("./job-store");

  const signal = (overrides: Partial<SignalInput>): SignalInput => ({
    source: "hn",
    externalId: String(Math.random()),
    company: "Harbor Labs",
    signalAt: NOW - DAY,
    headline: "Harbor Labs | Engineer | Seattle, WA",
    local: true,
    remote: false,
    entryLevel: false,
    url: "https://news.ycombinator.com/item?id=1",
    ...overrides,
  });

  beforeAll(async () => {
    process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-leads-test-${Date.now()}.sqlite`);
    process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");
    signals = await import("./company-signals");
    links = await import("./job-links");
    store = await import("./job-store");
  });

  it("groups signals by company and ranks near-home, entry-level, funded companies first", () => {
    const added = signals.storeSignals(
      [
        signal({ externalId: "hn-1", company: "Harbor Labs, Inc.", entryLevel: true }),
        signal({ source: "form_d", externalId: "0001-26-1", company: "HARBOR LABS INC", amountRaised: 3_000_000, industry: "Other Technology", headline: "Raised $3.0M" }),
        signal({ source: "form_d", externalId: "0001-26-2", company: "Harbor Labs", amountRaised: 4_000_000, industry: "Other Technology", headline: "Raised $4.0M (amended filing)" }),
        signal({ externalId: "hn-2", company: "Quay Works", local: false, remote: true }),
        signal({ externalId: "hn-3", company: "Faraway Inc", local: false, remote: false }),
        signal({ source: "form_d", externalId: "0001-26-3", company: "Pier Realty LLC", industry: "Commercial", amountRaised: 9_000_000 }),
        signal({ externalId: "hn-old", company: "Old News", signalAt: NOW - 200 * DAY }),
      ],
      NOW
    );
    expect(added).toBe(7);
    // The same posts read again are not new.
    expect(signals.storeSignals([signal({ externalId: "hn-1", company: "Harbor Labs, Inc.", entryLevel: true })], NOW)).toBe(0);

    const leads = signals.listLeads({ area: "local_remote", now: NOW });
    expect(leads.map((lead) => lead.company)).toEqual(["Harbor Labs, Inc.", "Quay Works"]);
    // Amendments restate a running total: the largest amount, not the sum.
    expect(leads[0]).toMatchObject({ raised: 4_000_000, entryLevel: true });
    expect([...leads[0].sources].sort()).toEqual(["form_d", "hn"]);
    expect(leads[0].signals).toHaveLength(3);
    expect(signals.listLeads({ area: "local", now: NOW }).map((lead) => lead.company)).toEqual(["Harbor Labs, Inc."]);
    expect(signals.listLeads({ area: "all", now: NOW }).map((lead) => lead.company)).toContain("Faraway Inc");
    // Real estate is not a technology employer unless asked for.
    expect(signals.listLeads({ area: "all", now: NOW }).map((lead) => lead.company)).not.toContain("Pier Realty LLC");
    expect(signals.listLeads({ area: "all", techOnly: false, now: NOW }).map((lead) => lead.company)).toContain("Pier Realty LLC");
  });

  it("applies a decision to the company, including its later signals", () => {
    const [quay] = signals.listLeads({ area: "all", source: "hn", now: NOW }).filter((lead) => lead.company === "Quay Works");
    signals.setLeadStatus(quay.companyKey, "dismissed");
    signals.storeSignals([signal({ externalId: "hn-4", company: "Quay Works", signalAt: NOW })], NOW);
    expect(signals.listLeads({ area: "all", now: NOW }).map((lead) => lead.company)).not.toContain("Quay Works");
    expect(signals.listLeads({ area: "all", status: "dismissed", now: NOW })[0]).toMatchObject({ company: "Quay Works" });
    expect(signals.listLeads({ area: "all", status: "dismissed", now: NOW })[0].signals).toHaveLength(2);
  });

  it("tracks a lead through its job board, or adds a homepage paused", () => {
    const harbor = signals.listLeads({ area: "all", now: NOW }).find((lead) => lead.company === "Harbor Labs, Inc.")!;
    expect(signals.trackLead(harbor.companyKey, "https://jobs.ashbyhq.com/harbor/1")).toMatchObject({ active: true, board: true });
    expect(store.listCompanies().find((company) => company.company === "Harbor Labs, Inc.")).toMatchObject({ atsType: "ashby", atsSlug: "harbor", active: true });
    expect(signals.listLeads({ area: "all", now: NOW }).map((lead) => lead.company)).not.toContain("Harbor Labs, Inc.");

    const faraway = signals.listLeads({ area: "all", now: NOW }).find((lead) => lead.company === "Faraway Inc")!;
    expect(signals.trackLead(faraway.companyKey, "https://faraway.example")).toMatchObject({ active: false, board: false });
    expect(() => signals.trackLead(faraway.companyKey, "not a link")).toThrow(/careers page/);
  });

  it("adds pasted links through their boards and reports what landed in Matches", async () => {
    const job = (id: string, title: string): FetchedJob => ({
      externalJobId: id,
      title,
      location: "Seattle, WA",
      url: `https://jobs.lever.co/pier-systems/${id}`,
      description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
      descriptionHash: `hash-${id}`,
      score: 20,
      scoreReasons: ["Backend/service engineering"],
    });
    const synced: number[] = [];
    const sync = async (companyId: number) => {
      synced.push(companyId);
      store.storeCompanyJobs(store.getCompanyForSync(companyId)!, [job("a1b2c3d4", "Software Engineer, New Grad")], NOW, { feedComplete: false });
      return {} as Awaited<ReturnType<typeof import("./job-board-sync").syncCompany>>;
    };

    const results = await links.addRolesFromLinks(
      [
        "https://jobs.lever.co/pier-systems/a1b2c3d4",
        "https://jobs.lever.co/pier-systems/zz99zz99/apply",
        "https://simplify.jobs/p/1234/engineer",
        "https://www.pier.example/careers/1",
      ],
      { sync }
    );
    expect(results.map((result) => result.status)).toEqual(["added", "not_found", "unsupported", "unsupported"]);
    expect(results[0]).toMatchObject({ title: "Software Engineer, New Grad", company: "Pier Systems" });
    expect(results[2].note).toMatch(/employer's apply link/);
    // Two links on one board sync it once.
    expect(synced).toHaveLength(1);

    // The same board pasted again is found, not added twice.
    await links.addRolesFromLinks(["https://jobs.lever.co/pier-systems/a1b2c3d4"], { sync });
    expect(store.listCompanies().filter((company) => company.atsType === "lever")).toHaveLength(1);
  });

  it("follows a board embedded in a known company's own site, telling postings apart by id", async () => {
    const { id } = store.upsertCompany({
      company: "Quay Robotics",
      careersUrl: "https://careers.quay.example/jobs",
      atsType: "greenhouse",
      sourceCompanyKey: "quayrobotics",
      priority: 1,
    });
    const posting = (jid: string, title: string): FetchedJob => ({
      externalJobId: jid,
      title,
      location: "Seattle, WA",
      url: `https://careers.quay.example/jobs?gh_jid=${jid}`,
      description: "Build backend APIs and distributed services in Go on AWS. New graduates welcome.",
      descriptionHash: `hash-${jid}`,
      score: 20,
      scoreReasons: ["Backend/service engineering"],
    });
    const sync = async (companyId: number) => {
      store.storeCompanyJobs(store.getCompanyForSync(companyId)!, [posting("1110001", "Software Engineer, New Grad"), posting("2220002", "Software Engineer II")], NOW, {
        feedComplete: false,
      });
      return {} as Awaited<ReturnType<typeof import("./job-board-sync").syncCompany>>;
    };
    const [result] = await links.addRolesFromLinks(["https://www.careers.quay.example/jobs?utm_source=simplify&gh_jid=2220002"], { sync });
    expect(result).toMatchObject({ company: "Quay Robotics", title: "Software Engineer II" });
    expect(store.listCompanies().find((company) => company.company === "Quay Robotics")?._id).toBe(id);
  });
});
