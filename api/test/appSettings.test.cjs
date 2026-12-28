// App settings (routes/appSettings.js) over a real Postgres: who may (the
// permission AND the Super Admin role), what it shows, a save written to the
// env file and audited in settings_audit, and the restart. The request carries
// what the auth gate puts on it (req.access, req.user). Skipped without Postgres.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var express = require('express');
var setup = require('@xeplr/setup');
var db = require('@xeplr/db');
var { encrypt } = require('@xeplr/utils/isomorphic/crypto');

var PG = { host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT || 5432), user: process.env.PG_USER || os.userInfo().username, password: process.env.PG_PASSWORD || '' };

async function pgAnswers() {
  var pg = require('pg');
  var c = new pg.Client(Object.assign({ database: 'postgres', connectionTimeoutMillis: 2000 }, PG));
  try { await c.connect(); await c.end(); return true; } catch (_) { return false; }
}

test('App settings: Super Admin only, saves into the env file, audits by name, restarts', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var tag = 'xm_as_' + crypto.randomBytes(3).toString('hex');
  var key = crypto.randomBytes(32).toString('hex');
  var conn = await encrypt(JSON.stringify(PG), key);
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-appsettings-'));
  var envFile = path.join(dir, 'production.env');
  var values = {
    NODE_ENV: 'production', ENCRYPTION_KEY: key, AUTH_JWT_SECRET: 'j'.repeat(64), AUTH_PORT: '19401', AUTH_URL: 'http://127.0.0.1:19401',
    AUTH_DB_NAME: tag + '_auth', XEPLR_AUTH_MIGRATIONS: './migrations-auth', AUTH_SUPER_ADMIN_EMAIL: 'root@m.local', AUTH_SUPER_ADMIN_PASSWORD: 'pw',
    REDIS_PREFIX: 'xeplr-monitor:', AUTH_TENANT_HEADER: 'none', AUTH_REGISTER_ROLES: 'Viewer',
    AUTH_ACTIVATION_URL: 'https://m.local/auth/activate', AUTH_RESET_URL: 'https://m.local/auth/reset-password', AUTH_INVITE_URL: 'https://m.local/auth/accept-invite',
    XEPLR_MONITOR_PORT: '19402', DB_API: tag + '_api', XEPLR_MONITOR_CONNECTION: conn, AUTH_DB_CONNECTION_INFO_ENCRYPTED: conn,
    DB_JOBS: tag + '_jobs', XEPLR_DATA_DIR: dir, LOG_DIR: dir, AUTH_ROUTES: 'closed'
  };
  setup.envFile.setValues(envFile, values);
  Object.assign(process.env, values);
  var resolved = await db.resolveConfig('api', conn);
  await db.ensureDatabaseFor(resolved, values.DB_API);
  t.after(async function() {
    await db.destroyAll().catch(function() {});
    var pg = require('pg');
    var c = new pg.Client(Object.assign({ database: 'postgres' }, PG));
    await c.connect();
    await c.query('DROP DATABASE IF EXISTS "' + values.DB_API + '" WITH (FORCE)');
    await c.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await db.sqlMigrator.up({ db: values.DB_API, dir: path.join(__dirname, '..', 'migrations'), connectionName: 'api' });

  var cfg = require('../setup.schema.js').config(path.join(__dirname, '..'), values);
  // The encrypted login this key reads is fine; one it cannot read is named.
  assert.deepEqual(await setup.verify(cfg.schema, values), []);
  var other = await encrypt(JSON.stringify(PG), crypto.randomBytes(32).toString('hex'));
  var bad = await setup.verify(cfg.schema, Object.assign({}, values, { XEPLR_MONITOR_CONNECTION: other }));
  assert.equal(bad[0].name, 'XEPLR_MONITOR_CONNECTION');
  assert.match(bad[0].reason, /cannot be read with this ENCRYPTION_KEY/);
  var empty = await setup.verify(cfg.schema, Object.assign({}, values, { XEPLR_MONITOR_CONNECTION: await encrypt('{}', key) }));
  assert.match(empty[0].reason, /holds no database server/);

  var restarts = 0;
  var router = require('../routes/appSettings')(Object.assign({}, cfg, { env: values }), { envFile: envFile, restartDelayMs: 1, onRestart: function() { restarts++; } });
  var who = {};
  var app = express();
  app.use(express.json());
  app.use(function(req, res, next) { req.access = who.access; req.user = who.user; next(); });
  app.use('/api/app-settings', router);
  var server = app.listen(0, '127.0.0.1');
  await new Promise(function(r) { server.on('listening', r); });
  t.after(function() { server.close(); });
  var url = 'http://127.0.0.1:' + server.address().port + '/api/app-settings';
  var API = require('../routes/appSettings').API;
  var all = [API.view, API.check, API.save];
  function call(method, sub, body) {
    return fetch(url + (sub || ''), { method: method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(async function(r) { return { status: r.status, body: await r.json() }; });
  }

  who = { access: { apis: [], roles: ['Super Admin'] }, user: { id: 'u1', email: 'root@m.local' } };
  assert.equal((await call('GET')).status, 403, 'no permission row: refused');
  who = { access: { apis: all, roles: ['CompanyAdmin'] }, user: { id: 'u2', email: 'ca@m.local' } };
  var ca = await call('GET');
  assert.equal(ca.status, 403);
  assert.equal(ca.body.code, 'SYSTEM_SCOPE', 'a company admin never sees the install\'s settings');

  who = { access: { apis: all, roles: ['Super Admin'] }, user: { id: 'u1', email: 'root@m.local' } };
  var view = await call('GET');
  assert.equal(view.status, 200);
  var conn1 = view.body.settings.find(function(s) { return s.name === 'XEPLR_MONITOR_CONNECTION'; });
  assert.equal(conn1.secret, true);
  assert.ok(!('value' in conn1));
  assert.equal(JSON.stringify(view.body).indexOf(key), -1, 'the key is nowhere in the answer');
  var checked = await call('POST', '/check', { values: { SMTP_FROM: 'a@example.com' } });
  assert.ok(checked.body.problems.length);
  var saved = await call('POST', '', { values: { SMTP_HOST: 'mail.m.local' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.restartSeconds, 20);
  assert.equal(setup.envFile.readEnv(envFile).values.SMTP_HOST, 'mail.m.local');
  await new Promise(function(r) { setTimeout(r, 50); });
  assert.equal(restarts, 1);
  var knex = await require('../db/setup');
  var rows = await knex('settings_audit').select('userId', 'userEmail', 'names');
  assert.deepEqual(rows, [{ userId: 'u1', userEmail: 'root@m.local', names: ['SMTP_HOST'] }]);

  // Built without setup (a test app): no settings screen at all.
  var none = express().use('/s', require('../routes/appSettings')()).listen(0, '127.0.0.1');
  await new Promise(function(r) { none.on('listening', r); });
  assert.equal((await fetch('http://127.0.0.1:' + none.address().port + '/s')).status, 404);
  none.close();
});
