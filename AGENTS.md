# Agent guide

A personal job-search tracker: it watches company job boards and public listing feeds, ranks postings against a candidate profile, and records applications and their outcomes. Next.js 16 (app router) over a local SQLite database. One user, no sign-in.

## See what is going on

Use the read-only command first; it needs no running server and prints JSON:

```sh
npm run agent -- status                      # today's numbers, sync health, leads, mail to confirm
npm run agent -- matches --limit=20 --area=washington   # --size=smaller hides the ~50 largest employers
npm run agent -- applications --open         # submitted, no outcome yet
npm run agent -- mail                        # assessments/interviews to act on; replies to confirm
npm run agent -- leads --entry --limit=30    # companies hiring or newly funded
npm run agent -- hn --area=local --thread=all   # HN "Who is hiring?" posts: roles, pay, where to apply, links
npm run agent -- companies --active
npm run agent -- health                      # failing or stale boards
npm run agent -- job 12345                   # one posting: description, requirements vs approved facts, contacts
npm run agent -- referrals                   # next referral step per company: find, write, follow up, answer
npm run agent -- targets                     # target companies, saved people, LinkedIn search links
npm run agent -- facts                       # approved resume facts (the only claims drafts may make)
npm run agent -- funnel --by=channel         # response rates by source, channel, role type, variant, outreach
npm run -s agent -- brief                    # Markdown digest for a phone assistant
```

Flags are listed at the top of `scripts/agent.ts`. If the dev server is running (`npm run dev`, port 3000), the same data is under `/api/*` (for example `/api/today`, `/api/recommendations?status=active`, `/api/leads`, `/api/hn`).

## How it works

| Piece | Where |
| --- | --- |
| Company boards (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, custom) | `src/lib/job-board-sync.ts`; companies in `monitored_companies`; every Workday request goes through `src/lib/workday-lane.ts` (one at a time; a 429 or challenge pauses that server group, such as `wd5`, for two hours or more) |
| Listing feeds (Simplify GitHub lists, Getro, Adzuna, USAJOBS) | `src/lib/discovery-sync.ts`, `src/lib/feed-adapters.ts` |
| Storage, dedupe, recommendations | `src/lib/job-store.ts`, `src/lib/canonical-jobs.ts`; schema in `src/lib/db-schema.ts` |
| Ranking and eligibility | `src/lib/match-rank.ts`, `src/lib/job-scoring.ts` (role gate; blocked defense, staffing and consulting employers), `src/lib/eligibility.ts`, `src/lib/employer-size.ts` |
| Applications and outcomes | `src/lib/applications.ts`; outcomes from email in `src/lib/mail-outcomes.ts`, `src/lib/mail-inbox.ts`; assessment and interview requests in `src/lib/mail-alerts.ts`; applications seen in mail but never logged in `src/lib/mail-unlogged.ts` |
| Leads (HN "Who is hiring?", SEC Form D) and pasted job links | `src/lib/company-signals.ts`, `src/lib/job-links.ts`, `src/lib/ats-links.ts`; page `/leads` |
| Hacker News posts in full, with where to apply | `src/lib/hn-hiring.ts`; page `/hn` |
| Target companies and people searches | `src/lib/targets.ts`; page `/targets` |
| Referral plan (the panel on Matches), drafts and connection notes | `src/lib/referrals.ts`, `src/lib/outreach.ts`, `src/lib/connection-note.ts` |
| Pages | `src/app/*` (Matches is `/companies`) |
| Scheduled sync | `scripts/sync.ts` hourly and `scripts/check-mail.ts` every 15 minutes, as headless Windows scheduled tasks (`scripts/register-scheduled-sync.ps1`); output in `data/last-sync.log`, `data/last-mail.log` |

`README.md` describes every feature from the user's side.

## Rules

- **The real database is `data/job-search.sqlite`.** Opening it (any script, test excluded, or the dev server) applies pending migrations from `drizzle/` and `src/lib/data-migrations.ts`. Back it up before changing either, and try changes against a copy: `JOB_SEARCH_DB_PATH=<copy> npx tsx ...`. The scheduled tasks will apply a new migration on their own within 15 minutes.
- **Write commands take a dry run first.** `npm run mail:check -- --dry-run`, `npx tsx scripts/import-reviewed-linkedin.ts <file>` (add `--write` only after review). Never mark applications, dismiss roles, or record outcomes the user did not ask for.
- **The repository is public.** Personal data stays in gitignored files: `data/`, `.env.local`, `application-profile.local.json`, `output/`, `tmp/`. Test fixtures use fictional people and companies. Do not commit names, emails, schools, or local paths.
- **No staffing or consulting employers.** The user will not work for agencies, IT outsourcers or consultancies; do not suggest them or add their boards. They are blocked in `src/lib/job-scoring.ts`.
- **Respect site terms.** Only public APIs and the employers' own boards are fetched. Do not add scrapers or browser automation for TrueUp, Simplify's signed-in pages, LinkedIn, or Meta's careers site; their terms forbid automated access. SEC requests must send `SEC_USER_AGENT` and stay under 10 per second.
- **Checks:** `npm test` (uses a temporary database), `npm run lint`, and a typecheck of `src/` and `scripts/` only: plain `tsc` also reads `.next/` generated types and can pass falsely while a dev server is writing them.
