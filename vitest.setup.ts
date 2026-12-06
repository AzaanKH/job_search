import os from "node:os";
import path from "node:path";

// Point every test file at a throwaway database before anything imports
// `db.ts`. Suites used to set this in a `beforeAll`, which `-t` filtering can
// skip, letting tests write fixtures into the real `data/job-search.sqlite`.
process.env.JOB_SEARCH_DB_PATH = path.join(os.tmpdir(), `job-search-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
process.env.CANDIDATE_PROFILE_SEED_PATH = path.join(os.tmpdir(), "missing-profile.json");

// The Workday lane spaces real requests about a second apart; tests stub fetch.
process.env.WORKDAY_REQUEST_GAP_MS = "0";
