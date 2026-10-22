# Job Search Monitor

A local-first Next.js application that monitors public company job boards, scores opportunities, discovers jobs outside the company list, and tracks application status.

## Setup

1. Install Node.js 20.19+ or 22.13+.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local` and add optional discovery credentials.
4. Run `npm run db:migrate`.
5. Run `npm run dev` and open `http://localhost:3000`.

The default SQLite database is `data/job-search.sqlite`. The application applies committed Drizzle migrations lazily at startup.

### Local environment

Use npm for this repository: `package-lock.json`, the scripts, and the scheduled sync task already use it. Existing installs can use `npm ci` to reproduce the lockfile. Bun is optional, but switching requires checking native dependency installation, especially `better-sqlite3`; do not alternate package managers for the same `node_modules` directory.

Keep personal settings and credentials in `.env.local`, which Git ignores. Restart `npm run dev` after changing settings.

| Setting | Recommended value / purpose |
| --- | --- |
| `JOB_SEARCH_DB_PATH` | `./data/job-search.sqlite`; keeps the existing local catalog. |
| `QUEUE_TIMEZONE` | `America/Los_Angeles` for Pacific time. Use an IANA timezone; daylight saving time is handled automatically. The website passes your browser's timezone, which takes precedence over this server default. |
| `QUEUE_SIZE` | `10` roles per daily review queue. Try `5` for fewer applications or `15` if you can review more. The supported range is 1–50; it does not limit jobs fetched or the number of companies. |
| `JOBBIE_CLI` | Absolute path to Jobbie's `jobbie.mjs` file, not an API key or a shell command. Optional. |
| `CANDIDATE_PROFILE_SEED_PATH` | `./application-profile.local.json`. Seeds the candidate profile on first use; later changes must be saved through `/api/candidate-profile`. |
| `PYTHON_BIN` | Python executable path, or leave blank to use `python` on Windows / `python3` elsewhere. Resume PDF export needs `python -m pip install reportlab`. |

Queue selections are saved for each date, timezone, and candidate profile version. Changing the size or clicking Refresh does not rebuild a queue that already exists for today; the new size applies when a new queue is created.

Direct company boards and the seeded Simplify feeds work without API keys. Leave the Adzuna, USAJOBS, and job tracker settings blank until you want those integrations. USAJOBS requires a real contact email in `USAJOBS_USER_AGENT` as well as its API key; the example email is a placeholder.

### Get Jobbie

