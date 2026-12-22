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
| `DAILY_APPLICATION_GOAL` | `5`. The daily application target shown at the top of the dashboard. |
| `WEEKLY_OUTREACH_GOAL` | `5`. How many people to write to each week about a referral, shown on Matches. |
| `LAN_DEV_ORIGINS` | Blank unless you run `npm run dev:lan` to open the app from another device at home, such as a phone. List the addresses you open it from (`192.168.1.20,desktop.local`). The app has no sign-in, so use this only on a network you trust. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Blank unless you want replies to applications read from your mailbox; see "Outcomes from email". |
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
3. The strip at the top shows the day at a glance: applications against a daily goal (`DAILY_APPLICATION_GOAL`, default 5), matches that arrived since yesterday, and applications with no recorded outcome after two weeks.
   **Ask for a referral**, below it, comes before applying: one next step per company, targets with open matches first. Find someone (LinkedIn searches to open, and a form to save who you found), write to them, follow up when a week has passed, or answer a reply. With no targets it uses the employers of your best matches.
4. Review **Today** for the day's highest-ranked eligible roles. Open a role to recheck its availability, use **Prepare** to line up the resume and a note to a contact, and mark **Applied** only after submitting on the employer's website. **Mark applied** asks how you applied (employer's site, Simplify autofill, referral, LinkedIn/Handshake or another job board, or a recruiter reached out) so the funnel can compare routes. **Defer 3 days**, **Dismiss**, and **Clarify** record your decisions. **Matches** also shows roles whose eligibility needs review; a short queue can mean fewer eligible matches, not a setup failure.
5. **Matches** is ordered for triage, not by fit score alone: fit, how recent the posting is, an explicit intern or early-career signal, confirmed eligibility, whether you have saved someone there who could refer you, technologies your approved resume evidence names, and what you dismissed before. Past 30 days a posting keeps sinking until it is 90 days old. One employer's openings with the same title share a row; the reader lists the others and can dismiss them together. A role your email shows you applied to sinks to the bottom with a **Log it** button. The reader shows why a role moved. Clear the list from the keyboard: `J`/`K` move, `O` opens the posting, `A` opens the "How did you apply?" menu (arrows and Enter pick), `P` opens Prepare, `X` dismisses. `S`, `F`, `L`, and `C` dismiss with a reason (too senior, wrong focus, wrong location, not this company); the same reasons are under the arrow beside **Dismiss**. A stated reason lowers similar roles: "not this company" lowers that employer's other roles, and a title word that keeps appearing in dismissed roles (and never in ones you applied to) lowers roles that share it. **Clear old postings** dismisses every match posted more than 30 days ago, and the Dismiss menu can dismiss every match at one employer; both offer Undo. **Company size: Smaller** hides employers with 300 or more postings on record (open or closed), a stand-in for headcount that leaves out the largest tech companies and aerospace boards.
6. **Prepare** (`/prepare/<job id>`) puts the steps between finding a role and submitting it on one page, in order: ask for a referral (people searches, saved contacts, a message draft, and a connection note short enough for LinkedIn), how the posting's requirements line up with your approved evidence, a one-click tailored resume with its PDF check, and the application itself. Each match says who you know there, or links to finding someone.
7. **Resume**: upload your resume, check and approve the extracted text, then review and approve the evidence. Tailoring uses approved evidence. Create and export a variant when it is ready.
8. **Search Profiles** controls Adzuna/USAJOBS queries, locations, exclusions, and freshness. Those searches require the matching credentials; these profiles do not change the direct company list or Simplify feeds.
9. **Leads** shows companies hiring now or newly funded, and adds roles from job links you paste; see "Leads: who is hiring". **Hacker News** shows each "Who is hiring?" post in full, with where to apply; see "The Hacker News page".
10. **Targets** (`/targets`) is the short list of companies where applications get outreach. Each target shows its open matches with **Prepare** links, your applications and outcomes there, the people you have saved, and LinkedIn people searches (university recruiters, technical recruiters, engineering managers, and alumni of the schools in your approved education facts). The searches open in your browser; the app builds the link and never reads LinkedIn. **Save a person** records someone you found, with their profile link as the source.
11. **Applications** records submitted applications and subsequent screening, interview, offer, rejection, or withdrawal events. **Sync Health** shows source errors and freshness.

A posting reaches Matches when its title names software work and its score clears the threshold. Titles that pass: anything with software, backend, platform, cloud or similar words; plain developer and programmer titles (".NET Developer", "Programmer Analyst"); and engineer titles named for a software surface (frontend, web, mobile, product, integration, application, automation, data, security). Bare "Engineer" titles do not pass, since at aerospace boards they mean hardware, and senior, level 2+ and non-software titles are excluded. Some employers are excluded whatever the title: defense contractors, and staffing agencies, IT outsourcers and consultancies (Accenture, Deloitte, TEKsystems, and any employer named "... Consulting" or "... Staffing"). The lists are in `src/lib/job-scoring.ts`. After changing scoring, **Rescore jobs** (Companies menu, under Maintenance) or `POST /api/jobs/rescore` applies it to stored postings.

Candidate eligibility is separate from search profiles. Education, graduation, internship availability, work authorization, and experience should reflect your actual situation. Edit them on **Profile** (`/profile`); saving creates a new version and re-evaluates open jobs. The same data is available through `GET`/`PUT /api/candidate-profile`. A seed file only initializes a profile; editing it does not overwrite an existing profile.

## Sources

Direct synchronization supports Greenhouse, Lever, Ashby, Workday, and SmartRecruiters. A Workday careers URL may carry a search, such as `https://acme.wd5.myworkdayjobs.com/External?q=software`; large employers are read that way because listing thousands of postings draws Cloudflare challenges. A searched board is a partial feed, so postings are never closed for being absent from it. Custom sources attempt Workable and Recruitee feeds first, then parse standard `JobPosting` JSON-LD from career pages. Other custom providers can work when their public pages expose structured job data.

Microsoft, Starbucks, Google, and Apple run their own careers sites and are read as searches: the company's careers URL is the search page, and its query parameters are the filters. Edit that URL on **Companies** to change the query or location.

- Starbucks (`apply.starbucks.com/careers?query=...&location=...`) runs the same system as Microsoft and is read the same way.
- Microsoft (`apply.careers.microsoft.com/careers?query=...&location=...`) uses the site's JSON API. It throttles, so requests are paced and a first sync takes several minutes.
- Google (`google.com/about/careers/applications/jobs/results?location=...&target_level=...`) and Apple (`jobs.apple.com/en-us/search?location=...`) are read from the data embedded in the results page. If either site changes its page format, the sync fails with a message saying so instead of reporting zero jobs.
- Full postings are fetched only for titles that scoring does not already rule out, and only once per posting.
- Meta's careers site rejects automated requests, so it stays a manual career page.

Optional discovery sources:

- Adzuna: set `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` (free keys at developer.adzuna.com). The free tier allows on the order of a thousand calls a month, so the scheduled sync searches Adzuna once a day; each query and place in a search profile is one call, and each place is searched with a 50 km radius. `npm run sync -- --sources=adzuna` runs it now.
- USAJOBS: set `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT`.

Listing feeds (`/api/discovery-feeds`):

- Simplify `listings.json` feeds (Summer 2027 internships and new-grad positions are seeded). Feed URLs and internship seasons are configurable per feed. A feed is treated as complete only when it is marked complete and no season filter applies; explicit `active: false` flags close known listings either way.
- Jobbie-compatible JSON files (`[...]`, `{listings: [...]}`, or `discover search` output). Jobbie ranks supplied listings; it does not fetch jobs. Set `JOBBIE_CLI` to run `discover search` as an optional assessment; results are merged onto the original listing so its metadata survives, and a `null` score is recorded as "not assessed".

Malformed records are skipped and reported per feed (`lastReport`). Each source record keeps its hiring employer separately from its discovery source, along with the original listing as provenance. Sparse records are queued for description enrichment.

Configure queries, locations, exclusions, freshness, and source selection at `/search-profiles`. Inspect failures and freshness at `/health`.

## Leads: who is hiring

**Leads** (`/leads`) lists companies that are hiring now or just raised money, grouped by company and ranked near-home first, then open to interns and new grads, then funded, then recent:

- **Hacker News "Who is hiring?"**: the current and previous monthly threads, through the public Algolia HN API. Each post's first line (`Company | Role | Location | ...`) gives the company, places, and whether remote work is open to the US; the body is checked for interns and new grads. No key needed.
- **SEC Form D**: a company files one within 15 days of selling stock, so it marks a fresh raise. EDGAR full-text search finds filings by state (`FORM_D_STATES`, default `WA`); pooled investment funds are dropped, and each filing's XML gives the amount sold, industry, and executive officers. SEC requires automated clients to identify themselves: set `SEC_USER_AGENT` to a name and contact email, or the source stays off. Non-technology industries are hidden unless asked for.

**Track** puts a lead's company on Companies: a hosted job-board link (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Rippling, Gem, BambooHR, Workable, Breezy, Recruitee) starts syncing right away, and its postings flow into Matches. A homepage is added paused; `scripts/resolve-company-ats.ts` finds the board behind it. **Dismiss** hides the company, including its later signals. `npm run sync` refreshes both sources at most twice a day (`--no-signals` skips them); **Refresh now** forces it.

### The Hacker News page

**Hacker News** (`/hn`) shows the "Who is hiring?" posts themselves, one card per post: the roles, place, pay, employment type and funding stage from the first line; the full post text; and every link in it, sorted into the company's job board, careers page, application form, email address, and company site. Addresses written as `jobs [at] acme [dot] com` count too. **Where to apply** names the first step: a hosted job board (with **Track board**, which syncs it so its other roles reach Matches), a careers page, a form, or an email address, where a person at the company reads a short note. A post with none of these links to itself and to a web search for the company's careers page; the app builds that link and never fetches it.

Filter by thread month, area (Washington or remote in the US, Washington, everywhere), posts that mention interns or new grads, and text ("C#", "Azure", a company). Staffing and consulting firms are left out, as on Matches. **Dismiss** hides the company here and on Leads. **Read latest threads** re-reads the current and previous month. Posts read before full text was kept show their excerpt until then.

**Add roles from links** on Leads takes job links you found anywhere, such as the employer links in Simplify recommendations. Each link is resolved to the employer's own board, which is added to Companies (or found there) and synced; the result says whether the posting reached Matches. A link on a company's own site (`careers.acme.com/jobs?gh_jid=...`) works when that company is already on Companies. The app never fetches the page the link came from.

Not integrated, by their terms: TrueUp and Simplify's signed-in pages forbid automated access, including browser automation and AI agents.

## Agents

`AGENTS.md` explains the app to coding agents. `npm run agent -- <command>` prints read-only JSON for `status`, `matches`, `applications`, `mail`, `leads`, `hn` (Hacker News posts with where to apply), `companies`, `health`, `job <id>` (a posting in full, with its requirements checked against approved facts), `contacts`, `facts`, `funnel`, `referrals` (the next person to find or write to, per company), and `targets`; see the header of `scripts/agent.ts` for flags. `npm run -s agent -- brief` prints a short Markdown digest (today's numbers, who to ask for a referral, top Washington roles) to paste into a phone assistant.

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

- Record a screen, interview, or rejection with one click (offer and withdrawal are under **More**); leave the date empty for today. Filter by Waiting, In progress, or Closed, and search by company or role. Events are timestamped history, so the path through the funnel can be reconstructed. Applications made outside the queue can be logged through `POST /api/applications` with their real submission date.
- **How applied?** on an application with no recorded channel fills it in once; a recorded channel is not overwritten.
- Attribution: one application per canonical job, so duplicates across boards never inflate counts. **Source** is the board that surfaced the job first. **Role type** and **resume variant** are frozen at submission.
- The funnel groups by source, role type, resume variant, channel, or outreach. It shows rates against all submitted applications with 95% intervals, sample sizes, small-sample flags, open and stale (30+ days quiet) counts, median days to interview, and median days to first response.
- Applications recorded before history was kept have no submission date and are excluded from timing until you set one (**Set applied date**).
- Tracker feedback may include an optional `outcome` (`{type, occurredAt, notes}`). It is recorded once per `changeId`. The external job_tracker does not send it yet; that API change is out of this repo and needs its own review.

### Outcomes from email

The app can read replies to your applications from your mailbox and record what they say, so the funnel does not depend on you logging every rejection.

Setup, for Gmail:

1. Turn on 2-Step Verification for your Google account, then create an app password at `https://myaccount.google.com/apppasswords`.
2. Add both to `.env.local` (Git ignores this file) and restart `npm run dev`:

   ```
   GMAIL_USER=you@gmail.com
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```

3. Run `npm run mail:check -- --dry-run`. It prints what it would record and writes nothing. When the output looks right, run `npm run mail:check`.

After that, `npm run sync` checks mail on every run (skip with `--no-mail`), and **Check mail** on Applications runs it on demand.

What it does:

- The mailbox is opened read-only. Nothing is marked read, moved, labelled, or deleted.
- It searches mail since your first application (later, since just before the last check) for application-related messages, skipping sent mail, chats, and the Promotions and Social tabs, and reads at most the first 12 KB of each.
- A message is matched to an application by the employer's name in the sender or subject and, when you applied to several roles there, by the role title it quotes.
- Nothing is recorded on its own. Every outcome it finds, rejections included, appears under **From your inbox** on Applications with the role it guessed and why, where you confirm it, change what it is, pick the role it is about, or dismiss it. A rejection email often names a role in wording no rule anticipates, and one click costs less than a rejection logged on the wrong application.
- Stored: the outcome, its date, the sender name, the subject line, and the message ID (so a message is never counted twice). Message bodies are not stored.

#### Assessments and interviews to act on

The same check watches for email that asks you to do something: take an online assessment (HackerRank, CodeSignal, a take-home, a recorded video interview) or pick a time for an interview (a scheduling link, "share your availability"). These do not need a logged application.

- A new request raises a Windows notification from the sync (or `npm run mail:check`); clicking it opens **Action needed** at the top of Applications. A notice on the Today strip stays up while any are open, with the nearest due date. `--no-notify` turns the notification off.
- Each request shows the employer, the deadline when the email states one ("within 7 days", "by December 8"), and an **Open email** link to the message in Gmail. Mark it **Done** or **Not a request**.
- A completion email closes a single matching assessment or interview request. If several open requests could match, they stay open for review. A reminder updates the deadline of a matching open request. If the match is unclear, the reminder appears separately.
- Business days count Monday through Friday, including holidays. The tracker calculates calendar deadlines in the computer's local time. Terminal reports and briefs display dates in `QUEUE_TIMEZONE`.
- Requests older than three days when first read are not announced; one whose deadline has passed is filed as done.
- The tracker skips hypothetical next steps, rejections and newsletters. An application receipt can still raise an alert if it includes a direct request to take a test or book an interview.
- Alerts store the request type, matched phrase, employer, sender, subject, message ID, dates and status. When the tracker can identify the application, it also saves a link to that application. It does not store the full email body.

#### Applications you never logged

Applications made outside the app (through Simplify, or on an employer's site) still leave receipts and rejections in your mailbox. The mail check collects them under **Applied, never logged** on Applications, one entry per employer and role, so the funnel can count every application.

- Each entry shows the employer, the role when an email names it, the application date from the receipt, and the rejection date if one came. A receipt and a later rejection for the same role are one entry.
- **Log** adds the application with its real date and records the rejection. When the app already has the posting, that posting is used; otherwise a placeholder posting is added under a paused "Applications found in email" source, which never appears among matches. **Not mine** sets an entry aside. **Log all** logs the whole list after a confirmation.
- Nothing is logged without you. Job alerts and mail about applications already logged are skipped; after an entry is logged, later mail about it is handled like any other reply.

Limits: an app password grants full mailbox access, so keep `.env.local` private and delete the app password in your Google account to revoke it. Matching misses mail that names the employer nowhere in the sender or subject, and unusual wordings; those still need logging by hand. Other IMAP providers work with `MAIL_IMAP_HOST`, without Gmail's search narrowing.

## Synchronization

- `npm run sync` synchronizes companies currently due according to priority and runs configured discovery sources.
- `npm run sync:full` performs a full direct-board reconciliation and discovery run.
- Flags: `--sources=simplify,jobbie,adzuna,usajobs`, `--no-direct`, `--no-discovery`, `--enrich=40` (description enrichment per run), `--verify=25` (availability checks per run), `--no-contacts` (skip the posting contact scan), `--no-mail`, `--no-signals` (skip Leads sources).
- Priority 1 boards are due every 2 hours, priority 2 every 6 hours, and priorities 3–5 every 12 hours. Workday boards are due every 6, 12, and 24 hours.
- Each scheduled run takes up to 50 boards, starting with the most overdue. The due time includes any retry delay. Priority and then company name break ties. At most 5 Workday boards run per batch, leaving the remaining slots for other due boards.
- Workday serves its tenants from server groups (the `wd5` in `acme.wd5.myworkdayjobs.com`) and refuses requests by group. The app sends one Workday request at a time, about a second apart with jitter (`WORKDAY_REQUEST_GAP_MS`). It reuses stored descriptions and fetches at most 15 new descriptions per board per run.
- A 429 or Cloudflare challenge pauses that server group for two hours, even across restarts; the other groups carry on. Each further refusal in a row doubles the pause, up to a day, and a longer `Retry-After` is honored. The refused board is recorded as `rate_limited`, not failed, and goes behind the other due boards. Boards skipped during a pause record nothing. Sync Health lists the current pauses and what Workday answered.
- Jobs are only closed after two consecutive complete syncs fail to see them. Filtered, truncated, and search-based fetches never count misses.
- Empty or implausibly small feeds are recorded as anomalies and do not modify stored jobs.
- A board that keeps failing is retried less often: each further failure doubles the wait from the last attempt, up to three days, and one success resets it. Syncing a single company from **Companies** ignores the wait.
- After a sync, a Windows notification counts all new matches in your area within the 60-day posting window, even those ranked below the first 250. The first run only records a starting point. Set `SYNC_NOTIFY_AREA` to `seattle`, `washington`, `all`, or `off`. Use `--no-notify` to skip the notification.
- **Matches** hides postings older than 60 days by default; change **Posted** to see older ones.
- Similar roles from one employer with no shared posting id wait under **Possible duplicates** on Sync Health, where you merge them or keep them apart.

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

This registers two scheduled tasks: **Job Search Sync** every hour, and **Job Search Mail** every 15 minutes, so an assessment invite or interview request reaches you quickly. While the mail task exists, the sync skips its own mail step. Change the timing with `-IntervalHours 2 -MailIntervalMinutes 30`; `-MailIntervalMinutes 0` removes the mail task and hands mail back to the sync. Run the script again after changing either.

Both tasks run under `conhost --headless`, so no window opens. (`-WindowStyle Hidden` is not enough on Windows 11: when Windows Terminal is the default terminal, it opens a window anyway.) Each run's output goes to `data/last-sync.log` or `data/last-mail.log`. The application does not need to be open because the CLI writes directly to SQLite.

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
