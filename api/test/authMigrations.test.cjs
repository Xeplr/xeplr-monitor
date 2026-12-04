// The permission files, run the way a FRESH install runs them: auth's own,
// then authMigrations() in its order, into an empty auth database. Grants an
// app file gives to a package's rows (0011: jobs for Admin and Editor) only
// land if the package's rows were written first — on a database that already
// had them the order hides the mistake. Real Postgres; skipped without one.
var test = require('node:test');
var assert = require('node:assert/strict');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var db = require('@xeplr/db');
var { encrypt } = require('@xeplr/utils/isomorphic/crypto');
var { authMigrations } = require('../setup.schema.js');

var PG = { host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT || 5432), user: process.env.PG_USER || os.userInfo().username, password: process.env.PG_PASSWORD || '' };

async function pgAnswers() {
  var c = new (require('pg').Client)(Object.assign({ database: 'postgres', connectionTimeoutMillis: 2000 }, PG));
  try { await c.connect(); await c.end(); return true; } catch (_) { return false; }
}

test('a fresh install: Admin gets all of jobs, Editor all but pause/resume, Viewer only sees', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var name = 'xm_authmig_' + crypto.randomBytes(3).toString('hex');
  var saved = { ENCRYPTION_KEY: process.env.ENCRYPTION_KEY, AUTH_SUPER_ADMIN_EMAIL: process.env.AUTH_SUPER_ADMIN_EMAIL, AUTH_SUPER_ADMIN_PASSWORD: process.env.AUTH_SUPER_ADMIN_PASSWORD };
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.AUTH_SUPER_ADMIN_EMAIL = 'root@m.local';
  process.env.AUTH_SUPER_ADMIN_PASSWORD = crypto.randomBytes(12).toString('hex');
  var resolved = await db.resolveConfig(name, await encrypt(JSON.stringify(PG), process.env.ENCRYPTION_KEY));
  await db.ensureDatabaseFor(resolved, name);
  t.after(async function() {
    await db.destroyAll().catch(function() {});
    Object.keys(saved).forEach(function(k) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    var c = new (require('pg').Client)(Object.assign({ database: 'postgres' }, PG));
    await c.connect();
    await c.query('DROP DATABASE IF EXISTS "' + name + '" WITH (FORCE)');
    await c.end();
  });

  await db.sqlMigrator.up({
    db: name, connectionName: name,
    dir: path.join(path.dirname(require.resolve('@xeplr/auth/package.json')), 'migrations'),
    extDir: authMigrations().join(',')
  });

  var c = new (require('pg').Client)(Object.assign({ database: name }, PG));
  await c.connect();
  var rows = (await c.query('SELECT r.name AS role, a."apiGroup" AS grp FROM "apisRolesMapping" m JOIN roles r ON r.id = m."roleId" JOIN apis a ON a.id = m."apiId" WHERE a."apiGroup" LIKE \'jobs:%\' GROUP BY 1, 2')).rows;
  var menus = (await c.query('SELECT DISTINCT r.name AS role FROM "menuRolesMapping" x JOIN roles r ON r.id = x."roleId" JOIN menus mn ON mn.id = x."menuId" WHERE mn."menuGroup" = \'jobs:view\'')).rows;
  await c.end();
  function groupsOf(role) { return rows.filter(function(r) { return r.role === role; }).map(function(r) { return r.grp; }).sort(); }

  assert.deepEqual(groupsOf('Admin'), ['jobs:create', 'jobs:manage', 'jobs:run', 'jobs:view']);
  assert.deepEqual(groupsOf('Editor'), ['jobs:create', 'jobs:run', 'jobs:view']);
  assert.deepEqual(groupsOf('Viewer'), ['jobs:view']);
  var withMenu = menus.map(function(r) { return r.role; });
  assert.ok(withMenu.indexOf('Admin') > -1 && withMenu.indexOf('Editor') > -1, 'the Jobs menus for Admin and Editor: ' + withMenu.join(', '));
});
