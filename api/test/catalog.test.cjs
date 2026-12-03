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
