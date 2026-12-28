# xeplr-monitor

See a server and control its services from a web page. **Home** shows the machine itself: memory in GB (total, used, cache & buffers, free, available, swap, and a bar of how it divides up), CPU (in use, cores, load), every disk (used and free, a bar each), uptime, OS and kernel, and what needs a look. **Monitor** shows each service: whether each one is running and how it is doing (memory against its limit, CPU, threads, every process of it, restarts, why it last stopped, what command it runs), start, stop, restart or kill it, and read its log, live or for a time range, with a search box. **Over time**, for 30 days: each service's memory (with spikes between readings), CPU, requests, response times and its log's warnings and errors, the server's memory and CPU, and the busiest addresses (the Requests tab).

It is a xeplr app, made with [`@xeplr/cli`](https://www.npmjs.com/package/@xeplr/cli): sign-in, users, roles and the permission catalog are [`@xeplr/auth`](https://www.npmjs.com/package/@xeplr/auth) with its own database; the monitor's own tables are in a second database through [`@xeplr/db`](https://www.npmjs.com/package/@xeplr/db); the page is [`@xeplr/ui-monitor`](https://www.npmjs.com/package/@xeplr/ui-monitor) inside a [`@xeplr/ui-account`](https://www.npmjs.com/package/@xeplr/ui-account) shell.

```
xeplr-monitor/
├─ api/        the API (routes/monitor.js) and the sign-in service      → api/README.md
├─ ui/         the React app: the Home and Monitor pages                → ui/README.md
├─ deploy/     deploy.js (the installer: asks, then runs install.sh as root) — run on the server itself
└─ CLAUDE.md   how to change this app
```

**What it needs to be running:** PostgreSQL and Redis. If either is down, sign-in is too, so the monitor cannot be used to restart those two; everything else it can.

## How it works

The apps on our servers run as systemd services (`xeplr-bi-api`, `-auth`, `-jobs`; testbi's `xeplr-bi-dev-*`). The monitor starts nothing itself: it asks `systemctl`, the same way the deploy does, and reads the journal.

```
browser ──https──▶ nginx ─┬─ /auth/api/ ─▶ xeplr-monitor-auth  (sign-in, port 19401)
                          ├─ /api/      ─▶ xeplr-monitor-api   (port 19402, its own user)
                          │                  ├─ systemctl show                  status (no sudo)
                          │                  ├─ sudo -n xeplr-monitor-control start|stop|restart|kill <unit>
                          │                  ├─ journalctl -u … -o json [-f]    logs (systemd-journal group)
                          │                  └─ /sys/fs/cgroup, /proc            its processes
                          └─ /          ─▶ ui/dist (the page)
```

- **Any systemd service on the server** can be added (a row in `monitor_services`) and, once added, controlled. **Who may is decided by roles** (below), not by a pattern: give the control group only to people trusted with every service, `sshd` and Postgres included. **sudoers allows one command and nothing else**: `/usr/local/libexec/xeplr-monitor-control` (`deploy/control.sh`, root-owned), which takes exactly an action of the four and one plain service name and only then runs `systemctl`. No wildcard in sudoers: newer sudo (`sudo-rs`, Ubuntu's default) refuses one in command arguments, and in classic sudo a `*` also matched spaces.
- Names are checked (`[A-Za-z0-9@._:-]`) before they reach a command. No shell is ever used.
- **Stop and kill refuse the monitor's own API service**, which it finds from its cgroup. Restart is allowed.
- A live log is one `journalctl -f` per open log, ended when the page closes it. At most 10 per person.
- Every change, refused ones too, is a row in `monitor_audit`: who, from where, what, on which service, whether it worked.

## Who may do what

Each route checks its own permission (`requireApi` from `@xeplr/base-apis`) against the `apis` rows in `api/migrations-auth/0006_monitor.sql`. Starting grants, changed in the app under **Admin**:

| Group | Routes | Roles |
|---|---|---|
| `monitor:view` | Home (the server itself), settings, the services with their status and processes, logs, live logs | Super Admin, CompanyAdmin, Admin, Editor, Creator, Viewer |
| `monitor:control` | start, stop, restart, kill | Super Admin, CompanyAdmin, Admin, Editor |
| `monitor:manage` | add, edit, remove a watched service | Super Admin, CompanyAdmin, Admin |
| `monitor:audit` | the audit log | Super Admin, CompanyAdmin, Admin |
| `jobs:view`, `jobs:create`, `jobs:run` | the Jobs page: see, make and run backup jobs | Super Admin, CompanyAdmin, Admin, Editor, Creator (Viewer: `jobs:view` only) |
| `jobs:manage` | pause and resume a schedule | Super Admin, CompanyAdmin, Admin |

A route somebody's roles do not include answers 403, and the page says so.

**Every URL is registered with auth, by path.** At startup the API sends auth what each router serves (`api/routes/catalog.js` for its own; `@xeplr/backups`' and `@xeplr/jobs`' own catalogs for theirs), with the mount prefix applied (`@xeplr/base-apis` `createApp` routes `{ router, catalog }`). Auth adds a `METHOD /path` row for each route it lacks, and gives it the roles of the label row that guards it today (`label: 'Start, stop, restart or kill a service'`), or of its group when it names none. So the auth gate itself, not only each route's `requireApi`, knows who may reach `/api/monitor/services/:unit/restart`. Rows already there are never changed; nothing is deleted. You do nothing: the API registers again on every start, and the auth log says what it added. A fresh install has every one of those rows before the API first starts: `api/migrations-auth/0013_every_route.sql` writes them, granted by group as the table above says. **Auth runs `AUTH_ROUTES=closed`** (`@xeplr/auth` 1.15): a route with no `apis` row, or a row no role holds, is refused to everyone, Super Admin included (`403 NOT_IN_CATALOG` / `NOT_MAPPED`). `test/catalog.test.cjs` keeps that safe: it lists the real routers against the catalog the real permission files make and fails on any gap.

**App settings** (the settings menu, top right) is **Super Admin only**: `settings:app`, three `system`-scope APIs (`api/migrations-auth/0009_app_settings.sql`) that no other role — CompanyAdmin included — is ever given, because they rewrite the whole install. Every setting in `production.env`, changed in place (`@xeplr/ui-setup` on `/api/app-settings`, `@xeplr/setup` `settingsRouter`): secrets show only *set*, `ENCRYPTION_KEY` and `AUTH_JWT_SECRET` can never be changed there, a new database login is signed in to before anything is written, each change is recorded in `settings_audit` (who, when, which names — never values), and both services restart into it (exit 75, `Restart=always`).

## How a service is doing

Read without sudo, every time the list is asked for (the page asks every 5 seconds):

| | From |
|---|---|
| State, since when, why it last ended, exit code, restarts | `systemctl show`: `ActiveState`, `SubState`, `Result`, `ExecMainStatus`, `NRestarts` |
| **What runs it**: command line, working folder, user, unit file | `ExecStart`, `WorkingDirectory`, `User`, `FragmentPath` — the command `ps` shows; an environment file's contents are never read |
| **Memory** now, peak, limit, swap | `MemoryCurrent`, `MemoryPeak` (systemd 255+), `MemoryMax`, `MemoryHigh`, `MemorySwapCurrent` |
| **CPU %** since the last reading | `CPUUsageNSec`, two readings apart (above 100% is more than one core) |
| Threads, against `TasksMax` | `TasksCurrent` |
| **Every process**: pid, parent, command, memory, swap, CPU %, threads, state, running since | the unit's cgroup, then `/proc/<pid>/stat`, `status`, `cmdline` (at most 200, main first) |

The page turns these into a **needs a look** list: memory at 90% of its limit or past `MemoryHigh`, restarts, swap in use, threads near their cap, CPU at 90%+, processes stuck on disk or network (`D`) or zombies (`Z`).

## Over time: the history

Every minute the monitor records a reading of each watched service and of the server, and counts what each service's log said since the last minute. Kept 30 days. `api/lib/stats.js`, tables in `api/migrations/0004_monitor_stats.sql`:

| Table | One row per | What |
|---|---|---|
| `monitor_samples` | service, minute | state, memory, **its peak (`MemoryPeak`) and `spikeBytes` when the peak rose that minute** (a spike between two readings), limit, swap, CPU % over the minute, threads, restarts |
| `monitor_server_samples` | minute | memory total, used, available, cache & buffers, swap used, CPU %, load |
| `monitor_log_counts` | service, minute | log lines, warnings (priority 4), errors (0–3) |
| `monitor_hits` | service, minute, method, address, status | requests, total and slowest time |
| `monitor_log_reads` | service | where its last read of the journal stopped (the cursor) |

**Who records it: two system jobs of `@xeplr/jobs`** (`api/lib/jobs.js`, `keepSchedule`), no timer of the app's own. They show on the Jobs page, where they can be run or paused, never edited or deleted:
- **Monitor: record a reading** (`monitor-sample`, every minute): `systemctl show` for each service (CPU over the minute is worked out from this job's own last reading, not from the page's 5-second look), `/proc/meminfo` and `/proc/stat` for the server, and each service's journal from its cursor (`journalctl --after-cursor`, streamed, at most the last hour after a gap). One service failing does not stop the others; the run's output names it.
- **Monitor: remove old readings** (`monitor-prune`, daily at 03:30): rows older than 30 days, and the record job's own runs older than a day (1,440 runs a day would fill the Jobs page).

**Requests come from each service's own log**: the line `@xeplr/logs` writes for every answered request, `← GET /reports/8fe1a7…/rows 400 73ms` — every xeplr app writes it. The address keeps its path without the query string (a token in one is never stored), and ids become `:id` (hex of 16+, UUIDs, long mixed tokens) or `:n` (numbers), so one address is one row. A service's first 1,000 addresses in a read are kept apart; more count as `(other)`.

Read back, by `monitor:view` (`migrations-auth/0010`):

| Route | Answers |
|---|---|
| `GET /api/monitor/services/:unit/doing` | what it is doing now: its busiest threads (CPU % since the last reading, from `/proc/<pid>/task`) and the requests it has started and not finished (from `@xeplr/logs` 1.1+ numbered request lines in its journal: a `→ … #n` with no `← … #n`), longest first. A page's live channel (`⇢ … #n stream`, `@xeplr/logs` 1.2+) is marked `stream: true` — open on purpose, never warned about. `numbered` false: no numbered line seen (an older `@xeplr/logs`, or no request yet) |
| `GET /api/monitor/services/:unit/history?from=&to=` | per step: memory (highest, average), spike, limit, swap, CPU (highest, average), threads, restarts, readings not running; log lines, warnings, errors; requests, failed (5xx), refused (4xx), average and slowest time |
| `GET /api/monitor/history?from=&to=` | the server per step: memory total, used (highest, average), least available, cache, swap, CPU, load |
| `GET /api/monitor/traffic?unit=&from=&to=&limit=` | requests by address over the range, busiest first (at most 1,000) |

The step fits the range — a minute up to 2 hours, 5 minutes up to a day, 30 minutes up to a week, 2 hours beyond — and each keeps its highest value, so a spike is never averaged away. At most 30 days at a time (the default is the last hour). **Every read is stoppable**: it runs on one held connection (`@xeplr/base-apis` `stoppable`), so closing the page cancels it in Postgres (`pg_cancel_backend`), and Postgres ends it after 30 seconds regardless.

## Database backups

Backups are [`@xeplr/backups`](https://github.com/Xeplr/xeplr-backups) — the same package any xeplr app can mount — run by this app's `@xeplr/jobs` (`api/lib/jobs.js`). A **job** (`@xeplr/jobs`, the **Jobs** page from `@xeplr/ui-jobs`) backs up one app's databases together: pick a database server, tick its databases, pick where it goes (an S3 bucket or a Google Drive folder), set the schedule (a cron expression, e.g. `0 2 * * *`), save. Each database is backed up in turn; one failing does not stop the others, and the run fails naming each that did. Run now, the run history and retries are the Jobs page's. For each database, a run (`backup-database`):

1. `db-dump` (`@xeplr/actions`): `pg_dump -Fc` or `mysqldump --single-transaction` into `XEPLR_DATA_DIR`, never through a shell, the password in the program's environment;
2. `s3-upload`: the file to `s3://<bucket>/<folder>/<server>/<engine>/<database>/<file>` in 16 MB parts, with a SHA-256 checksum (Object Lock needs one) — or `drive-upload`: the file into the Drive folder as `<server>_<engine>_<database>_<file>`, in 8 MB resumable pieces;
3. the local file is deleted, whether the upload worked or not.

**The logins** are on the **Backup connections** page (`ConnectionsPage`, admins only): a database connection is a **server login** (Postgres or MySQL: host, port, user, password) — the job picks the database, from a list read live from that server — an S3 connection is a bucket, its region, a folder (`backups` or inside it) and an access key, and a Google Drive connection is a folder in a shared drive and a service account's key file (.json). Passwords and keys are encrypted with `ENCRYPTION_KEY` (`@xeplr/utils`) in `backup_connections`, never sent back to a browser, and never in a job: a job holds the connection's id, and the login is filled in only for the run (`resolveConnection`). A connection a job still uses cannot be removed.

**The S3 key should only be able to write**: `s3:PutObject` and `s3:AbortMultipartUpload` on `arn:aws:s3:::<bucket>/backups/*`, from the server's IP only, over HTTPS — nothing to list, read or delete. Old backups go by the bucket's lifecycle rule, and Object Lock keeps each one for its first days even from an admin.

**Google Drive needs a shared drive** (Google Workspace): a service account has no storage of its own, so a folder in someone's My Drive refuses it. Turn on the Google Drive API in the key's Google Cloud project, add the service account's address to the shared drive as **Content manager**, and press **Test** — it opens the folder and says what is missing. Drive has no lifecycle rule: old backups stay until someone deletes them.

**Folders** (`backup-folder`): a job names folders of **the monitor's own data folder** (`XEPLR_DATA_DIR/xeplr-monitor/…`), comma separated (blank: all of it), and patterns to leave out (`node_modules, *.log`). Each is archived with `tar -czf` (`@xeplr/actions`' `folder-archive`, never through a shell) and uploaded to `<folder>/<server>/xeplr-monitor/folders/<folder>/<name>-<time>.tar.gz`, then deleted locally. A path outside the data folder, `../`, or a link pointing out is refused, and the folder's own `backups/` and `tmp/` are never archived. **An app backs up only its own files**: another app's folders are backed up by that app, mounting `@xeplr/backups` itself.

A file that changes while it is read (a log being written) does not fail the run: `tar` says so, and the run's output keeps the warning.

The deploy installs `pg_dump` and `mysqldump` (`postgresql-client`, `default-mysql-client`) when missing. `pg_dump` must be at least as new as the Postgres it backs up.

## Install on a server

Run on the server itself, signed in to it as usual. It is on npm as [`@xeplr/monitor`](https://www.npmjs.com/package/@xeplr/monitor), so the server needs to reach npm and nothing else:

```bash
npx -y @xeplr/monitor
```

There is no remote deploy: the installer installs the machine it runs on. **The package is published ready to run**: the page is built when it is published, and the API's packages are pinned to the exact versions its tests ran on (`npm-shrinkwrap.json`), so a release on the server is one `npm install @xeplr/monitor@<this version>` — nothing copied, nothing built, no build tools on the server; an update takes seconds. From a checkout of this repository, `npm install && node deploy/deploy.js` packs that checkout and installs the pack (`--package <version or .tgz>` installs another, to test a build).

What the server needs first: Linux with systemd and D-Bus, Node.js 20+ and npm **installed system-wide** (`/usr/bin` or `/usr/local/bin`, e.g. NodeSource's package — the services run as their own `xeplr-monitor` user, which cannot run a Node from someone's home folder such as nvm's; the installer uses the system one and stops before changing anything when there is none), Postgres and Redis (on it or reachable from it), and nginx + certbot for a web address. The installer runs `deploy/install.sh` as root: run it as root, or `sudo` asks its password once — before any question, so the install never stops for it.

It asks for what it needs as it goes and stores nothing but the app's own settings file:

- **Its ports** (19400: sign-in on 19401, the API on 19402).
- **Postgres and Redis** it uses: host, port, user, and the passwords (hidden). The Postgres user must be allowed to create databases. An empty database host keeps the login set before — or, on a first install, leaves it to the setup page.
- **The Super Admin:** email and password (hidden, twice; empty keeps the one set before). More people are added in the app.
- **Its web address** for nginx (optional), with an https certificate from certbot.

Then it shows what it will do, asks to confirm, and runs `deploy/install.sh` as root with the answers on its input: no value is a file or a command-line argument. The install:

1. makes the `xeplr-monitor` user (in `systemd-journal`) and `/var/lib/xeplr-monitor/logs`;
2. puts the release in `/opt/xeplr-monitor/releases/<time>`: `npm install --omit=dev @xeplr/monitor@<version>` there (the package in `node_modules/@xeplr/monitor`, its pinned packages beside it), and two links, `api` and `ui`, into it — so the services (`current/api`) and the nginx site (`current/ui/dist`) keep the paths they had before 1.1. Each command the next steps run (`xeplr-migrate`, `xeplr-auth-migrate`, `dotenv`) is found in the release first, before the settings are touched;
3. writes `/opt/xeplr-monitor/shared/production.env` (`deploy/settings.cjs`, through the app's own `api/setup.schema.js` and `@xeplr/setup` `prepare()`; owned by the `xeplr-monitor` user, 600, because App settings rewrites it): **`ENCRYPTION_KEY` and `AUTH_JWT_SECRET` are made on the server the first time and kept on every later install**, so nobody is signed out; the database login is encrypted with `@xeplr/utils` and its plain password cleared; an empty Super Admin password on a first install is generated into `shared/FIRST_LOGIN` (never printed). **A missing answer does not fail the install**: with no database login (or no web address for the email links) the API comes up on its **setup page** — `https://<domain>/setup`, or `http://127.0.0.1:19402/setup` on the server, behind the one-time code in `shared/SETUP_CODE` — asks for the rest, and restarts into the app; sign-in waits meanwhile;
4. creates the two databases if missing and runs the sign-in migrations (users, roles, the monitor's permissions) — after the setup page, the API and the sign-in service make theirs when they start;
5. installs the control command and writes `/etc/sudoers.d/xeplr-monitor` naming that command alone (checked with `visudo` first), then checks the monitor's user can ask systemd (D-Bus);
6. switches `/opt/xeplr-monitor/current` to the new release and (re)starts `xeplr-monitor-auth` and `xeplr-monitor-api`, checking both answer — or shows their last log lines;
7. keeps the newest three releases;
8. with a web address: writes the nginx site, checks it with `nginx -t`, reloads, and runs certbot when asked.

### Updating to a new version

```bash
npx -y @xeplr/monitor@latest --update
```

The version is the one npx fetched: `@latest`, or `@xeplr/monitor@1.2.0` for a particular one (`@latest` matters: without it npx may run a copy it already has). Everything else is read from the settings the first install wrote, which are kept as they are, and **nginx and its certificate are left alone**. It installs the new release, runs any new migrations, and restarts the two services, checking both answer. It asks nothing and does not stop to confirm. Before a first install it refuses and says so. To change an answer (a password, the address), run the full install again, or use **App settings** (Super Admin).

### Every answer as an argument

Every value except the passwords can be given as an argument (`--help` lists them); the passwords can come from `XM_DB_PASSWORD`, `XM_REDIS_PASSWORD`, `XM_ADMIN_PASSWORD` for a script. It stops, saying why, when sudo is refused, Node.js 20+ or npm is missing, Postgres refuses, systemd or D-Bus is missing, sudoers is invalid, a service does not answer, or nginx refuses the site.

Keep the ports closed in the firewall (our security group allows only 22, 80 and 443): nginx is the way in.

## Run it locally

Needs **PostgreSQL** and **Redis** running. The controls work only on Linux with systemd; on a Mac the page runs and says so.

The API's packages are the package's: one `npm install` at the root (`api/package.json` holds only its development scripts; Node finds the packages in the root's `node_modules`).

```bash
npm install
cd api && cp production.env.example development.env
# in development.env: NODE_ENV=development, LOG_DIR=./logs,
#   ENCRYPTION_KEY and AUTH_JWT_SECRET (each: openssl rand -hex 32),
#   AUTH_SUPER_ADMIN_EMAIL / _PASSWORD, the AUTH_*_URL addresses on http://localhost:19400
npm run db:encrypt && npm run setup
npm run start-auth     # sign-in      http://localhost:19401
npm run start-api      # the API      http://localhost:19402
cd ../ui && npm install && npm run dev     # the app   http://localhost:19400
```

Open http://localhost:19400 and sign in as the Super Admin.

## Tests

```bash
npm test          # at the root: the API's tests (api/test)
```

- `test/apiRoleMappings.test.cjs` — the auth catalog built from `migrations-auth`: every route `routes/monitor.js` checks has its `apis` row, every row a group, every group a role besides Super Admin, and the Monitor menu row is the key the side rail uses.
- `test/authMigrations.test.cjs` — the permission files run as on a fresh install, into an empty auth database, in `authMigrations()`'s order (the packages' first, then the app's): Admin gets all of jobs, Editor all but pause/resume, Viewer only sees.
- `test/catalog.test.cjs` — what the API registers with auth (`routes/catalog.js`) is exactly what its routers serve, listed from the real routers; every label is an `apis` row of `migrations-auth` in the route's group; the backups and jobs routers are mounted with their own catalogs. On Postgres, the whole API against the catalog a fresh install's permission files make (`catalogCheck.findGaps`): no route without its row, no row without a group or a role besides Super Admin (App settings, system scope, excepted).
- `test/claude.test.cjs` — Claude Code in this app: the guard runs before every Write/Edit/MultiEdit, the `ui-builder` agent is told this app's rules, the pre-commit fails an unlisted route; and the guard run exactly as Claude Code runs it asks about a hand-made page or a new web-only entry and lets wiring through (skipped when `ui/` is not installed).
- `test/systemd.test.cjs` — `lib/systemd` against a real systemd: a small unit written into `/run/systemd/system`, then read (what runs it, memory against its limit, CPU %, its processes), followed, searched, restarted, killed, stopped and started; and `deploy/control.sh` through sudo — refusing a name that is not plain, an option, another action, a second name — then starting, restarting, killing and stopping a service; and `test/host.test.cjs` — the Home page's numbers: memory the way `free` counts it, CPU use from two readings, and on Linux the same figures as `free -b` and `df` on that machine. Needs Linux with systemd and passwordless sudo — GitHub's ubuntu runners have both, so CI runs it; elsewhere it is skipped and says why.

- `test/stats.test.cjs` — the history: request lines (ids out, query strings dropped), counts per minute, CPU over the minute and spikes, journal lines; on a real Postgres, a read written with its cursor and the next started from it, the three routes (steps, the spike kept, permission, 30-day limit), pruning, and **leaving the page stops the query in Postgres** (gone from `pg_stat_activity`); on Linux with systemd, a real service's log read from journald, counted, and never counted twice.

**systemd 255** (Ubuntu 24.04) kills a service and then reports it could not signal its "auxiliary processes", even when it has none. A kill is treated as done when the service really went down.

## Rules this app follows

| Rule | Why |
|---|---|
| Every route checks its own permission, and has its `apis` row, group and role grants in `migrations-auth`, in the same change. | The catalog is the only place that says who can reach a URL. |
| Every route is in `api/routes/catalog.js` (with its group, and its `requireApi` name as `label`), and every mounted package router carries its package's catalog. | Auth then holds a row for every path the API serves, so it can refuse one it does not know. |
| sudoers allows one command, which takes one action and one plain name. | No wildcard, no shell, nothing else run as root. |
| The monitor's tables are real tables (`monitor_services`, `monitor_audit`). | Who watched what and who did what are queries. |
| No setting for where data lives is defaulted; folders are absolute. | A wrong-but-present value reads as empty data, not as an error. |
| **`REDIS_PREFIX`** is `xeplr-monitor:`. | Apps sharing a Redis would otherwise serve each other's sessions. |
| Every data address is under **`/api`**. | A page and a data path never collide. |
| Claude builds this app's UI only the agreed way: UI work goes to the **`ui-builder` agent** (`.claude/agents/ui-builder.md`); the **guard** (`.claude/settings.json` → `xeplr-factory guard` from `@xeplr/ui-factory`) asks the person before Claude writes a page by hand, raw controls, a stylesheet or a web-only page; the pre-commit refuses a route not in `ui/pages.json`. | The pages belong to `@xeplr/ui-monitor`, `ui-jobs` and `ui-setup`; a page drawn here by hand would be a second copy nobody agreed to. |