The upstream project is [zohaib-md/jobbie](https://github.com/zohaib-md/jobbie). For a local CLI copy with no runtime dependencies:

```powershell
git clone --depth 1 https://github.com/zohaib-md/jobbie.git .tools/jobbie
node .tools/jobbie/jobbie/scripts/jobbie.mjs --help
```

Set `JOBBIE_CLI` in `.env.local` to the absolute path of `.tools/jobbie/jobbie/scripts/jobbie.mjs`. For example, on Windows:

```dotenv
JOBBIE_CLI=C:/path/to/job_search/.tools/jobbie/jobbie/scripts/jobbie.mjs
```

Alternatively, upstream's `npx jobbie@latest install` installs its agent skill under `~/.agents/skills/jobbie`; point `JOBBIE_CLI` at that folder's `scripts/jobbie.mjs`. This application can use the CLI directly without installing the skill. Jobbie ranks jobs you supply and analyzes resume text; ATS boards and discovery feeds supply the jobs.

### Using the website

1. Open `http://localhost:3000`. **Companies** is the main dashboard. Your existing companies and jobs are kept in SQLite.
2. In the **Companies** tab, inspect which employers are active. **Add Company** adds another board; **Sync** refreshes one employer. **Sync Boards** refreshes all active boards. On **Sync Health**, use **Sync Due Boards** for the smaller scheduled batch and **Run Discovery** for listing feeds and configured aggregators. `npm run sync` runs both from the terminal.
3. Review **Today's Queue** for the day's highest-ranked eligible roles. Open a role to recheck its availability, use **Tailor** for a resume variant, and mark **Applied** only after submitting on the employer's website. **Defer 3d**, **Dismiss**, and **Clarify** record your decisions. **Recommendations** also shows roles whose eligibility needs review; a short queue can mean fewer eligible matches, not a setup failure.
4. **Resume**: upload your resume, check and approve the extracted text, then review and approve the evidence. Tailoring uses approved evidence. Create and export a variant when it is ready.
5. **Search Profiles** controls Adzuna/USAJOBS queries, locations, exclusions, and freshness. Those searches require the matching credentials; these profiles do not change the direct company list or Simplify feeds.
6. **Applications** records submitted applications and subsequent screening, interview, offer, rejection, or withdrawal events. **Sync Health** shows source errors and freshness.

Candidate eligibility is separate from search profiles. Education, graduation, internship availability, work authorization, and experience should reflect your actual situation. These fields currently have an API rather than a website editor: read `GET /api/candidate-profile`, edit its `profile` object, and save `{ "profile": ... }` with `PUT /api/candidate-profile`. Saving re-evaluates open jobs. A seed file only initializes a profile; editing it does not overwrite an existing profile.

## Sources

Direct synchronization supports Greenhouse, Lever, Ashby, Workday, and SmartRecruiters. Custom sources attempt Workable and Recruitee feeds first, then parse standard `JobPosting` JSON-LD from career pages. Other custom providers can work when their public pages expose structured job data.

Optional discovery sources:

- Adzuna: set `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`.
- USAJOBS: set `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT`.

Listing feeds (`/api/discovery-feeds`):

- Simplify `listings.json` feeds (Summer 2027 internships and new-grad positions are seeded). Feed URLs and internship seasons are configurable per feed. A feed is treated as complete only when it is marked complete and no season filter applies; explicit `active: false` flags close known listings either way.
- Jobbie-compatible JSON files (`[...]`, `{listings: [...]}`, or `discover search` output). Jobbie ranks supplied listings; it does not fetch jobs. Set `JOBBIE_CLI` to run `discover search` as an optional assessment; results are merged onto the original listing so its metadata survives, and a `null` score is recorded as "not assessed".

Malformed records are skipped and reported per feed (`lastReport`). Each source record keeps its hiring employer separately from its discovery source, along with the original listing as provenance. Sparse records are queued for description enrichment.

Configure queries, locations, exclusions, freshness, and source selection at `/search-profiles`. Inspect failures and freshness at `/health`.

## Canonical jobs, eligibility, and verification

- Every source record attaches to a canonical job. Matching uses ATS posting ids and employer requisitions first, then normalized application URLs (role-identifying query parameters are kept). Similar employer/title/location without a strong key is flagged for review at `/api/duplicates`, never merged automatically. Recommendations, queue items, applications, and applied/dismissed state belong to the canonical job.
- Hard eligibility (`eligible`/`ineligible`/`unknown`, with reasons and supporting posting text) is evaluated separately from preference scoring. The candidate profile (`/api/candidate-profile`) is seeded from `application-profile.local.json`; enrollment, graduation date, internship terms, and degree start as unknown until set. Saving a profile creates a new version and re-evaluates open jobs.
- Closure requires explicit evidence: two misses from a complete employer feed, a source's inactive flag, or an HTTP check (404/410, expired `JobPosting`, closed-posting text). Blocked and inconclusive checks are recorded but never close a job. Relevance changes mark recommendations `stale`, which is never reported to the tracker as a closure.
- `/api/queue` persists a daily top-match queue per date, timezone, and profile version, with apply, dismiss, defer, clarify, and notified actions. Opening a queued role rechecks its availability first.

## Resume evidence and tailored variants

Open `/resume`:

1. Upload a PDF, DOCX, TXT, or Markdown resume. The original file is kept (content-addressed under `data/resumes/`) with its SHA-256, extracted text, and page/section references. Scanned PDFs (`needs_ocr`), damaged files (`failed`), and suspicious output such as multi-column layouts or unreadable glyphs (`partial`) are shown with the reason.
2. Compare the extracted text with the original, then approve it. Evidence cannot be proposed or approved from unreviewed text.
3. Approve, reject, or edit the proposed evidence (experience, projects, education, skills, accomplishments). Edits create a new version; the source excerpt is kept. With `JOBBIE_CLI` set, Jobbie's `facts extract` adds proposals, and any whose excerpt is not found in the reviewed text are marked.
4. Tailor for a job (`/resume?job=<canonical job id>`, or **Tailor** in the daily queue). Requirements are matched to approved evidence only; unsupported ones are listed as gaps. Wording changes are limited to the posting's name for a technology the evidence already states. Every suggested line cites evidence `key@version`.
5. Create a variant (it snapshots the evidence versions it cites), then export it. Export renders through `scripts/generate-targeted-resume.py` (`pip install reportlab`), re-extracts the PDF, and reports missing content, reading-order changes, and claims that are not in the approved evidence.

Fact validation checks consistency with approved evidence; it cannot prove an accomplishment occurred. Marking a job applied records the latest variant built for it, unless another variant is given.

## Contacts and outreach

Open **Outreach** on a role in Today's Queue:

- **Scan posting** stores recruiters, hiring managers, and recruiting inboxes that the role's postings name explicitly. Compliance addresses (accommodations, privacy, SMS support) are skipped, and names are never guessed from an email address. `npm run sync` scans active recommendations automatically (`--no-contacts` to skip).
- **Scan team page** fetches an employer page you choose and lists recruiting staff as employer-level, *uncertain* matches. A page outside the employer's domain is noted.
- **Add** records someone you know; a source URL or a note on where they came from is required.
- Every contact keeps its source URL, verbatim excerpt, and verification date. **Recheck** re-reads the source: if found, the date moves forward; if missing, the contact is downgraded to uncertain; if the fetch fails, nothing changes.
- **Draft** writes a short message for the role. Every statement about you is an approved evidence statement with its citation. Edits are saved as new versions and re-validated; a draft with unsupported claims needs confirmation before it can be marked sent. Sending schedules a follow-up in 7 days, and replies and no-responses are logged on the thread. Threads link to the role's application, including when you apply after reaching out.

## Applications and funnel analytics

Open `/applications`:

- Log screening, interview, offer, rejection, and withdrawal events with their dates. Events are timestamped history, so the path through the funnel can be reconstructed. Applications made outside the queue can be logged through `POST /api/applications` with their real submission date.
- Attribution: one application per canonical job, so duplicates across boards never inflate counts. **Source** is the board that surfaced the job first. **Role type** and **resume variant** are frozen at submission.
- The funnel groups by source, role type, resume variant, channel, or outreach. It shows rates against all submitted applications with 95% intervals, sample sizes, small-sample flags, open and stale (30+ days quiet) counts, median days to interview, and median days to first response.
- Applications recorded before history was kept have no submission date and are excluded from timing until you set one (**Set applied date**).
- Tracker feedback may include an optional `outcome` (`{type, occurredAt, notes}`). It is recorded once per `changeId`. The external job_tracker does not send it yet; that API change is out of this repo and needs its own review.

## Synchronization

- `npm run sync` synchronizes companies currently due according to priority and runs configured discovery sources.
- `npm run sync:full` performs a full direct-board reconciliation and discovery run.
- Flags: `--sources=simplify,jobbie,adzuna,usajobs`, `--no-direct`, `--no-discovery`, `--enrich=40` (description enrichment per run), `--verify=25` (availability checks per run), `--no-contacts` (skip the posting contact scan).
- Priority 1 boards are due every 2 hours, priority 2 every 6 hours, and priorities 3–5 every 12 hours.
- Jobs are only closed after two consecutive complete syncs fail to see them. Filtered, truncated, and search-based fetches never count misses.
- Empty or implausibly small feeds are recorded as anomalies and do not modify stored jobs.

### Job tracker connection

Set `JOB_TRACKER_API_URL` to the deployed tracker origin and
`JOB_TRACKER_API_KEY` to its machine credential. Both `npm run sync` and
`npm run sync:full` then pull tracker feedback and push curated job deltas after
the board synchronization finishes. Run `npm run tracker:sync` to retry or
flush that connection without fetching job boards.

The connector is durable and intentionally local-first:

- SQLite remains the raw job catalog.
- Only recommendations are surfaced to Convex; the full monitored-job catalog
  is never uploaded.
- A local outbox survives network failures and uses stable idempotency keys.
- Per-job content hashes suppress unchanged writes.
- Source closure and human `new`/`seen`/`dismissed`/`applied` state remain
  separate.
- Feedback uses an opaque cursor that is committed only after the local updates
  succeed.

On Windows, open PowerShell as the current user and run:

```powershell
.\scripts\register-scheduled-sync.ps1
```

This registers a hidden scheduled task every two hours. The application does not need to be open because the CLI writes directly to SQLite.

## Quality checks

```sh
npm test
npm run lint
npm run build
npm run db:check
```

Tests cover scoring rules, API validation, custom-provider detection, JSON-LD parsing, and the two-miss closure guarantee.

## Backups

Stop active syncs before copying the database. When SQLite WAL mode is active, preserve `job-search.sqlite`, `job-search.sqlite-wal`, and `job-search.sqlite-shm` together, or use SQLite's online backup command.
