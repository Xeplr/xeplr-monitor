// What this app registers with auth (routes/catalog.js) is exactly what its
// routers serve: listed from the REAL routers with @xeplr/auth's catalogCheck,
// never a hand-kept list. And every label names an `apis` row this app's
// migrations-auth inserts, in the same group, so the path row auth adds gets
// that row's roles. Needs no database.
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var path = require('path');
var express = require('express');
var check = require('@xeplr/auth').catalogCheck;

check.recordRoutes(express);   // before any router is built
var catalog = require('../routes/catalog');
var base = require('../routes');
var monitor = require('../routes/monitor');
var appSettings = require('../routes/appSettings');

function served(router) {
  var app = express();
  app.use(router);
  var listed = check.listRoutes(app);
  assert.deepEqual(listed.unknown || [], [], 'every router was built after recordRoutes');
  return listed.routes.map(function(r) { return r.method.toUpperCase() + ' ' + r.path; }).sort();
}
function listed(cat) {
  return cat.routes.map(function(r) { return r.method + ' ' + r.path; }).sort();
}

test('routes/index.js serves exactly catalog.base', function() {
  assert.deepEqual(listed(catalog.base), served(base));
});

test('routes/monitor.js serves exactly catalog.monitor', function() {
  assert.deepEqual(listed(catalog.monitor), served(monitor));
});

test('routes/appSettings.js serves exactly catalog.appSettings', function() {
  var cfg = require('../setup.schema.js').config(path.join(__dirname, '..'), {});
  var router = appSettings(Object.assign({}, cfg, { env: {} }));
  assert.deepEqual(listed(catalog.appSettings), served(router));
});

test('every label is an apis row of migrations-auth, in the route\'s group', function() {
  var dir = path.join(__dirname, '..', 'migrations-auth');
  var sql = fs.readdirSync(dir).filter(function(f) { return /\.sql$/.test(f); }).map(function(f) { return fs.readFileSync(path.join(dir, f), 'utf8'); }).join('\n');
  var rows = {};
  var re = /INSERT INTO "apis"[\s\S]*?FROM \(VALUES([\s\S]*?)\) AS v/g, m, p;
  while ((m = re.exec(sql))) {
    var pair = /\(\s*'((?:[^']|'')*)'\s*,\s*'([^']*)'/g;
    while ((p = pair.exec(m[1]))) rows[p[1].replace(/''/g, "'")] = p[2];
  }
  [catalog.base, catalog.monitor, catalog.appSettings].forEach(function(cat) {
    var groups = new Set(cat.groups);
    cat.routes.forEach(function(r) {
      var name = r.method + ' ' + r.path;
      if (r.public) return;
      assert.ok(groups.has(r.group), name + ' names group ' + r.group + ', not declared');
      if (!r.label) return;
      assert.ok(rows[r.label], name + ': label "' + r.label + '" is no apis row in migrations-auth');
      assert.equal(rows[r.label], r.group, name + ': label "' + r.label + '" is in ' + rows[r.label]);
    });
  });
});

// mounts() as app.js uses it: every router the API mounts, each with the
// catalog that is registered for it — the packages' own included. Jobs'
// router needs its connection, so this half runs on a real Postgres (a
// scratch database, dropped after) and is skipped without one.
var os = require('os');
var PG = { host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT || 5432), user: process.env.PG_USER || os.userInfo().username, password: process.env.PG_PASSWORD || '' };
async function pgAnswers() {
  var c = new (require('pg').Client)(Object.assign({ database: 'postgres', connectionTimeoutMillis: 2000 }, PG));
  try { await c.connect(); await c.end(); return true; } catch (e) { return false; }
}

test('every router mounts() gives the app carries a catalog equal to what it serves', async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres at ' + PG.host + ':' + PG.port); return; }
  var jobs = require('@xeplr/jobs');
  var db = 'xm_catalog_' + require('crypto').randomBytes(4).toString('hex');
  t.after(async function() {
    if (conn && conn.destroy) await conn.destroy();
    var c = new (require('pg').Client)(Object.assign({ database: 'postgres' }, PG));
    await c.connect();
    await c.query('DROP DATABASE IF EXISTS "' + db + '" WITH (FORCE)');
    await c.end();
  });
  var conn = await jobs.init({ database: db, connection: PG, defaultActions: false });

  var mounts = base.mounts();
  assert.deepEqual(Object.keys(mounts), ['/api/monitor/connections', '/api/monitor', '/api', '/']);
  assert.equal(mounts['/api/monitor/connections'].catalog, require('@xeplr/backups').catalog);
  assert.equal(mounts['/api'].catalog, jobs.catalog);
  assert.equal(mounts['/api/monitor'].catalog, catalog.monitor);
  assert.equal(mounts['/'].catalog, catalog.base);
  Object.keys(mounts).forEach(function(at) {
    assert.deepEqual(listed(mounts[at].catalog), served(mounts[at].router), at + ': its catalog is what its router serves');
  });
});

