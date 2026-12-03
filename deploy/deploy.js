#!/usr/bin/env node
// INSTALL OR UPDATE XEPLR-MONITOR ON THIS SERVER — run on the server itself,
// signed in there the usual way. There is no remote deploy: the installer
// installs the machine it runs on. A release is `npm install` of this very
// version of @xeplr/monitor (published ready to run: the page built, the
// API's packages pinned), so nothing is copied or built on the server. From
// a checkout, the checkout is packed and that pack is installed.
//
//   npx -y @xeplr/monitor                      install here, asking what it needs
//   npx -y @xeplr/monitor@latest --update      a new version, nothing asked
//   node deploy/deploy.js [--update]           the same, from a checkout
//
// It asks for what it needs as it goes and stores nothing but the app's own
// settings file. Secrets are made on the server; passwords are typed (hidden)
// and go only to deploy/install.sh, on its input — never arguments, which
// would sit in the shell's history and in `ps`. The questions are
// @xeplr/cli's (the same prompt the app was made with).
//
// install.sh runs as root: run this as root, or sudo asks its password once,
// first — before any question, so the install never stops for it.
var fs = require('fs');
var os = require('os');
var path = require('path');
var { spawn, spawnSync, execFileSync } = require('child_process');
var { createSession } = require('@xeplr/cli/lib/prompt');

var OPTIONS = {
  ports: 'Its ports: the first of three (sign-in is +1, the API +2)?',
  'db-host': 'Postgres host (blank: keep the login set before, or ask on the setup page)?',
  'db-port': 'Postgres port?',
  'db-user': 'Postgres user (one that may create databases)?',
  'redis-host': 'Redis host?',
  'redis-port': 'Redis port?',
  'admin-email': 'Super Admin email, to sign in with?',
  domain: 'Its own web address, e.g. monitor.xeplr.com (for nginx and the links in its emails)?'
};
var DEFAULTS = { ports: '19400', 'db-port': '5432', 'db-user': 'postgres', 'redis-host': '127.0.0.1', 'redis-port': '6379' };

/** This installer's own folder: the whole app, as git or npx put it here. */
var SELF = path.resolve(__dirname, '..');

/**
 * What install.sh installs with npm: --package when given (a version or a
 * packed .tgz, for testing a build); run from npm (npx), this very version;
 * from a checkout, a pack of it (its prepack builds the page).
 */
