// SETTINGS NEVER FAIL A DEPLOY — for real: deploy/settings.cjs writing a
// production.env through the app's schema (secrets made once and kept, the
// database login encrypted and its password cleared, exit 3 when the setup
// page must ask for the rest), and bin/www booting into setup mode, then — on
// a real Postgres, when one answers — into the app.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var cp = require('child_process');

var apiDir = path.join(__dirname, '..');
var SETTINGS = path.join(apiDir, '..', 'deploy', 'settings.cjs');
var PG = { host: process.env.PG_HOST || 'localhost', port: process.env.PG_PORT || '5432', user: process.env.PG_USER || os.userInfo().username, password: process.env.PG_PASSWORD || '' };
var setup = require('@xeplr/setup');
var { decrypt } = require('@xeplr/utils/isomorphic/crypto');

function settings(file, extra) {
  var env = Object.assign({}, process.env, {
    XM_ENV_FILE: file, XM_AUTH_PORT: '19401', XM_API_PORT: '19402', XM_VAR: path.dirname(file),
    XM_ADMIN_EMAIL: 'root@monitor.local', XM_DOMAIN: '', XM_CERTBOT: '0',
    XM_DB_HOST: '', XM_DB_PORT: '', XM_DB_USER: '', XM_DB_PASSWORD: '', XM_ADMIN_PASSWORD: ''
  }, extra || {});
  return cp.spawnSync(process.execPath, [SETTINGS, apiDir], { env: env, encoding: 'utf8' });
}

test('deploy/settings.cjs: setup page for what is missing, then a complete file; secrets kept across deploys', async function() {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-settings-'));
  var file = path.join(dir, 'production.env');
  var first = settings(file);
  assert.equal(first.status, 3, 'no database login yet: the setup page asks (' + first.stdout + first.stderr + ')');
  assert.match(first.stdout, /Still needed, asked on the setup page: .*DB_HOST/);
  var v1 = setup.envFile.readEnv(file).values;
  assert.match(v1.ENCRYPTION_KEY, /^[0-9a-f]{64}$/);
  assert.ok(v1.AUTH_SUPER_ADMIN_PASSWORD, 'a first password was made');
  assert.ok(fs.readFileSync(path.join(dir, 'FIRST_LOGIN'), 'utf8').indexOf(v1.AUTH_SUPER_ADMIN_PASSWORD) > -1);
  assert.ok((first.stdout + first.stderr).indexOf(v1.AUTH_SUPER_ADMIN_PASSWORD) === -1, 'never printed');
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');

  var second = settings(file, { XM_DB_HOST: '127.0.0.1', XM_DB_PORT: '5432', XM_DB_USER: 'u', XM_DB_PASSWORD: 'p#w', XM_DOMAIN: 'mon.local', XM_CERTBOT: '1' });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  var v2 = setup.envFile.readEnv(file).values;
  assert.equal(v2.ENCRYPTION_KEY, v1.ENCRYPTION_KEY, 'the key is kept');
  assert.equal(v2.AUTH_SUPER_ADMIN_PASSWORD, v1.AUTH_SUPER_ADMIN_PASSWORD);
  assert.equal(v2.DB_PASSWORD || '', '', 'the plain password is cleared once encrypted');
  var login = JSON.parse(await decrypt(v2.XEPLR_MONITOR_CONNECTION, v2.ENCRYPTION_KEY));
  assert.deepEqual(login, { host: '127.0.0.1', port: 5432, user: 'u', password: 'p#w' });
  assert.equal(v2.AUTH_DB_CONNECTION_INFO_ENCRYPTED, v2.XEPLR_MONITOR_CONNECTION);
  assert.equal(v2.AUTH_RESET_URL, 'https://mon.local/auth/reset-password');
  assert.equal(v2.REDIS_PREFIX, 'xeplr-monitor:');
  // The permission files: this app's, then jobs' and backups', where npm put them — absolute, each there.
  var dirs = v2.XEPLR_AUTH_MIGRATIONS.split(',');
  assert.deepEqual(dirs.map(function(d) { return path.basename(path.dirname(d)) + '/' + path.basename(d); }), ['api/migrations-auth', 'jobs/migrations-auth', 'backups/migrations-auth']);
  dirs.forEach(function(d) { assert.ok(path.isAbsolute(d) && fs.existsSync(d), d); });

  // --update: nothing given → the login and every secret stay.
  var third = settings(file, { XM_ADMIN_EMAIL: 'root@monitor.local' });
  assert.equal(third.status, 0, third.stdout + third.stderr);
  var v3 = setup.envFile.readEnv(file).values;
  assert.equal(v3.XEPLR_MONITOR_CONNECTION, v2.XEPLR_MONITOR_CONNECTION);
  assert.equal(v3.AUTH_JWT_SECRET, v2.AUTH_JWT_SECRET);
  fs.rmSync(dir, { recursive: true, force: true });
});

