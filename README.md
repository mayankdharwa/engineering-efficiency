# Engineering Efficiency

A small, local dashboard for engineering-team efficiency metrics sourced from
[Linear](https://linear.app). Data is downloaded from the Linear API and stored
in a database (SQLite by default, or Postgres such as Supabase); the dashboard
reads only from that database.

**Scope:** Linear download, SQLite/Postgres storage, per-team refresh and delete,
fluid member groups, cycle history, computed cycle metrics (planning efficiency,
velocity, velocity trend, bandwidth, available points, adhoc and unutilized
cost), a **Projects** view with point/cost totals, an **Analytics** view of
the last six cycles, and TanStack Charts visualisations.

The app has four top-level pages: **Cycles**, **Projects**, **Analytics**, and
**Settings**.

## Efficiency model

- A day's work is **2 points**; no issue should exceed 4 points.
- A cycle is **10 working days** (20 points per person) by default, or the
  weekday count between the cycle's start and end. Working days and dates are
  adjustable per cycle (holidays, local calendar). Once dates are edited they
  are marked overridden and a later Linear refresh will not overwrite them.
- Capacity for a person = `(working_days − unavailable_days) × 2` points.
- Only members with **Counts toward capacity** enabled contribute capacity. This
  defaults to active, assignable Linear members (guests and deactivated users are
  excluded automatically) and is editable per member. Non-counting assignees
  still contribute their points to *taken*, with zero capacity.
- **Planning efficiency** = `planned ÷ taken`, where *planned* is work attached to
  the cycle **on or before its first day**. Work attached after the first day is
  **adhoc**.
- **Velocity** = `done ÷ expected`. Per person, `expected` is
  `2 × min(days till today, available days)`, where available days are
  `working_days − unavailable_days` (only `completed` states count as done).
  "Days till today" is capped at the last day of the cycle, so days after a
  finished cycle do not keep lowering velocity.
  100% means they finished 2 points for each day they should have been working.
  Taken is not in the denominator, so a light load pulls velocity down once
  the backlog is gone. Team and group velocity use the same definition rolled
  up: `sum(done) ÷ sum(expected)`. The cycle elapsed % on the dashboard is
  still calendar progress through `working_days`. The current day only counts
  once the configured end-of-day cutoff has passed in the configured working
  timezone. At the end of a person's available days this reduces to
  `done ÷ capacity`; finishing all taken work then equals bandwidth.
- The **velocity trend** plots the same metric at the end of each elapsed working
  day: cumulative points done ÷ `2 × min(elapsed, available days)` per person.
  Days only appear once their cutoff has passed, so the last point equals the
  headline velocity. It is returned per team and per group.
- **Bandwidth efficiency** = `taken ÷ capacity`.
- **Cycle Capacity** = `(gross − leave) ÷ gross`, where gross is
  `working_days × 2` per counting member and leave is `unavailable_days × 2`
  (capped at the cycle's working days). It is the share of capacity left for
  work after planned leave, and follows the group filter.
- **Available points** = leftover capacity (`capacity − taken`). Shown as points
  plus an approximate day count (`points ÷ 2`).
- **Cost of adhoc work** = `(adhoc_points ÷ 2) × man_day_cost`: since a man-day is
  2 points, the adhoc points are converted to man-days and valued at the team's
  man-day cost.
- **Unutilized capacity cost** = `(max(capacity − taken, 0) ÷ 2) × man_day_cost`:
  the value of capacity points that were not allocated to work.
- **Project cost** = `(project_points ÷ 2) × man_day_cost`. Project points exclude
  canceled issues. Projects are synced independently of cycles, so the total can
  include work that spans (or never sat in) a stored cycle.
- Members can be assigned to one **group** per cycle. Groups are fluid team-level
  names with a colour (add, rename, recolour or delete). Group assignment and
  “counts toward capacity” are snapshotted on each cycle and **copied forward**
  when a new cycle is created; planned leave starts at zero on the new cycle.
  The Cycles page recomputes the metrics above per group for the selected cycle.
  **Analytics** charts velocity, bandwidth efficiency, and planning efficiency
  across the last six stored cycles, for the team, each group, and each member.
  Members without a group roll up under *Unassigned*.
- Team-level values are the ratio of team totals (not sums of ratios).
- Issues with no estimate count as 0 points (flagged as *unestimated*); unassigned
  work is included in team totals under an *Unassigned* row.
- **Sub-issues** (Linear issues with a parent) are dropped on both cycle and
  project refresh so nested work is not double-counted.

In the group and per-person tables:

- **Velocity** is red at 90% or below, neutral between 90% and 100% (inclusive),
  and muted red above 100%. Every band except the neutral one is bold.
- **Bandwidth** and **planning efficiency** show the percentage plus the matching
  fraction (`taken/capacity` and `planned/taken`). Values below 100% are amber;
  values above 100% are red; exactly 100% is neutral.

## Delivery flow metrics

Projects move through Linear project statuses: Backlog → Under Consideration →
With Product & Design → PRD Drafted → PRD Complete → Scoped for Sprint →
Engineering Planning → Dev In Progress → Ready for QA → QA In Progress → Ready
for UAT → Release In Progress → Completed, plus **Paused** and **Intermittent
Progress** outside the pipeline. Stages are matched to statuses **by id**, so
renaming a status in Linear keeps its history. Older statuses that are not in
the pipeline still appear in the timeline under the name they had at the time.

- **Sync scope.** A project refresh downloads issues and the activity log for
  projects at PRD Drafted or later, Paused or Intermittent Progress. A
  Completed project is downloaded once after it completes and then left alone
  until it is reopened. Earlier stages keep the summary-only sync.
- All durations are **calendar days**. Time in a stage adds up **every visit**;
  the visit count is shown as “×2”.
- **Solutioning Duration** = time in PRD Drafted. **Engineering
  Waitlist** = PRD Complete. **Planning Duration** = Engineering Planning.
  **QA Waitlist** = Ready for QA. **UAT Waitlist** = Ready for UAT. The
  tiles show the median over projects that have *left*
  the stage; a project still in it shows its time so far, marked “+”.
- **UAT Loop** = each move out of Ready for UAT to an earlier stage, Paused
  or Intermittent Progress. Moves to Release In Progress or Completed do not
  count. The tile averages it over projects that reached Ready for UAT.
- **Lead Time** = first move into Under Consideration → last move into
  Completed. A project that never entered Under Consideration starts when it
  first left Backlog, or at its Linear creation date if it was created past
  Backlog. **Passive** time is Paused + Intermittent Progress; **active** is
  the rest, so lead = active + passive. The tile uses completed projects only.

## Stack

| Layer     | Choice                                                                 |
| --------- | ---------------------------------------------------------------------- |
| Backend   | Python 3.11+, FastAPI, SQLAlchemy 2.0, SQLite / Postgres (psycopg), httpx (Linear GraphQL) |
| Frontend  | React 19, TypeScript, Vite, Tailwind CSS v4, shadcn/ui, TanStack Router / Query / Table / Charts |
| Packaging | `uv` (Python), `pnpm` (Node)                                           |

The UI uses [shadcn/ui](https://ui.shadcn.com) (Base UI primitives) with Tailwind
CSS v4 and an Inter-based amber theme defined in `frontend/src/index.css`. The
preset is tracked in `frontend/components.json`; re-apply it with
`pnpm dlx shadcn@latest apply --preset b6FTt6ua8`.

FastAPI serves both the JSON API under `/api` and the built React SPA.
Every page and API (except `/api/health` and the sign-in endpoints) requires a
session cookie. People sign in with their **Google** account; only verified
accounts on the allowed Google Workspace domain (`peoplebox.ai` by default) get
in, and everyone starts as a **Reader**. The **owner**, named by
`EE_OWNER_EMAIL`, is always an admin and cannot be removed or demoted. Admins
can give others a role under **Settings → App Users**. **Managers** and
**Readers** can open Cycles, Projects, and Analytics but cannot open or change
Settings; Managers can additionally run refreshes, Readers cannot. There are no
passwords: the old username/password accounts are removed on upgrade.

### Setting up Google sign-in

1. In Google Cloud Console → *APIs & Services* → *OAuth consent screen*, make an
   **Internal** app for the Workspace (so only its accounts can use it).
2. *Credentials* → *Create credentials* → *OAuth client ID* → **Web
   application**. Add an authorised redirect URI of
   `<app address>/api/auth/google/callback`, e.g.
   `https://ee.example.com/api/auth/google/callback`, and for local work
   `http://localhost:5173/api/auth/google/callback` (Vite) or
   `http://localhost:8000/api/auth/google/callback`.
3. Set, in `backend/.env` or the environment:

   ```sh
   EE_GOOGLE_CLIENT_ID="…apps.googleusercontent.com"
   EE_GOOGLE_CLIENT_SECRET="…"
   EE_OWNER_EMAIL="you@peoplebox.ai"
   EE_PUBLIC_URL="https://ee.example.com"   # or http://localhost:5173 under Vite
   # EE_GOOGLE_ALLOWED_DOMAIN="peoplebox.ai" (the default)
   ```

   `EE_PUBLIC_URL` must match the redirect URI's origin. Set it on a hosted
   deployment: behind an HTTPS proxy the server sees `http://` addresses, and
   Google refuses a redirect URI that doesn't match. Set `EE_SESSION_SECURE=true`
   there too. Left empty, the app uses the address the request came in on, which
   is fine locally.

## Repository layout

```
engineering-efficiency/
├── Dockerfile
├── .dockerignore
├── backend/
│   ├── app/
│   │   ├── main.py           # FastAPI app + SPA hosting
│   │   ├── config.py         # settings (EE_* env vars)
│   │   ├── auth.py           # Google sign-in, roles + signed session cookies
│   │   ├── app_settings.py   # working timezone / cutoff preferences
│   │   ├── database.py       # engine / sessions / cross-dialect migrations
│   │   ├── models.py         # User, LinearConfig, Team, Issue, Cycle, Project, ...
│   │   ├── schemas.py        # Pydantic API schemas
│   │   ├── linear_client.py  # Linear GraphQL client
│   │   ├── metrics.py        # cycle efficiency metric computation
│   │   ├── projects.py       # project point / cost totals
│   │   ├── sync.py           # download + upsert (teams, cycles, projects)
│   │   ├── transfer.py       # secret-free DB snapshot export / import
│   │   ├── cycles.py         # cycle settings + membership snapshots
│   │   ├── costs.py          # per-team currency / man-day cost
│   │   ├── group_colors.py   # group colour palette + hex validation
│   │   └── routers/          # auth, config, settings, teams, cycles, groups, costs, stats, projects
│   ├── data/                 # SQLite database (gitignored)
│   └── pyproject.toml
└── frontend/
    ├── src/
    │   ├── api.ts            # typed API client
    │   ├── types.ts          # shared API types
    │   ├── router.tsx        # TanStack Router routes (login, Cycles, Projects, Analytics, Settings)
    │   ├── index.css         # Tailwind v4 + shadcn theme tokens
    │   ├── lib/              # formatting, timezone, groups, project-state, table helpers
    │   ├── hooks/            # app settings + shared config team selection
    │   ├── pages/            # LoginPage, DashboardPage (Cycles), ProjectsPage, AnalyticsPage, ConfigLayout
    │   ├── components/       # charts, tables, settings panels, ...
    │   └── components/ui/    # shadcn/ui primitives
    ├── components.json       # shadcn configuration / preset
    ├── vite.config.ts        # dev proxy /api -> :8000, Tailwind, @ alias
    └── package.json
```

## Prerequisites

- [`uv`](https://docs.astral.sh/uv/) and Python 3.11+
- Node.js 20+ and [`pnpm`](https://pnpm.io/)

## Getting started (development)

Run the backend and the Vite dev server in two terminals.

**Terminal 1 — backend:**

```sh
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000
```

**Terminal 2 — frontend:**

```sh
cd frontend
pnpm install
pnpm dev
```

Open <http://localhost:5173>. Vite proxies `/api/*` to the backend on `:8000`.
Set `EE_PUBLIC_URL="http://localhost:5173"` so Google returns to Vite, then
**Sign in with Google**.

## Running as a single server (production-style)

```sh
cd frontend && pnpm install && pnpm build
cd ../backend && uv sync && uv run uvicorn app.main:app --port 8000
```

Open <http://localhost:8000>. FastAPI serves the built SPA from
`frontend/dist`, with a fallback to `index.html` for client-side routes.
Sign in with Google (see *Setting up Google sign-in*).

## Running with Docker

Build the image from the repository root:

```sh
docker build -t engineering-efficiency .
```

Run it with the SQLite data directory mounted so the database (including the
Linear API key) survives container restarts. The image stores the database at
`/data/engineering_efficiency.db`; bind-mount `backend/data` onto `/data`:

```sh
mkdir -p backend/data
docker run --rm -p 8000:8000 \
  -v "$(pwd)/backend/data:/data" \
  engineering-efficiency
```

Open <http://localhost:8000>. On the host the database is
`backend/data/engineering_efficiency.db` (the same gitignored folder used by a
local backend). A different host directory works the same way, as long as it is
mounted at `/data`.

## Using the app

1. Open the app and **Sign in with Google** using your Workspace account. The
   owner (`EE_OWNER_EMAIL`) is an admin from the first sign-in; everyone else
   starts as a reader. Import / export never includes accounts. Under
   **Settings → App Users**, an admin can make people **Admin** (full
   access), **Manager** (Cycles, Projects, and Analytics, can run refreshes),
   or **Reader** (Cycles, Projects, and Analytics only), including people who
   have not signed in yet. Removing someone only clears their role.
2. Create a Linear **personal API key**: Linear → *Settings* → *Security & access*
   → *Personal API keys*.
3. Open **Settings**, pick **Linear Setup** in the side panel, paste the key,
   and click **Save & validate**. The key is stored only in your local SQLite
   database.
4. Still in **Linear Setup**, click **Import teams** to fetch the team list. Teams
   that Linear reports as archived/deleted, or that have cycles disabled, are
   skipped. Then **Refresh** a team to download its **current cycle's** issues and
   membership into SQLite. Refreshing replaces the stored issues for that cycle,
   so only the active cycle is rewritten. **Delete** removes a team and all of
   its local data, including projects (Linear is untouched).
5. In **Settings → Time Configuration**, set the **working timezone** and
   the **hour after which the current day counts as elapsed** (default 7 PM). A
   day is only treated as elapsed once that local time has passed, so velocity
   isn't measured against a day that is still in progress.
6. In **Settings → Cycle Configuration**, confirm the cycle dates pulled
   from Linear (or override them) and the number of working days if the cycle
   contains holidays. When Linear moves a team on to a new cycle, **Refresh** is
   blocked until its current cycle is finalized: use **Finalize Cycle** on this
   page to freeze it (the data is kept for history), then refresh the team to
   download its new cycle. Each team is finalized independently. Finalized cycle
   dates, working days and member snapshots are locked.
7. In **Settings → Groups**, add as many **groups** as you need (e.g.
   Backend, Frontend, QA) and pick a colour for each. A group still referenced
   by a finalized cycle cannot be deleted.
8. In **Settings → Team Configuration**, set the team's **Cost
   Configuration** (currency symbol — `€`, `$` or `₹` — and man-day cost), then
   under **Team Members** assign each person to one of those groups, untick
   anyone who shouldn't count toward capacity (non-developers, people not on
   this cycle), and set **unavailable days** (planned leave) for the current
   cycle. The next cycle copies groups and capacity; leave starts at zero.
9. Open **Cycles**, pick a team and a **cycle** (defaults to the current one;
   finalized cycles stay available for history). Use the **group filter** (All
   groups or any combination) at the top to scope the cards, charts and tables.
   Review the metric cards (**planning**, **velocity**, **bandwidth**, **adhoc
   points**, **cost of adhoc work**, **unutilized capacity cost**), the
   per-person charts (capacity vs taken, velocity with 100% / 85% guides,
   planned vs adhoc), the **velocity trend** line, the **group breakdown**
   table, the **per-person** table, and the **Issues** table (tick **Show done**
   to include completed issues; the Project column is shown here). Click any
   column header to sort a table. Shared metric columns are bandwidth, available
   points, velocity, adhoc points and planning efficiency.
   Zero unavailable days and non-positive available points render as a dash.
10. Open **Analytics** and pick a team. The page shows velocity, bandwidth
    efficiency, and planning efficiency for the last six stored cycles: team
    and group bars for each cycle, and a member heatmap. The numbers use the
    same definitions as Cycles, including the working timezone and day cutoff.
11. Open **Projects** and pick a team. **Refresh** downloads that team's Linear
   projects and their issues (a separate sync from cycle refresh; archived
   projects are not kept). The headline tiles are the delivery-flow metrics
   (see *Delivery flow metrics* below), followed by **Waiting now**: the
   projects sitting in PRD Complete, Ready for QA and Ready for UAT, one
   column per stage, longest wait first. The **stage filter** beside Refresh
   picks which projects every card below it lists: Project details, the
   stage timeline and stage durations. It filters by
   pipeline stage (from the project's Linear status, as mapped under
   **Settings → Project Stages**), grouped as **Product**
   (Backlog to PRD Complete), **Engineering** (Paused and Intermittent
   Progress, then Scoped for Sprint to Release In Progress), **Completed** and
   **Other** (Canceled, statuses outside the pipeline, Excluded). Ticking a
   group picks all of its stages; each stage can also be picked alone. It
   defaults to PRD Drafted, PRD Complete and all of Engineering. The
   headline tiles and Waiting now ignore it. **Project details** shows where
   each project is: Stage, Due Date, **Product Start** (start of lead time),
   **Eng Start** (the latest move into Engineering Planning, or the first into
   Dev In Progress for a project that skipped it), **QA Start** (the first move
   into Ready for QA, or QA In Progress if it skipped that), **Done** (when a
   completed project was completed) and **Progress** (percent of points done,
   with done/total points). A due date is the outcome of Engineering Planning:
   it shows from Scoped for Sprint on, and a missing one is flagged from Dev In
   Progress on (not while Paused or Intermittent). Product-stage projects show
   a dash for Due Date, Eng Start and QA Start. The person-load chart orders
   bars by Eng Start. Linear's own project start date is not shown. Select a
   row to inspect that project's issues (**Show done** defaults on).
   Canceled issues stay in the issue list but are excluded from points and cost.
   The **Stage timeline** draws one line per project in calendar time, from the
   start of its lead time to completion (or today), coloured by product,
   waiting, engineering, passive and other time. Every due date the project has
   had sits on the same row: **S** marks the start of lead time, **D** the
   current due date, open dots are earlier ones, and a dotted line above the
   row marks a due date that was pulled in (moved earlier). A check marks
   completion and a dashed line marks today; for an open project a grey dashed
   line runs on from today to a due date still ahead. The date range fits most
   projects: a start date past the usual outlier fence (1.5 spreads before the
   lower quartile), or a due date very far ahead (3 spreads), is cut at the edge
   and labelled there, and **Show full range** brings it back. Sort by lead
   time, lead start, current due date or name.
   Stage chips are the same in both tables. Product is sky: outline for
   Backlog, Under Consideration, With Product & Design and PRD Drafted, filled
   for PRD Complete. Engineering is outline while queued and filled while being
   worked on: brick outline for Paused and Intermittent Progress, violet for
   building (Engineering Planning, then Dev In Progress) and green for checking
   and shipping (Scoped For Sprint, Ready for QA and Ready for UAT, then QA In
   Progress and Release In Progress). Completed is the solid primary chip. The
   Stage column sorts in that pipeline order.
   **Stage durations** is the per-project table of stage times (no Stage
   column; Project details has it), with CSV export. A value is
   amber when it is slower than 9 in 10 projects that finished that stage, once
   at least 10 have.
   Selecting a project adds its **Stage history** to the detail card. Which
   Linear status backs each stage is set under **Settings → Project Stages**
   (matched by name until changed).
12. To share a local copy, open **Settings → Import / Export**. **Download
    export** writes a zip containing a JSON snapshot of teams, cycles, issues,
    groups, costs, projects and settings. The Linear API key, login account,
    and any other secrets are never included. The other person imports that
    zip — or an older unpacked `.json` file — on the same page. Their existing
    Linear key and login are left alone, and they can save their own key under
    **Linear Setup**. Import replaces shareable local data. The file must match
    this app's schema version (currently 5).

> Cycle refresh downloads only the team's **active** Linear cycle. Earlier
> finalized cycles stay stored and can be opened from the cycle picker. Each
> issue points at a `cycles` row and records when it was attached
> (`added_to_cycle_at`), which is how adhoc work is detected.
>
> Project refresh is independent: it rewrites `projects` / `project_issues` and
> does not touch cycle history.

## API reference

| Method | Path                        | Description                                  |
| ------ | --------------------------- | -------------------------------------------- |
| GET    | `/api/health`               | Liveness check (unauthenticated)             |
| GET    | `/api/auth/status`          | Signed-in email and role; whether Google sign-in is set up |
| GET    | `/api/auth/google/start`    | Redirect to Google's account picker          |
| GET    | `/api/auth/google/callback` | Google returns here; sets the session cookie |
| POST   | `/api/auth/logout`          | Clear the session cookie                     |
| GET    | `/api/auth/me`              | The signed-in email and role                 |
| GET    | `/api/users`                | List accounts (admin)                        |
| POST   | `/api/users`                | Give an email a role before first sign-in (admin) |
| PATCH  | `/api/users/{id}`           | Change a role (admin; not the owner)         |
| DELETE | `/api/users/{id}`           | Remove an account (admin; not self / owner / last admin) |
| GET    | `/api/config`               | Current Linear connection status             |
| PUT    | `/api/config`               | Save + validate a Linear API key             |
| POST   | `/api/config/test`          | Re-test the saved connection                 |
| GET    | `/api/config/export`        | Download a zip snapshot (Linear key omitted) |
| POST   | `/api/config/import`        | Replace shareable local data from JSON or zip |
| GET    | `/api/settings`             | Working timezone + end-of-day cutoff         |
| PUT    | `/api/settings`             | Update the working timezone / cutoff         |
| GET    | `/api/teams`                | List locally stored teams                    |
| POST   | `/api/teams/import`         | Fetch the team list from Linear              |
| POST   | `/api/teams/{id}/refresh`   | Download the team's current-cycle issues    |
| DELETE | `/api/teams/{id}`           | Delete a team and its locally stored data   |
| GET    | `/api/teams/{id}/issues`    | List stored issues (paginated; `?cycle_id=` to pick a cycle) |
| GET    | `/api/teams/{id}/sync-runs` | Recent sync history for a team               |
| GET    | `/api/teams/{id}/cycles`    | List stored cycles (name, dates, current/finalized) |
| GET    | `/api/teams/{id}/cycle`     | Cycle dates, working days, groups, members (`?cycle_id=`) |
| PUT    | `/api/teams/{id}/cycle`     | Update working days, dates, member leave/counting/group |
| POST   | `/api/teams/{id}/cycle/finalize` | Finalize the current cycle; optional issue sync; load next cycle when Linear has one |
| GET    | `/api/teams/{id}/groups`    | List a team's member groups                  |
| POST   | `/api/teams/{id}/groups`    | Add a member group (optional colour)         |
| PUT    | `/api/teams/{id}/groups/{groupId}` | Rename or recolour a member group     |
| DELETE | `/api/teams/{id}/groups/{groupId}` | Delete a group (blocked if a finalized cycle still uses it) |
| GET    | `/api/teams/{id}/cost`      | A team's currency symbol and man-day cost    |
| PUT    | `/api/teams/{id}/cost`      | Update a team's currency symbol and man-day cost |
| GET    | `/api/teams/{id}/stats`     | Computed efficiency metrics (`?cycle_id=` to pick a cycle) |
| GET    | `/api/teams/{id}/analytics` | Velocity, bandwidth, and planning for the last six cycles |
| GET    | `/api/teams/{id}/projects`  | Stored projects with points, cost, due-date history and nested issues |
| POST   | `/api/teams/{id}/projects/refresh` | Download the team's Linear projects and their issues |
| GET    | `/api/settings/project-stages` | Delivery-flow stages and the Linear status each one uses |
| PUT    | `/api/settings/project-stages` | Pick the status for one or more stages (`null` = match by name) |

Omitting `cycle_id` uses the team's current cycle. Every route except
`/api/health` and the public `/api/auth/*` endpoints requires the session
cookie from login. Refresh endpoints (`.../refresh` and
`.../projects/refresh`) require the **manager** or **admin** role. Settings
writes, Linear connection, import/export, and user management also require the
**admin** role. Interactive docs at `/docs` (and `/redoc`, `/openapi.json`) are
behind login.

## Database

Database access goes through SQLAlchemy, so the app runs on SQLite (the default)
or Postgres. The SQLite file lives at `backend/data/engineering_efficiency.db`
(gitignored). On startup the app creates missing tables and backfills newly added
columns; legacy SQLite databases are also migrated up to schema version **5**.
Tables:

- `users` — people who signed in with Google (or were given a role first): the
  email (in the `username` column), and an `admin`, `manager` or `reader`
  role. The owner is seeded from `EE_OWNER_EMAIL`. Not included in export.
- `linear_config` — the saved API key and resolved viewer/org info (singleton).
  Not included in export.
- `app_settings` — the working timezone and end-of-day cutoff used by the metrics
  (singleton).
- `teams` — teams imported from Linear, with last-synced time and a pointer to
  the current cycle. `issue_count` is the last refresh's current-cycle count.
- `cycles` — first-class per-team cycles (Linear id, name/number, dates,
  working-days override, `dates_overridden`, finalize timestamp).
- `issues` — issues per cycle, uniquely keyed by `(cycle_id, linear_id)` so
  carry-over work can exist on consecutive cycles. Each row stores state,
  assignee, project, `added_to_cycle_at`, estimates, Linear timestamps, and the
  raw JSON payload.
- `team_members` — the team's Linear membership (identity, active/assignable).
- `member_groups` — the per-team groups members can be assigned to, including a
  hex colour.
- `cycle_memberships` — per-cycle snapshot of group, capacity flag and leave.
  Group and capacity are copied into a new cycle; leave starts at zero.
- `team_costs` — the per-team currency symbol and man-day cost used to value
  work.
- `projects` — Linear projects for a team (non-archived). Synced independently
  of cycles.
- `project_issues` — the current issue snapshot on each project. Separate from
  cycle `issues` so a project refresh never rewrites cycle history.
- `project_due_date_changes` — target-date changes from each project's Linear
  activity log. Replaced on project refresh.
- `project_status_changes` — status changes from the same activity log (status
  id plus the name it had at the time). Replaced on project refresh.
- `project_statuses` — the workspace's Linear project statuses, refreshed on
  every project refresh; the delivery-flow stage map points at these by id.
- `sync_runs` — audit log of every import/refresh (`teams`, `issues`, or
  `projects`).
- `schema_version` — records the applied local schema version. Not included in
  export.

> Refreshing a team replaces only its **active cycle's** issues; earlier cycles are
> retained. Cycle settings and per-member availability/counting flags are
> preserved across refreshes; members no longer returned by Linear are dropped.
> Project refresh replaces that team's project snapshot only.

### Using Postgres / Supabase

Postgres works without code changes — point `EE_DATABASE_URL` at a Postgres
connection string and the bundled `psycopg` driver is used:

```sh
EE_DATABASE_URL="postgresql://postgres.<ref>:<password>@<host>:5432/postgres"
```

In Supabase, copy this from **Project Settings → Database → Connection string**.
A bare `postgresql://` (or the legacy `postgres://`) URL is rewritten to
`postgresql+psycopg://` automatically; an explicit driver suffix is left as-is.

- Use the **Session pooler** (port 5432) for a long-running server. The
  **Transaction pooler** (port 6543) is detected and switched to `NullPool` with
  prepared statements disabled, since PgBouncer reuses backends per transaction.
- Connect as the `postgres` role from the connection string: it owns the tables
  and bypasses row-level security. Do not expose the connection string.
- Set `EE_SECRET_KEY` when the database is remote — otherwise the session-signing
  key is written to a local file that does not survive redeploys.
- On a fresh database the app creates the whole schema. Existing SQLite data can
  be moved across with **Import / Export** (export from SQLite, import into
  Postgres); explicit ids are reinserted and the auto-increment counters are
  advanced afterwards.

> Cycle refresh is **blocked** when Linear's active cycle differs from the cycle
> stored locally and that cycle has not been finalized, so work can't be silently
> discarded. Finalize it first (below).

### Cycle history and finalization

Cycles are finalized **per team**, since teams can be on different cycle
schedules. **Settings → Cycle Configuration → Finalize Cycle** marks the
selected team's current cycle (`cycles.archived_at`) as finished and keeps its
issues, cycle row, planned leave and sync history in the same database. The
confirm step can **sync issues from Linear before closing** (issue state and
estimates only — dates, working days, and member leave are unchanged). When
Linear already has a newer active cycle, finalize also **loads that next
cycle** automatically; otherwise use **Refresh** on the team later. Earlier
cycles stay queryable from the Cycles page cycle picker (`?cycle_id=` on
stats/issues). Finalized cycle dates, working days and leave are locked. No
files are copied and there is no app-wide switch.

> Deleting a team removes its row and all of its child data (issues, cycles,
> projects, members, groups, costs); its sync history is kept but detached.
> Linear is not affected — re-import and refresh to bring the team back.

## Configuration

Backend settings are overridable via `EE_`-prefixed environment variables (see
`backend/.env.example`), e.g. `EE_DATABASE_URL`, `EE_FRONTEND_DIST`,
`EE_LINEAR_API_URL`, `EE_CORS_ORIGINS`, `EE_SECRET_KEY`, `EE_SESSION_SECURE`.
`EE_DATABASE_URL` accepts a SQLite URL or a Postgres/Supabase connection string.
When `EE_SECRET_KEY` is unset, a signing key is written next to the SQLite file
as `.session_secret`; set it explicitly when the database is remote.

Metric timing — the working timezone and the hour after which the current day
counts as elapsed — is configured in the app under **Settings → Time
Configuration** and stored in the `app_settings` table. The timezone is used for
every date-based calculation and for displaying dates/times across the app,
including the cycle start/end date pickers.

## Notes

- Cycle metrics default to the team's current cycle. The Cycles page cycle
  picker can open a finalized cycle; groups and capacity still reflect that
  cycle's snapshot. Each team rolls over independently.
- A null estimate counts as 0 points but is surfaced as *unestimated*.
- Two-way sync is out of scope: this app only reads from Linear.
- Cycle refresh and project refresh are separate downloads. Neither writes back
  to Linear.
- **Import / Export** shares the local SQLite snapshot, not a live Linear
  connection. Downloads are a zip containing JSON; import accepts that zip or
  a plain `.json` file. The Linear API key and accounts are never written
  into the file; the importer keeps whatever key and accounts it already has. Exports that do not match schema version 5 are rejected.