function packageSpec(given) {
  if (given.package) return /\.tgz$/.test(given.package) ? path.resolve(given.package) : given.package;
  if (SELF.split(path.sep).indexOf('node_modules') >= 0) return '@xeplr/monitor@' + version();
  var out = execFileSync('npm', ['pack', '--pack-destination', os.tmpdir(), '--loglevel=error'], { cwd: SELF, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  var tgz = path.join(os.tmpdir(), out.trim().split('\n').pop());
  fs.chmodSync(tgz, 0o644);
  return tgz;
}

function parseArgs(argv) {
  var out = {};
  for (var i = 0; i < argv.length; i++) {
    var m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) throw new Error('Not an option: ' + argv[i] + ' (--help lists them)');
    if (m[1] === 'help' || m[1] === 'yes' || m[1] === 'no-certbot' || m[1] === 'update') { out[m[1]] = true; continue; }
    if (m[1] === 'certbot') { out.certbot = m[2] !== undefined ? m[2] : 'y'; continue; }
    if (m[1] === 'package') { out.package = m[2] !== undefined ? m[2] : argv[++i]; continue; }
    if (OPTIONS[m[1]] === undefined) throw new Error('Unknown option --' + m[1] + ' (--help lists them)');
    out[m[1]] = m[2] !== undefined ? m[2] : argv[++i];
  }
  return out;
}

// The Super Admin password is substituted into SQL by the sign-in migrations,
// so the characters that would break that are refused — @xeplr/cli's rule.
function adminPasswordProblem(v) {
  if (v.length < 8) return 'At least 8 characters.';
  if (/["'\s$#]/.test(v)) return 'No quotes, spaces, $ or # — it is substituted into SQL.';
  return null;
}

/** A value as one bash word: 'it'\''s'. */
function quote(v) { return "'" + String(v).replace(/'/g, "'\\''") + "'"; }

async function gather(given, session) {
  var v = Object.assign({}, given);
  var askFor = async function(k, validate) {
    if (v[k] === undefined) v[k] = await session.ask('  ' + OPTIONS[k], { default: DEFAULTS[k], validate: validate });
  };
  session.say('\n  Install xeplr-monitor on this server (' + os.hostname() + '). Enter takes the value in brackets.\n');
  await askFor('ports', function(x) { return /^\d{4,5}$/.test(x) ? true : 'A port number.'; });

  session.say('\n  The database and Redis it uses (on this server, or reachable from it).');
  await askFor('db-host');
  if (v['db-host']) {
    await askFor('db-port', function(x) { return /^\d+$/.test(x) ? true : 'A number.'; });
    await askFor('db-user');
    v.dbPassword = process.env.XM_DB_PASSWORD !== undefined ? process.env.XM_DB_PASSWORD : await session.askSecret('  Postgres password?');
  }
  await askFor('redis-host');
  await askFor('redis-port', function(x) { return /^\d+$/.test(x) ? true : 'A number.'; });
  v.redisPassword = process.env.XM_REDIS_PASSWORD !== undefined ? process.env.XM_REDIS_PASSWORD : await session.askSecret('  Redis password (blank: none, or keep)?');

  session.say('\n  Who signs in first. More people are added in the app (Admin).');
  await askFor('admin-email', function(x) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) ? true : 'That is not an email address.'; });
  v.adminPassword = process.env.XM_ADMIN_PASSWORD;
  if (v.adminPassword === undefined) {
    for (;;) {
      v.adminPassword = await session.askSecret('  Super Admin password (blank: keep the one set before)?');
      var problem = v.adminPassword ? adminPasswordProblem(v.adminPassword) : null;
      if (problem) { session.say('  ' + problem); continue; }
      if (v.adminPassword && (await session.askSecret('  Again?')) !== v.adminPassword) { session.say('  The two are not the same.'); continue; }
      break;
    }
  } else if (v.adminPassword && adminPasswordProblem(v.adminPassword)) throw new Error('XM_ADMIN_PASSWORD: ' + adminPasswordProblem(v.adminPassword));

  await askFor('domain', function(x) { return !x || /^[A-Za-z0-9.-]+$/.test(x) ? true : 'A web address like monitor.xeplr.com.'; });
  if (!v.domain) session.say('  No web address: on a first install the monitor opens its setup page and asks for one before anyone can sign in.');
  if (v.domain && v.certbot === undefined && !v['no-certbot']) v.certbot = (await session.confirm('  Get an https certificate for it with certbot now?', true)) ? 'y' : 'n';
  return v;
}

function version() { return require('../package.json').version; }

function summary(v) {
  var p = Number(v.ports);
  return [
    '  Server     this one (' + os.hostname() + ')',
    '  Installs   ' + v.packageSpec,
    '  Runs       sign-in on ' + (p + 1) + ', the API on ' + (p + 2) + ' (xeplr-monitor-auth, xeplr-monitor-api)',
    '  Postgres   ' + (v['db-host'] ? v['db-user'] + '@' + v['db-host'] + ':' + v['db-port'] + ' (password set)' : 'the login set before, or the setup page'),
    '  Redis      ' + v['redis-host'] + ':' + v['redis-port'],
    '  nginx      ' + (v.domain ? v.domain + (/^y/i.test(v.certbot || '') ? ', https (certbot)' : ', http only') : 'left alone'),
    '  Admin      ' + v['admin-email'] + (v.adminPassword ? ' (password set)' : ' (password kept)')
  ].join('\n');
}

function isRoot() { return typeof process.getuid === 'function' && process.getuid() === 0; }

/** Root for the install, asked once and first: sudo reads the terminal itself, before the questions take stdin. */
function sudoFirst() {
  if (isRoot()) return;
  var r = spawnSync('sudo', ['-v'], { stdio: 'inherit' });
  if (r.error && r.error.code === 'ENOENT') throw new Error('sudo is not installed: run this as root');
  if (r.status !== 0) throw new Error('The install needs root: sudo was refused');
}

/** install.sh as root, with the values above it, on bash's input (never arguments). */
function install(values) {
  var input = Object.keys(values).map(function(k) { return k + '=' + quote(values[k]); }).join('\n') + '\n' +
    fs.readFileSync(path.join(__dirname, 'install.sh'), 'utf8');
  var cmd = isRoot() ? 'bash' : 'sudo';
  var args = isRoot() ? ['-s'] : ['-n', 'bash', '-s'];
  return new Promise(function(resolve, reject) {
    var child = spawn(cmd, args, { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', function(e) { reject(new Error(e.message)); });
    child.on('close', function(code) { code ? reject(new Error('The install stopped (see above)')) : resolve(); });
    child.stdin.end(input);
  });
}

/** The answers as install.sh's XM_* values. */
function valuesOf(v) {
  return {
    XM_PACKAGE: v.packageSpec, XM_PORT_BASE: v.ports,
    XM_DB_HOST: v['db-host'] || '', XM_DB_PORT: v['db-port'] || '', XM_DB_USER: v['db-user'] || '', XM_DB_PASSWORD: v.dbPassword || '',
    XM_REDIS_HOST: v['redis-host'], XM_REDIS_PORT: v['redis-port'], XM_REDIS_PASSWORD: v.redisPassword || '',
    XM_ADMIN_EMAIL: v['admin-email'], XM_ADMIN_PASSWORD: v.adminPassword || '',
    XM_DOMAIN: v.domain || '', XM_CERTBOT: v.domain && /^y/i.test(v.certbot || '') ? '1' : '0'
  };
}

async function main() {
  var given = parseArgs(process.argv.slice(2));
  if (given.help) {
    console.log('xeplr-monitor install [options] — run on the server it installs. Anything not given is asked; passwords are always\nasked (or XM_DB_PASSWORD, XM_REDIS_PASSWORD, XM_ADMIN_PASSWORD in the environment, for a script).\n');
    Object.keys(OPTIONS).forEach(function(k) { console.log('  --' + k.padEnd(12) + OPTIONS[k].replace(/\?$/, '') + (DEFAULTS[k] ? ' (default ' + DEFAULTS[k] + ')' : '')); });
    console.log('  --certbot / --no-certbot, --yes (install without asking to confirm)');
    console.log('  --update        install this version and restart; asks nothing');
    console.log('  --package <x>   what npm installs instead of this version: another version, or a packed .tgz (to test a build)');
    return;
  }
  if (process.platform !== 'linux') throw new Error('Run this on the server it installs: the monitor runs on Linux with systemd');
  sudoFirst();
  if (given.update) {
    var spec = packageSpec(given);
    console.log('\n  Updating this server to ' + spec + '. Everything else stays as it is.\n');
    await install({ XM_UPDATE: '1', XM_PACKAGE: spec });
    console.log('\n  Updated.');
    return;
  }
  var session = createSession();
  try {
    var v = await gather(given, session);
    v.packageSpec = packageSpec(given);
    session.say('\n' + summary(v) + '\n');
    if (!given.yes && !(await session.confirm('  Install?', false))) { session.say('  Nothing done.'); return; }
    session.say('');
    await install(valuesOf(v));
    var site = v.domain ? (/^y/i.test(v.certbot || '') ? 'https://' : 'http://') + v.domain : null;
    session.say('\n  ' + (site ? 'Open ' + site + ' and sign in as ' + v['admin-email'] + '.' : 'Point nginx at it (README), or install again with --domain.') + ' Keep its ports closed in the firewall: nginx is the way in.');
  } finally {
    session.close();
  }
}

main().catch(function(err) { console.error('\n  ' + err.message); process.exit(1); });
