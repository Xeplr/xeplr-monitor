# XEPLR-MONITOR, INSTALLED OR UPDATED ON THIS SERVER — run as root by
# deploy/deploy.js on the server itself: it puts the XM_* values above this
# file and sends both on bash's input, so no value is ever a file or a
# command-line argument. Safe to run again: it installs a new release beside the old
# one, keeps the settings (and so every secret and sign-in), and switches over.
#
#   XM_UPDATE      1: only install this version and restart — every other value
#                  is read from the settings the first deploy wrote; nginx and its
#                  certificate are left alone
#   XM_PACKAGE     what npm installs as the release: @xeplr/monitor@<version>
#                  (the version the installer itself is), or a packed .tgz
#   XM_PORT_BASE   ui slot; the sign-in service is +1, the API +2 (19400 → 19401, 19402)
#   XM_DB_HOST, XM_DB_PORT, XM_DB_USER, XM_DB_PASSWORD
#                  the Postgres it uses (a user that may create databases);
#                  all empty keeps the connection a previous deploy wrote — or,
#                  on a first deploy, leaves it to the app's setup page
#   XM_REDIS_HOST, XM_REDIS_PORT, XM_REDIS_PASSWORD
#   XM_ADMIN_EMAIL, XM_ADMIN_PASSWORD
#                  the Super Admin; an empty password keeps the one written before
#   XM_DOMAIN      its web address for nginx; empty leaves nginx alone
#   XM_CERTBOT     1 to get an https certificate for XM_DOMAIN with certbot
set -euo pipefail

say() { printf '  %s\n' "$*"; }
export NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
stop() { printf '\n  Stopped: %s\n' "$*" >&2; exit 1; }

APP=/opt/xeplr-monitor
SHARED=$APP/shared
ENV_FILE=$SHARED/production.env
VAR=/var/lib/xeplr-monitor
USER_NAME=xeplr-monitor

# An update asks nothing: what the first deploy was told is in its settings.
if [ "${XM_UPDATE:-0}" = 1 ]; then
  [ -s "$ENV_FILE" ] || stop "xeplr-monitor is not installed here yet: the first deploy needs the full questions (run it without --update)"
  setting_of() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
  XM_PORT_BASE=$(( $(setting_of AUTH_PORT) - 1 ))
  XM_ADMIN_EMAIL=$(setting_of AUTH_SUPER_ADMIN_EMAIL)
  XM_REDIS_HOST=$(setting_of REDIS_HOST)
  XM_REDIS_PORT=$(setting_of REDIS_PORT)
  # Empty: settings.cjs keeps the database login, the passwords and the
  # public address it already has; the nginx step below is skipped.
  XM_DB_HOST= XM_DB_PORT= XM_DB_USER= XM_DB_PASSWORD= XM_REDIS_PASSWORD= XM_ADMIN_PASSWORD= XM_DOMAIN= XM_CERTBOT=0
  [ -n "$XM_ADMIN_EMAIL" ] || [ -s "$SHARED/SETUP_CODE" ] || stop "the settings in $ENV_FILE are incomplete: run the full deploy (without --update)"
  say "Updating: the settings, nginx and its certificate stay as they are"
fi
AUTH_PORT=$((XM_PORT_BASE + 1))
API_PORT=$((XM_PORT_BASE + 2))

# ── what the server must already have ────────────────────────────────────
command -v systemctl >/dev/null || stop "systemd is not here: the monitor controls systemd services"
NODE=$(command -v node || true)
[ -n "$NODE" ] || stop "Node.js is not installed (20 or newer is needed)"
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 20 ] || stop "Node.js $("$NODE" -v) is too old: 20 or newer is needed"
command -v npm >/dev/null || stop "npm is not installed"
command -v tar >/dev/null || stop "tar is not installed"
SYSTEMCTL=$(command -v systemctl)

# ── the dump programs the backup jobs run (pg_dump, mysqldump) ───────────
# Installed when missing, from the server's own packages. A failure here does
# not stop the deploy: the backups would fail and say which program is missing.
if ! command -v pg_dump >/dev/null || ! command -v mysqldump >/dev/null; then
  if command -v apt-get >/dev/null; then
    say "Installing the database dump programs (postgresql-client, default-mysql-client)"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-client default-mysql-client >/dev/null 2>&1 \
      || say "  could not install them: backups will fail until pg_dump and mysqldump are installed"
  else
    say "  pg_dump / mysqldump are missing and this is not apt: install them for the backups"
  fi
fi

# ── its own user, which reads the journal ────────────────────────────────
id "$USER_NAME" >/dev/null 2>&1 || { useradd -r -m -d "$VAR" -s /usr/sbin/nologin "$USER_NAME"; say "User $USER_NAME made"; }
usermod -aG systemd-journal "$USER_NAME"