// AUTH RUNS AUTH_ROUTES=closed: a request no `apis` row matches, or whose row
// no role holds, is refused to everyone. So the whole API as app.js mounts it
// (/api/app-settings, then mounts()) is listed from the REAL routers, and the
// catalog is the one the REAL permission files make on a fresh install
// (auth's own, then authMigrations() in its order, into a scratch database).
// All four of findGaps' lists must be empty: no route without its row, no row
// without a role or a group, nothing mapped to Super Admin alone except the
// system-scope App settings. Real Postgres; skipped without one.
test('every route the API serves has its apis row, a group and a role besides Super Admin', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres at ' + PG.host + ':' + PG.port); return; }
  var crypto = require('crypto');
  var dbLib = require('@xeplr/db');
  var encrypt = require('@xeplr/utils/isomorphic/crypto').encrypt;
  var jobs = require('@xeplr/jobs');
  var jobsDb = 'xm_gaps_' + crypto.randomBytes(4).toString('hex');
  var saved = { ENCRYPTION_KEY: process.env.ENCRYPTION_KEY, AUTH_SUPER_ADMIN_EMAIL: process.env.AUTH_SUPER_ADMIN_EMAIL, AUTH_SUPER_ADMIN_PASSWORD: process.env.AUTH_SUPER_ADMIN_PASSWORD };
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.AUTH_SUPER_ADMIN_EMAIL = 'root@m.local';
  process.env.AUTH_SUPER_ADMIN_PASSWORD = crypto.randomBytes(12).toString('hex');
  var conn;
  t.after(async function() {
    if (conn && conn.destroy) await conn.destroy();
    await dbLib.destroyAll().catch(function() {});
    Object.keys(saved).forEach(function(k) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    var c = new (require('pg').Client)(Object.assign({ database: 'postgres' }, PG));
    await c.connect();
    await c.query('DROP DATABASE IF EXISTS "' + jobsDb + '" WITH (FORCE)');
    await c.end();
  });
  conn = await jobs.init({ database: jobsDb, connection: PG, defaultActions: false });

  // The API as app.js mounts it.
  var cfg = require('../setup.schema.js').config(path.join(__dirname, '..'), {});
  var api = express();
  api.use('/api/app-settings', appSettings(Object.assign({}, cfg, { env: {} })));
  var mounts = base.mounts();
  Object.keys(mounts).forEach(function(at) { api.use(at, mounts[at].router); });
  var listedApi = check.listRoutes(api);
  assert.deepEqual(listedApi.unknown, [], 'every router was built after recordRoutes');
  assert.ok(listedApi.routes.length >= 40, 'the routes were found (' + listedApi.routes.length + ')');

  await dbLib.resolveConfig('auth', await encrypt(JSON.stringify(PG), process.env.ENCRYPTION_KEY));
  var cat = await check.buildCatalog({ connectionName: 'auth', dirs: require('../setup.schema.js').authMigrations() });
  var gaps = check.findGaps({ routes: listedApi.routes, catalog: cat, publicPaths: require('../app').PUBLIC_PATHS });
  assert.deepEqual(gaps, { notInCatalog: [], unmapped: [], superAdminOnly: [], noGroup: [] });

  // The only rows Super Admin holds alone are App settings', system scope.
  var alone = cat.filter(function(r) { return /^(GET|POST|PATCH|DELETE) \/(api|whoami|$)/.test(r.name) && r.roles.length === 1; });
  alone.forEach(function(r) { assert.equal(r.scope, 'system', r.name + ' is Super Admin\'s alone and not system scope'); });
  assert.deepEqual(alone.map(function(r) { return r.name; }).sort(), ['GET /api/app-settings', 'POST /api/app-settings', 'POST /api/app-settings/check']);
});
