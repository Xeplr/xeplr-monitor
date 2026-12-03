// THE SERVER'S production.env — written by deploy/install.sh, on the server,
// through the same schema and prepare() as the app's own setup page
// (api/setup.schema.js, @xeplr/setup).
//
//   node deploy/settings.cjs <release>/api      (values from XM_* in the environment)
//   exit 0: complete · exit 3: the setup page must ask for the rest · else: failed
//
// The deploy's answers are written in (a re-deploy with a changed answer
// changes it); then prepare() fills what can be made or worked out and never
// overwrites a set value:
//   ENCRYPTION_KEY, AUTH_JWT_SECRET  made the first time, kept after (remaking
//                    them would sign everyone out and make the stored database
//                    login unreadable)
//   the database login  encrypted from DB_HOST / DB_PORT / DB_USER /
//                    DB_PASSWORD when this deploy gives them (the password is
//                    then cleared from the file); otherwise kept
//   the Super Admin password  this deploy's, else the one written before, else
//                    generated into FIRST_LOGIN beside the file (never printed)
// Anything still missing (a first deploy with no database login) is not an
// error: the API serves its setup page and asks for it (exit 3).
var fs = require('fs');
var path = require('path');

var apiDir = path.resolve(process.argv[2]);
var file = process.env.XM_ENV_FILE;
// From the release's own packages — resolved from the API, wherever npm put
// them (beside the package in a release, the checkout's root in development):
// the same @xeplr/setup the app runs.
var setup = require(require.resolve('@xeplr/setup', { paths: [apiDir] }));
var schema = require(path.join(apiDir, 'setup.schema.js')).config(apiDir, { NODE_ENV: 'production' }).schema;

function need(name) {
  var v = process.env[name];
  if (v === undefined || v === '') throw new Error(name + ' is empty');
  return v;
}

async function main() {
  if (!file) throw new Error('XM_ENV_FILE is empty');
  if (!fs.existsSync(file)) fs.writeFileSync(file, '', { mode: 0o600 });
  var was = setup.envFile.readEnv(file).values;
  var e = process.env;
  var site = e.XM_DOMAIN ? (e.XM_CERTBOT === '1' ? 'https://' : 'http://') + e.XM_DOMAIN : null;
  var values = {
    NODE_ENV: 'production',
    LOG_DIR: path.join(need('XM_VAR'), 'logs'),
    XEPLR_MONITOR_PORT: need('XM_API_PORT'),
    AUTH_PORT: need('XM_AUTH_PORT'),
    AUTH_URL: 'http://127.0.0.1:' + need('XM_AUTH_PORT'),
    DB_API: 'xeplr_monitor_api',
    // The backup jobs' own database (@xeplr/jobs), and where a dump is written
    // before it goes to S3 (and is then deleted).
    DB_JOBS: 'xeplr_monitor_jobs',
    XEPLR_DATA_DIR: path.join(need('XM_VAR'), 'data'),
    AUTH_DB_NAME: 'xeplr_monitor_auth',
    REDIS_HOST: e.XM_REDIS_HOST || '127.0.0.1',
    REDIS_PORT: e.XM_REDIS_PORT || '6379',
    // The root-owned command sudoers allows (deploy/control.sh, installed by install.sh).
    MONITOR_CONTROL_COMMAND: '/usr/local/libexec/xeplr-monitor-control'
  };
  // Which permission files the release ships: rewritten every deploy, so a
  // release that adds one reaches installs made before it.
  values.XEPLR_AUTH_MIGRATIONS = schema.byName.XEPLR_AUTH_MIGRATIONS.derive({});
  if (e.XM_REDIS_PASSWORD) values.REDIS_PASSWORD = e.XM_REDIS_PASSWORD;
  if (e.XM_ADMIN_EMAIL) values.AUTH_SUPER_ADMIN_EMAIL = e.XM_ADMIN_EMAIL;
  if (e.XM_ADMIN_PASSWORD) values.AUTH_SUPER_ADMIN_PASSWORD = e.XM_ADMIN_PASSWORD;
  if (site) {
    values.SERVER_NAME = e.XM_DOMAIN;
    values.AUTH_ACTIVATION_URL = site + '/auth/activate';
    values.AUTH_INVITE_URL = site + '/auth/accept-invite';
    values.AUTH_RESET_URL = site + '/auth/reset-password';
  }
  if (e.XM_DB_HOST) {
    // A new login: both connections are worked out again from it, together.
    Object.assign(values, { DB_HOST: e.XM_DB_HOST, DB_PORT: e.XM_DB_PORT || '5432', DB_USER: e.XM_DB_USER || '', DB_PASSWORD: e.XM_DB_PASSWORD || '' });
    values.XEPLR_MONITOR_CONNECTION = '';
    values.AUTH_DB_CONNECTION_INFO_ENCRYPTED = '';
  }
  // No longer a setting: any service can be watched; roles decide who may.
  if ('MONITOR_ALLOW' in was) values.MONITOR_ALLOW = '';
  setup.envFile.setValues(file, values);

  var out = await setup.prepare(file, schema);
  var now = setup.envFile.readEnv(file).values;
  var left = setup.missing(schema, now);
  console.log('  Settings written (' + (was.ENCRYPTION_KEY ? 'secrets kept' : 'secrets made') +
    (e.XM_DB_HOST ? ', database login set' : (was.XEPLR_MONITOR_CONNECTION ? ', database login kept' : '')) +
    (out.filled.length ? '; filled: ' + out.filled.map(function(f) { return f.split(' ')[0]; }).join(', ') : '') + ')');
  if (left.core.length) {
    console.log('  Still needed, asked on the setup page: ' + left.core.join(', '));
    process.exit(3);
  }
}

main().catch(function(err) { console.error('  ' + err.message); process.exit(1); });