# ── the Node its services run on: one THEIR user can run ─────────────────
# The services run as $USER_NAME, not as whoever runs this. A Node from nvm
# lives in that person's home (/root/.nvm/…), which $USER_NAME cannot enter:
# systemd then fails every start with "Permission denied" (status 203/EXEC).
# So the Node found above is used only if $USER_NAME can run it; else the
# server's own (/usr/bin, /usr/local/bin). Checked before anything changes,
# so a refusal leaves the running install as it was.
SERVICE_NODE=""
for candidate in "$NODE" /usr/bin/node /usr/local/bin/node; do
  [ -x "$candidate" ] || continue
  major=$(sudo -u "$USER_NAME" "$candidate" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
  if [ -n "$major" ] && [ "$major" -ge 20 ]; then SERVICE_NODE=$candidate; break; fi
done
[ -n "$SERVICE_NODE" ] || stop "the monitor's services run as $USER_NAME, which cannot run Node.js at $NODE (in a home folder, e.g. from nvm) and there is no Node.js 20+ at /usr/bin or /usr/local/bin. Install Node.js system-wide (e.g. NodeSource's package), then run this again — the running install was not changed"
[ "$SERVICE_NODE" = "$NODE" ] || say "Services run on $SERVICE_NODE ($NODE is in a home folder $USER_NAME cannot enter)"
mkdir -p "$VAR/logs" "$VAR/data" "$SHARED" "$APP/releases"
chown -R "$USER_NAME:$USER_NAME" "$VAR" && chmod 750 "$VAR"

# ── this release: the package, installed by npm, ready to run ─────────────
# The page is built and the API's packages are pinned (npm-shrinkwrap.json)
# when the package is published, so a release is one `npm install` — nothing
# copied, nothing built here. Two links keep the paths the services and the
# nginx site use (current/api, current/ui/dist) what they were before 1.1.
REL=$APP/releases/$(date -u +%Y%m%d%H%M%S)
mkdir -p "$REL"
[ -n "${XM_PACKAGE:-}" ] || stop "no package to install (run it with npx @xeplr/monitor)"
say "Installing $XM_PACKAGE"
printf '{ "private": true, "description": "One release of xeplr-monitor (deploy/install.sh)" }\n' > "$REL/package.json"
(cd "$REL" && npm install --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error "$XM_PACKAGE" >/dev/null) \
  || stop "npm could not install $XM_PACKAGE (can this server reach registry.npmjs.org?)"
PKG=$REL/node_modules/@xeplr/monitor
[ -f "$PKG/api/bin/www" ] && [ -f "$PKG/ui/dist/index.html" ] || stop "$XM_PACKAGE is not a ready-to-run xeplr-monitor (no api/bin/www or ui/dist)"
ln -s node_modules/@xeplr/monitor/api "$REL/api"
ln -s node_modules/@xeplr/monitor/ui "$REL/ui"
say "Installed xeplr-monitor $("$NODE" -p "require('$PKG/package.json').version")"
chown -R "$USER_NAME:$USER_NAME" "$REL"

# What the steps below run, found in this release now — before the settings
# are touched, so a release missing one stops with nothing changed.
bin_of() { "$NODE" "$PKG/deploy/bin-of.cjs" "$PKG/api" "$1" "$2" || stop "cannot find the command $2 of $1 in this release"; }
DOTENV_BIN=$(bin_of dotenv-cli dotenv)
MIGRATE_BIN=$(bin_of @xeplr/db xeplr-migrate)
AUTH_MIGRATE_BIN=$(bin_of @xeplr/auth xeplr-auth-migrate)
AUTH_MIGRATIONS=$("$NODE" -p "require('$PKG/api/setup.schema.js').authMigrations().join(',')") || stop "this release's permission files cannot be found"

# ── settings: written once, kept after; secrets made here, never asked ───
# Through the app's own schema (api/setup.schema.js, @xeplr/setup): what is
# missing after this is asked on the setup page, never a failed deploy.
touch "$ENV_FILE"
# The answers go to this one process only, not to every command after it.
SETUP_NEEDED=0
env XM_ENV_FILE="$ENV_FILE" XM_AUTH_PORT="$AUTH_PORT" XM_API_PORT="$API_PORT" XM_VAR="$VAR" \
  XM_DOMAIN="$XM_DOMAIN" XM_CERTBOT="$XM_CERTBOT" \
  XM_DB_HOST="$XM_DB_HOST" XM_DB_PORT="$XM_DB_PORT" XM_DB_USER="$XM_DB_USER" XM_DB_PASSWORD="$XM_DB_PASSWORD" \
  XM_REDIS_HOST="$XM_REDIS_HOST" XM_REDIS_PORT="$XM_REDIS_PORT" XM_REDIS_PASSWORD="$XM_REDIS_PASSWORD" \
  XM_ADMIN_EMAIL="$XM_ADMIN_EMAIL" XM_ADMIN_PASSWORD="$XM_ADMIN_PASSWORD" \
  "$NODE" "$PKG/deploy/settings.cjs" "$PKG/api" || { [ $? -eq 3 ] && SETUP_NEEDED=1; } || stop "the settings could not be written"
# THE APP OWNS ITS SETTINGS: the setup page and App settings (Super Admin)
# rewrite this file — atomically, a temp file beside it renamed over it — so
# the service user owns the file and its folder. Nobody else reads either.
chown "$USER_NAME:$USER_NAME" "$SHARED" "$ENV_FILE" && chmod 700 "$SHARED" && chmod 600 "$ENV_FILE"
[ ! -f "$SHARED/FIRST_LOGIN" ] || chown "$USER_NAME:$USER_NAME" "$SHARED/FIRST_LOGIN"

# ── the databases, the sign-in tables and the permissions ────────────────
# A command of this release, run as the service user with the settings
# loaded (dotenv never overrides what is already set: XEPLR_AUTH_MIGRATIONS
# below is this release's, whatever the env file says).
run_api() { (cd "$PKG/api" && sudo -u "$USER_NAME" env NODE_ENV=production XEPLR_AUTH_MIGRATIONS="$AUTH_MIGRATIONS" "$SERVICE_NODE" "$DOTENV_BIN" -e "$ENV_FILE" -- "$SERVICE_NODE" "$@"); }
if [ "$SETUP_NEEDED" = 1 ]; then
  say "Databases: after the setup page (the API and the sign-in service make theirs when they start)"
else
say "Databases: creating any that are missing, then the sign-in migrations"
run_api "$MIGRATE_BIN" create-db --connectionName auth --connection-env AUTH_DB_CONNECTION_INFO_ENCRYPTED --db-env AUTH_DB_NAME >/dev/null \
  || stop "could not reach or create the sign-in database (is Postgres running, and may that user create databases?)"
run_api "$MIGRATE_BIN" create-db --connectionName api --connection-env XEPLR_MONITOR_CONNECTION --db-env DB_API >/dev/null \
  || stop "could not create the app's database"
run_api "$AUTH_MIGRATE_BIN" up --connection-env AUTH_DB_CONNECTION_INFO_ENCRYPTED >/dev/null \
  || stop "the sign-in migrations failed"
fi

# ── the one command sudoers allows: deploy/control.sh
# It checks the action and the name itself, so sudoers names the command
# alone — no wildcard, which newer sudo (sudo-rs) refuses anyway.
CONTROL=/usr/local/libexec/xeplr-monitor-control
mkdir -p /usr/local/libexec
sed -e "s|__SYSTEMCTL__|$SYSTEMCTL|" "$PKG/deploy/control.sh" > "$CONTROL.new"
chown root:root "$CONTROL.new" && chmod 755 "$CONTROL.new" && mv -f "$CONTROL.new" "$CONTROL"
SUDOERS_TMP=$(mktemp)
{
  echo "# Made by xeplr-monitor's deploy. Changed by the next deploy."
  echo "# $CONTROL checks the action and the service name; roles in the app decide who may."
  echo "$USER_NAME ALL=(root) NOPASSWD: $CONTROL"
} > "$SUDOERS_TMP"
visudo -cqf "$SUDOERS_TMP" || { rm -f "$SUDOERS_TMP"; stop "visudo refused the sudoers line for $CONTROL"; }
install -m 440 "$SUDOERS_TMP" /etc/sudoers.d/xeplr-monitor && rm -f "$SUDOERS_TMP"
sudo -u "$USER_NAME" "$SYSTEMCTL" show -p Version >/dev/null 2>&1 \
  || stop "$USER_NAME cannot ask systemd (no D-Bus?). Install and start dbus, then deploy again"

# ── switch to this release, and the two services ─────────────────────────
ln -sfn "$REL" "$APP/current"
unit() {   # name, description, command (run in current/api), extra lines
  cat > "/etc/systemd/system/$1.service" <<UNIT
# Made by xeplr-monitor's deploy. Changed by the next deploy.
[Unit]
Description=$2
After=network-online.target postgresql.service redis-server.service

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
WorkingDirectory=$APP/current/api
EnvironmentFile=$ENV_FILE
ExecStart=$3
Restart=always
RestartSec=3
PrivateTmp=true
$4

[Install]
WantedBy=multi-user.target
UNIT
}
# Restart=always is also how settings take effect: the setup page and App
# settings exit 75 after writing $ENV_FILE, and systemd starts them again.
unit xeplr-monitor-auth "xeplr-monitor: sign-in (@xeplr/auth)" "$SERVICE_NODE $APP/current/api/bin/auth.js" ""
# The API controls services: the journal group reads their logs; sudo needs
# to gain privileges, so NoNewPrivileges stays off — sudoers is the limit.
unit xeplr-monitor-api "xeplr-monitor: the API (services, logs, start/stop)" "$SERVICE_NODE $APP/current/api/bin/www" "SupplementaryGroups=systemd-journal"
systemctl daemon-reload
systemctl enable xeplr-monitor-auth xeplr-monitor-api >/dev/null 2>&1
systemctl restart xeplr-monitor-auth xeplr-monitor-api

# ── check both answer ─────────────────────────────────────────────────────
answers() { "$NODE" -e 'fetch(process.argv[1]).then(r => console.log(r.status)).catch(() => console.log(""))' "$1"; }
CHECK="auth api"; [ "$SETUP_NEEDED" = 1 ] && CHECK="api"   # sign-in waits for setup, listening on nothing
for name in $CHECK; do
  url="http://127.0.0.1:$AUTH_PORT/auth/api/login"; [ "$name" = api ] && url="http://127.0.0.1:$API_PORT/health"
  got=""
  for _ in $(seq 1 60); do got=$(answers "$url"); [ -n "$got" ] && [ "$got" != "502" ] && break; sleep 1; done
  [ -n "$got" ] || { journalctl -u "xeplr-monitor-$name" -n 25 --no-pager >&2; stop "xeplr-monitor-$name did not answer (its log is above)"; }
done
if [ "$SETUP_NEEDED" = 1 ]; then
  say "SETUP PAGE: the API on $API_PORT asks for the rest — open https://<domain>/setup (or http://127.0.0.1:$API_PORT/setup"
  say "  over an SSH tunnel); the one-time code is in $SHARED/SETUP_CODE. Sign-in starts once it is saved."
else
  say "Running: sign-in on $AUTH_PORT, the API on $API_PORT"
fi

# Old releases: the newest three are kept, to switch back to by hand.
ls -1dt "$APP"/releases/*/ | tail -n +4 | xargs -r rm -rf

# ── nginx, when asked ────────────────────────────────────────────────────
if [ -n "$XM_DOMAIN" ]; then
  command -v nginx >/dev/null || stop "nginx is not installed, so $XM_DOMAIN was not set up (the monitor itself is running)"
  if [ -d /etc/nginx/sites-available ]; then SITE=/etc/nginx/sites-available/xeplr-monitor; LINK=/etc/nginx/sites-enabled/xeplr-monitor
  else SITE=/etc/nginx/conf.d/xeplr-monitor.conf; LINK=""; fi
  # The page from ui/dist; /auth/api to the sign-in service; /api, /health and
  # /whoami to the API. certbot adds https to this file; a re-deploy writes it
  # afresh and runs certbot again.
  cat > "$SITE" <<NGINX
# Made by xeplr-monitor's deploy. Changed by the next deploy.
server {
  listen 80;
  server_name $XM_DOMAIN;
  root $APP/current/ui/dist;

  location /auth/api/ { proxy_pass http://127.0.0.1:$AUTH_PORT; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto \$scheme; }
  location /api/ {
    proxy_pass http://127.0.0.1:$API_PORT;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    # A live log is one long answer: no buffering, and kept open.
    proxy_buffering off;
    proxy_read_timeout 1h;
  }
  location = /health { proxy_pass http://127.0.0.1:$API_PORT; }
  location = /whoami { proxy_pass http://127.0.0.1:$API_PORT; }
  # The setup page and /setup/status (asked by App settings while the app restarts).
  location /setup { proxy_pass http://127.0.0.1:$API_PORT; proxy_set_header Host \$host; proxy_set_header X-Forwarded-Proto \$scheme; }
  location / { try_files \$uri /index.html; }
}
NGINX
  [ -z "$LINK" ] || ln -sf "$SITE" "$LINK"
  nginx -t -q || stop "nginx refused the new site ($SITE)"
  systemctl reload nginx
  say "nginx: $XM_DOMAIN"
  if [ "$XM_CERTBOT" = "1" ]; then
    command -v certbot >/dev/null || stop "certbot is not installed, so $XM_DOMAIN has no https yet"
    certbot --nginx -d "$XM_DOMAIN" --non-interactive --agree-tos --redirect -m "$XM_ADMIN_EMAIL" >/dev/null
    say "https: certificate for $XM_DOMAIN"
  fi
fi
say "Done"
