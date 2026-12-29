# xeplr-monitor — map

A xeplr app (made with `@xeplr/cli`): `api/` (Node, `@xeplr/base-apis`, sign-in by `@xeplr/auth`) and
`ui/` (React + Vite, `@xeplr/ui-account`). **Home** shows the server (memory GB, CPU, disks, uptime);
**Monitor** shows and controls systemd services; **Backup connections** + **Jobs** back up databases
and its own data folder to S3 or a Google Drive shared drive with `@xeplr/backups`, run by `@xeplr/jobs`. The pages are
`@xeplr/ui-monitor`'s / `@xeplr/ui-jobs`' — this app only mounts them. Read README.md first (how it works, who may do what, the deploy).

## Where things are
- `api/setup.schema.js` — `@xeplr/setup` schema from `env.required.js` (generated keys + FIRST_LOGIN, encrypted logins from `DB_HOST`…, links from `SERVER_NAME`, `email` feature); `envFileFor()` = `shared/production.env` under `releases/`, else `api/<NODE_ENV>.env`
- `api/bin/auth.js` — sign-in entry (the `xeplr-monitor-auth` unit): `waitForSetup`, `restartOnChange` (production), `ensureDatabaseFor(AUTH_DB_NAME)`, `@xeplr/auth` `boot()`
- `api/routes/appSettings.js` — `/api/app-settings` (`settingsRouter`, `requireApi` + Super Admin, audit → `settings_audit`, `migrations/0003`); `api/migrations-auth/0009_app_settings.sql` (system scope, Super Admin only)
- `api/bin/www` — boot: `checkEnv({ setup })` + `setup.verify` → setup mode (`app.setupMode`) | `ensureDatabaseFor(DB_API)`, `registerApplication('xeplr-monitor')`, own migrations, `db/setup`, `lib/jobs.start()`, `app()`
- `api/app.js` — `buildApp(extra, { setup })`: `createApp` with `setup`, `auth.publicPaths: ['/health']`, `/api/app-settings`, then `routes.mounts()`; every entry `{ router, catalog }` so base-apis registers it with auth at startup; `setupMode()`; `./routes` required lazily (jobs' router needs its connection)
- `api/routes/index.js` — `/health` (public), `/`, `/whoami`; `mounts()` = `/api/monitor/connections` (`@xeplr/backups` router + `backups.catalog`, audited), `/api/monitor` (`routes/monitor.js`), `/api` (`@xeplr/jobs` router + `jobs.catalog`, `requireApi('List jobs')`…), `/`
- `api/routes/catalog.js` — what this app registers with auth: `base`, `monitor`, `appSettings`; each route with its group and its `requireApi` name as `label` (auth copies that row's grants onto the path row)
- `api/routes/monitor.js` — `API` name map + `requireApi()` per route: `/settings`, `/host`, `/services` CRUD, `/services/:unit/:action`, `/logs`, `/logs/live` (SSE), `/audit`, `/services/:unit/doing` (threads + running requests), `/services/:unit/history`, `/history`, `/traffic` (`history()` wraps base-apis `stoppable`); `change()` writes the audit row
- `api/lib/systemd.js` — `status`, `act`, `logs`, `follow`, `processes`, `threads` (per-thread CPU from `/proc/<pid>/task`, main thread = JavaScript), `unitName()` check; `run()` = execFile argument lists, never a shell
- `api/lib/host.js` — `stats()` from `/proc` + `statfs` (`meminfo`, `memoryOf`, `cpuUse`, `disks`)
- `api/lib/services.js` — watched services + audit (`all`, `add`, `edit`, `remove`, `audit`, `recentAudit`); `api/models/index.js` — `MonitoredService`, `MonitorAudit`
- `api/lib/running.js` — `running(unit, st)`: requests started and not finished, from `@xeplr/logs` 1.1 numbered lines (`→ … #n` without `← … #n`; `⇢ … #n stream` marks a live channel, `stream: true`); per unit a journal cursor + the open ones (reads only new lines; a new main pid starts again)
- `api/lib/stats.js` — the history: `record()` (the `monitor-sample` job: `serviceRow` from `systemd.status`, `serverRow` from /proc, `systemd.readNew` from `readFrom()`'s cursor → `tally()` → `saveRead()`), `prune()` (30 days), `serviceHistory`/`serverHistory`/`traffic` (steps by `stepOf`, raw SQL held to the stopper's connection by `onConnection`); `hitOf`/`pathOf` read `@xeplr/logs` request lines
- `api/lib/jobs.js` — `migrate()` (DB_JOBS made + jobs' migrations, backups' table in DB_API), `start()`: `jobs.init({defaultActions:false, resolveConnection: backups.resolveConnection})`, `backups.register(jobs)`, the two stats actions + `keepSchedule` system jobs (`xeplr-monitor-sample` every minute, `xeplr-monitor-prune` daily), `startScheduler({intervalMs:10000})`
- `api/migrations/` (own tables), `api/migrations-auth/` (`apis`/`menus` rows + role grants), `api/env.required.js`
- `ui/src/App.jsx` — routes `/home`, `/monitor`, `/connections`, `/settings/app` (`@xeplr/ui-setup` `AppSettingsPage`), ui-jobs pages; settings menu Admin + App settings; `drawerItems` by key; `ui/src/api/monitor.js` — `createMonitorApi({fetch: authFetch, stream: authEventStream, base:'/api/monitor'})`; `ui/pages.json` — web-only pages with reasons
- `.claude/settings.json` — Claude Code PreToolUse hook → `xeplr-factory guard` (`@xeplr/ui-factory`): asks the person before UI is drawn by hand; `.claude/agents/ui-builder.md` — this app's UI agent; `.githooks/pre-commit` — `xeplr-factory pages ui --check` (fails on an unlisted route). Not published (`files`).
- `package.json` — published to npm as `@xeplr/monitor`, READY TO RUN: the API's dependencies are the package's (`api/package.json` = dev scripts only), `files` = deploy/, api/ (no tests/env/logs), `ui/dist/` (built by `prepack` → `build:ui`; `ui/.npmignore` exists because `ui/.gitignore` drops dist), `npm-shrinkwrap.json` (copied from the lock by release.yml after the bump: the server gets the tested versions). `bin` `xeplr-monitor` = deploy/deploy.js. Released by `.github/workflows/release.yml` on every merge to main (patch; minor/major by dispatch)
- `deploy/bin-of.cjs` — a package's command path, found from the API like Node does (`<dir>/node_modules/<pkg>` upward); install.sh runs xeplr-migrate, xeplr-auth-migrate, dotenv through it
- `deploy/deploy.js` (the installer, run on the server itself — no remote deploy: the questions, then install.sh as root with `XM_SOURCE_DIR` = its own folder; `--update` asks nothing), `deploy/install.sh` (as root, on the server), `deploy/settings.cjs` (the deploy's answers into `production.env`, then `@xeplr/setup` `prepare()` with `api/setup.schema.js`; exit 3 = setup page needed), `deploy/control.sh` (the one sudo command)

## Flow
UI page (`@xeplr/ui-monitor`) → `ui/src/api/monitor.js` → `/api/monitor/services/:unit/restart` → `requireApi(API.control)` → `systemd.act()` → `sudo -n` + `MONITOR_CONTROL_COMMAND` (`/usr/local/libexec/xeplr-monitor-control`, set by `deploy/settings.cjs`; `deploy/control.sh` re-checks) → `services.audit()`. `MONITOR_SUDO` = actions | all | none (`systemd.configure()`, called in `routes/monitor.js`).
Backups: Jobs page → `/api/jobs` → `@xeplr/jobs` scheduler → `backup-database` / `backup-folder` (`@xeplr/backups`) → `db-dump` / `folder-archive` / `s3-upload` or `drive-upload` (`@xeplr/actions`).

## To change X, edit Y
- A route → `api/routes/monitor.js` with `requireApi('<name>')` + name in `API`, AND its line in `api/routes/catalog.js` (group + `label`), AND its `apis` rows (label name and `METHOD /api/monitor/...` path, group) + role grants in a new `api/migrations-auth/000N_*.sql`, same change (`apiRoleMappings.test.cjs` / `catalog.test.cjs` fail otherwise)
- A new router → mount it in `routes/index.js` `mounts()` as `{ router, catalog }` (a package's own `catalog`), never inside another router — a route nested in a router is registered under no path
- How a service is read or controlled → `api/lib/systemd.js` (names checked by `unitName`)
- Backups (what a run does, the logins, the router) → `@xeplr/backups` repo, released first; this app only starts jobs (`api/lib/jobs.js`) and mounts the router (`api/routes/index.js`)
- Home numbers → `api/lib/host.js` (match what `free`/`df` show)
- What the history records or how it reads back → `api/lib/stats.js` (+ a new `migrations/000N_*.sql` for a column); how often → the cron in `lib/jobs.js` `keepSchedule`; how long kept → `KEEP_DAYS`; the charts → `@xeplr/ui-monitor` `historyFormat.js`
- Watched services / audit log tables → `api/lib/services.js`, `api/models/`, new `api/migrations/000N_*.sql` (never edit an applied one)
- What a page shows or does → `@xeplr/ui-monitor` repo, not here (`ui/src/pages/*.jsx` only mount it)
- A side-rail item → `ui/src/App.jsx` `drawerItems` by **key** + its `menus` row in `migrations-auth` (same key exactly — unknown keys are dropped silently)
- Production settings → `api/setup.schema.js` (how each gets a value), `deploy/settings.cjs` (the deploy's answers) and `api/production.env.example` (every name, no values) — keep them the same; a new required one goes in `env.required.js` AND `setup.schema.js`
- The install → `deploy/install.sh`, `deploy/deploy.js`

## Rules and traps
- A release is `npm install` of the package (`$PKG` = releases/<t>/node_modules/@xeplr/monitor) with links `api`, `ui` beside it; never copy or build on the server. Paths to a dependency are found at run time (`bin-of.cjs`, `setup.schema.js` `packageDir`/`authMigrations`), never `api/node_modules/...` — the packages sit beside the package. bin/auth.js sets XEPLR_AUTH_MIGRATIONS from `authMigrations()` itself (a stored path could name another release). Its order is jobs', backups', then the app's: an app file may grant a package's rows (0011), which exist only after the package's file ran (`test/authMigrations.test.cjs` runs them into an empty database). `envFileFor` walks up to `releases/` (both layouts).
- The services run as `xeplr-monitor`: their Node is `SERVICE_NODE` in install.sh, the first of the caller's Node, /usr/bin/node, /usr/local/bin/node that THAT user can run (nvm's in /root fails with 203/EXEC "Permission denied"). Never write the caller's `$NODE` into a unit.
- Published to npm: a new top-level folder the install needs goes into `package.json` `files`, and nothing secret or local may match it (`npm pack --dry-run` before a release; `*.env` in api/ is excluded, `ui/.env` holds only dev ports). Install/update docs use `npx @xeplr/monitor`, never git clone (servers reach npm, not GitHub).
- App settings (`settings:app`) is the one group mapped to Super Admin alone — `system` scope; the mapping test allows only those.
- The deployed env file is owned by `xeplr-monitor` (600, folder 700): the setup page and App settings rewrite it atomically. Never print a secret, the setup code or FIRST_LOGIN.
- Auth runs `AUTH_ROUTES=closed` (`setup.schema.js`, `production.env.example`): a route with no `METHOD /path` row or no role is 403 for everyone. Every route has that row in migrations-auth (`0013_every_route.sql`), not only via startup registration; `catalog.test.cjs` fails on a gap.
- Every route has its `apis` row, group and role grants in the same change. Super Admin and CompanyAdmin get everything; Admin everything; Editor view + control; Creator and Viewer view. Jobs: jobs' own migrations grant Super Admin/CompanyAdmin/Creator/Viewer; `migrations-auth/0011` adds Admin (all) and Editor (view, create, run).
- sudoers allows one command, `deploy/control.sh` as `/usr/local/libexec/xeplr-monitor-control`, which checks the action and the name itself. Who may control which service is decided by roles, not a pattern. Never a wildcard in sudoers (sudo-rs refuses it; classic sudo's `*` matches spaces).
- Use the xeplr packages, never a local copy: a missing helper goes into that package and is released first (e.g. `requireApi` in `@xeplr/base-apis`, `authEventStream` in `@xeplr/ui-account`).
- UI work goes to the `ui-builder` agent; the guard asking the person is the rule working — never get around it.
- Pages are web only (`ui/pages.json`, with the reason). Before writing any other page by hand, say so and ask whether it should be a screen instead.
- No database name, storage folder or other "where data lives" setting is defaulted (`DB_API`, `DB_JOBS`, `XEPLR_DATA_DIR`, port all required in `api/env.required.js`); folders are absolute.
- Every data address is under `/api` (the Vite dev server forwards `/api`, serves the rest as pages).
- `authFetch` returns the parsed body, not a Response; a live stream is `authEventStream`.
- History reads: raw SQL must go through `onConnection()` (a knex `raw` cannot be held to one connection, so it is wrapped as a subquery) — otherwise closing the page cancels nothing. A test watching `pg_stat_activity` must watch from outside a transaction (inside one it sees a frozen snapshot).
- No timer for sampling: it is a system job (`keepSchedule`); CPU % in `monitor_samples` is from the job's own last reading (`lastCpu` in stats.js), never `systemd.status`' cpuPercent (that one moves with the page's 5 s poll).
- Migrations run on boot (`api/bin/www`, `lib/jobs.migrate()`); nobody runs `migrate:up` by hand.

## Test
- `npm test` at the root (= `cd api && node --test test/*.test.cjs`). One `npm install` at the root: the API's packages are the package's.
- `api/test/authMigrations.test.cjs` — auth's + `authMigrations()` files into an EMPTY auth DB (fresh install): Admin all of jobs, Editor all but `jobs:manage`, Viewer `jobs:view`. Real Postgres.
- `api/test/claude.test.cjs` — `.claude/` settings + agent + pre-commit, and the real guard from `ui/node_modules` (skipped without it).
- `api/test/catalog.test.cjs` — `routes/catalog.js` == the real routers (auth `catalogCheck`), labels are migrations-auth rows in the route's group (no DB); on Postgres the whole API vs `buildCatalog(authMigrations())`: all four `findGaps` lists empty.
- `api/test/apiRoleMappings.test.cjs` — catalog from `migrations-auth`: every `requireApi` name has a row, a group, a role besides Super Admin. No DB.
- `api/test/appSettings.test.cjs` — the route in-process on a real Postgres: permission + Super Admin (CompanyAdmin refused), no secret in the answer, save → env file + `settings_audit` row + restart; `setup.verify` on a login this key cannot read. Skipped without Postgres.
- `api/test/setup.test.cjs` — `deploy/settings.cjs` for real (exit 3, then complete, secrets kept, login decrypts); `bin/www` in setup mode, then the app on a real Postgres (skipped without one), dropping its databases.
- `api/test/backups.test.cjs` — the backup actions and one copy of each package. `api/test/host.test.cjs` — Home numbers vs `free -b`/`df` on Linux.
- `api/test/stats.test.cjs` — request lines, counts, CPU/spikes; on Postgres the cursor, the three routes, pruning, a query cancelled in Postgres when the page leaves; on Linux+systemd a real unit's journal counted once.
- `api/test/doing.test.cjs` — numbered request lines pairing, the open-list cap; on Linux+systemd+sudo a real unit with the real `@xeplr/logs`: the held request named, the answered one not, CPU on the main thread, a restart clears it.
- `api/test/systemd.test.cjs` — a real unit in `/run/systemd/system`; needs Linux + systemd + passwordless sudo (CI's ubuntu runner), skipped elsewhere. The deploy is checked against a real server (systemd, sshd, Postgres, Redis, nginx).
