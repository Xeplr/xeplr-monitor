// Where an installed release finds things (1.1: installed by npm). The env
// file in <root>/shared from both release layouts — node_modules/@xeplr/monitor/api
// (1.1+) and <release>/api (before) — and a checkout's own; a package's command
// and the permission folders found where npm put them.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var { execFileSync } = require('child_process');
var { envFileFor, authMigrations } = require('../setup.schema.js');

test('the env file: <root>/shared from either release layout, else beside the API', function(t) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), 'xm-layout-'));
  t.after(function() { fs.rmSync(root, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(root, 'shared'));
  fs.writeFileSync(path.join(root, 'shared', 'production.env'), 'X=1\n');
  var npmApi = path.join(root, 'releases', '20261203', 'node_modules', '@xeplr', 'monitor', 'api');
  var oldApi = path.join(root, 'releases', '20261112', 'api');
  [npmApi, oldApi].forEach(function(d) { fs.mkdirSync(d, { recursive: true }); });
  var env = { NODE_ENV: 'production' };
  assert.equal(envFileFor(npmApi, env), path.join(root, 'shared', 'production.env'), 'installed by npm');
  assert.equal(envFileFor(oldApi, env), path.join(root, 'shared', 'production.env'), 'before 1.1');
  assert.equal(envFileFor(oldApi, { NODE_ENV: 'development' }), path.join(oldApi, 'development.env'), 'no such file in shared: beside the API');
  var checkout = path.join(root, 'checkout', 'api');
  fs.mkdirSync(checkout, { recursive: true });
  assert.equal(envFileFor(checkout, env), path.join(checkout, 'production.env'), 'a checkout: beside the API');
});

test('a package\'s command and the permission folders, where npm put them', function() {
  var api = path.join(__dirname, '..');
  var bin = function(pkg, cmd) { return execFileSync(process.execPath, [path.join(api, '..', 'deploy', 'bin-of.cjs'), api, pkg, cmd], { encoding: 'utf8' }).trim(); };
  var dotenv = bin('dotenv-cli', 'dotenv');
  assert.ok(fs.existsSync(dotenv) && /dotenv-cli/.test(dotenv), 'a command-only package is found too');
  assert.ok(fs.existsSync(bin('@xeplr/auth', 'xeplr-auth-migrate')));
  assert.throws(function() { execFileSync(process.execPath, [path.join(api, '..', 'deploy', 'bin-of.cjs'), api, '@xeplr/auth', 'nope'], { stdio: 'pipe' }); }, /no command nope/);
  var dirs = authMigrations();
  assert.equal(dirs.length, 3);
  dirs.forEach(function(d) { assert.ok(path.isAbsolute(d) && fs.existsSync(d), d); });
});