function boot(nodeEnv) {
  var child = cp.spawn(process.execPath, ['bin/www'], { cwd: apiDir, env: Object.assign({}, process.env, { NODE_ENV: nodeEnv }), stdio: ['ignore', 'pipe', 'pipe'] });
  child.out = '';
  child.stdout.on('data', function(d) { child.out += d; });
  child.stderr.on('data', function(d) { child.out += d; });
  child.exited = new Promise(function(r) { child.on('exit', r); });
  return child;
}

async function until(what, fn, ms, child) {
  var end = Date.now() + (ms || 30000);
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (_) { /* not yet */ }
    if (child && child.exitCode !== null) break;
    await new Promise(function(r) { setTimeout(r, 250); });
  }
  throw new Error('timed out waiting for ' + what + (child ? '\n' + child.out : ''));
}

async function pgAnswers() {
  var pg = require('pg');
  var c = new pg.Client({ host: PG.host, port: Number(PG.port), user: PG.user, password: PG.password, database: 'postgres', connectionTimeoutMillis: 2000 });
  try { await c.connect(); await c.end(); return true; } catch (_) { return false; }
}

test('bin/www: setup mode with nothing set, the app once the settings are complete', { timeout: 180000 }, async function(t) {
  var tag = 'xm_' + crypto.randomBytes(3).toString('hex');
  var nodeEnv = 'test-' + tag;
  var file = path.join(apiDir, nodeEnv + '.env');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-boot-'));
  var port = 30000 + Math.floor(Math.random() * 20000);
  var api = 'http://127.0.0.1:' + port;
  var dbs = [tag + '_api', tag + '_jobs', tag + '_auth'];
  var children = [];
  t.after(async function() {
    children.forEach(function(c) { if (c.exitCode === null) c.kill('SIGKILL'); });
    ['', '.tmp'].forEach(function(x) { fs.rmSync(file + x, { force: true }); });
    ['SETUP_CODE', 'FIRST_LOGIN'].forEach(function(f) { fs.rmSync(path.join(apiDir, f), { force: true }); });
    fs.rmSync(dir, { recursive: true, force: true });
    if (await pgAnswers()) {
      var pg = require('pg');
      var c = new pg.Client({ host: PG.host, port: Number(PG.port), user: PG.user, password: PG.password, database: 'postgres' });
      await c.connect();
      for (var d of dbs) await c.query('DROP DATABASE IF EXISTS "' + d + '" WITH (FORCE)');
      await c.end();
    }
  });
  assert.ok(!fs.existsSync(path.join(apiDir, 'SETUP_CODE')), 'no setup code left over from something else');
  fs.writeFileSync(file, 'XEPLR_MONITOR_PORT=' + port + '\n');
  var a1 = boot(nodeEnv);
  children.push(a1);
  await until('setup mode', function() { return /SETUP MODE/.test(a1.out); }, 30000, a1);
  assert.equal((await fetch(api + '/setup')).status, 200);
  assert.equal((await fetch(api + '/api/monitor/host')).status, 503);
  assert.equal((await (await fetch(api + '/setup/status')).json()).mode, 'setup');
  a1.kill('SIGTERM');
  await a1.exited;

  if (!(await pgAnswers())) { t.diagnostic('no Postgres at ' + PG.host + ':' + PG.port + ' — the running half is skipped'); return; }
  // What the setup page would have written — through the deploy's own path.
  var r = settings(file, { XM_API_PORT: String(port), XM_AUTH_PORT: String(port + 1), XM_VAR: dir, XM_DB_HOST: PG.host, XM_DB_PORT: PG.port, XM_DB_USER: PG.user, XM_DB_PASSWORD: PG.password, XM_DOMAIN: tag + '.local' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  setup.envFile.setValues(file, { NODE_ENV: nodeEnv, DB_API: dbs[0], DB_JOBS: dbs[1], AUTH_DB_NAME: dbs[2] });
  var a2 = boot(nodeEnv);
  children.push(a2);
  await until('the app', async function() { return (await fetch(api + '/health')).status === 200; }, 120000, a2);
  assert.equal((await (await fetch(api + '/setup/status')).json()).mode, 'running');
  assert.equal((await fetch(api + '/api/app-settings')).status, 401, 'signed in only');
  var pg = require('pg');
  var c = new pg.Client({ host: PG.host, port: Number(PG.port), user: PG.user, password: PG.password, database: dbs[0] });
  await c.connect();
  var audit = await c.query("SELECT to_regclass('settings_audit') AS t");
  await c.end();
  assert.equal(audit.rows[0].t, 'settings_audit', 'the audit table is migrated');
});
