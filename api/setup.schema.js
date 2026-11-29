/**
 * EVERY SETTING THIS APP NEEDS, AND HOW EACH ONE GETS A VALUE (@xeplr/setup).
 *
 * So that a deploy never fails because of a setting:
 *   - what can be generated (ENCRYPTION_KEY, AUTH_JWT_SECRET, the first Super
 *     Admin's password) or worked out (the encrypted database logins, the
 *     links in emails, AUTH_URL) is written into the env file by the app;
 *   - what only a person knows (the database server and password, the
 *     database names, the data folder, the Super Admin's email) is asked ONCE
 *     on the app's own setup page — http://<api>/setup, behind the one-time
 *     code in api/SETUP_CODE — when it is missing (bin/www);
 *   - a feature whose settings are missing is OFF, the app runs:
 *       email   SMTP_* (when EMAIL_PROVIDER is smtp) — without it nobody but
 *               the Super Admin can get in (no invites, resets, activations).
 *
 * After setup the same schema is the Super Admin's App settings page
 * (routes/appSettings.js, @xeplr/ui-setup in the UI).
 *
 * The lists come from env.required.js — every library's own requiredEnv —
 * so a requirement a library adds shows up here with nothing to re-type.
 *
 * deploy/settings.cjs (run by deploy/install.sh as root) writes the deploy's
 * answers into the same env file and calls prepare() with this schema, so the
 * deploy and the setup page fill settings the same way.
 *
 *   config(apiDir, env) → { schema, envFile, codeFile, title }
 */
var fs = require('fs');
var path = require('path');
var setup = require('@xeplr/setup');

// The ONE database login, encrypted into each of these (`xeplr encrypt`
// writes the same two).
var CONNECTIONS = ['XEPLR_MONITOR_CONNECTION', 'AUTH_DB_CONNECTION_INFO_ENCRYPTED'];
var DATABASES = ['DB_API', 'AUTH_DB_NAME', 'DB_JOBS'];
var SMTP = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];

function notExample(v) { return /@example\.(com|org)$/.test(v) ? 'still the example address' : null; }

/** https://SERVER_NAME — the address people open. */
function publicUrl(v) { return 'https://' + v.SERVER_NAME; }

/** The database login, encrypted with this install's key; one encryption for both settings. */
function encryptedLogin(encrypt) {
  var made = {};
  return function(v) {
    var login = JSON.stringify([v.DB_HOST, v.DB_PORT, v.DB_USER, v.DB_PASSWORD, v.ENCRYPTION_KEY]);
    if (!made[login]) made[login] = encrypt(JSON.stringify({
      host: v.DB_HOST,
      port: parseInt(v.DB_PORT || '5432', 10),
      user: v.DB_USER || 'postgres',
      password: v.DB_PASSWORD || ''
    }), v.ENCRYPTION_KEY);
    return made[login];
  };
}

function about(encrypt, decrypt) {
  var a = {
    ENCRYPTION_KEY: { kind: 'generated', generate: 'hex', secret: true, label: 'Encryption key',
      locked: 'Encrypts the stored database logins: a new key would make every one of them unreadable.' },
    AUTH_JWT_SECRET: { kind: 'generated', generate: 'hex', secret: true, label: 'Sign-in token secret',
      locked: 'Signs every sign-in: made once and kept.' },
    AUTH_SUPER_ADMIN_PASSWORD: { kind: 'generated', generate: 'password', secret: true, label: 'Super Admin password',
      locked: 'Used once, to make the first Super Admin. Change the password from the account menu instead.',
      // Never printed: a deploy's output ends up in logs.
      note: { file: 'FIRST_LOGIN', label: 'The first sign-in', text: function(pw, v) {
        return 'Super Admin: ' + (v.AUTH_SUPER_ADMIN_EMAIL || '(AUTH_SUPER_ADMIN_EMAIL)') + '\n' +
          'Password:    ' + pw + '\n\nChange it after the first login, then delete this file.\n';
      } } },

    DB_HOST: { input: true, label: 'Database server', help: 'The Postgres server every database of this app lives on, e.g. 127.0.0.1.' },
    DB_PORT: { input: true, optional: true, label: 'Database port', help: 'Empty means 5432.' },
    DB_USER: { input: true, optional: true, label: 'Database user', help: 'Empty means postgres. It must be allowed to create databases.' },
    DB_PASSWORD: { input: true, secret: true, optional: true, label: 'Database password', help: 'Encrypted into the app\'s connections; the plain text is not kept.' },

    SERVER_NAME: { input: true, label: 'Domain', help: 'The address people open, e.g. app.yourcompany.com — the links in emails are built from it.' },
    AUTH_ACTIVATION_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/activate'; }, label: 'Activation link' },
    AUTH_INVITE_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/accept-invite'; }, label: 'Invite link' },
    AUTH_RESET_URL: { kind: 'derived', from: ['SERVER_NAME'], derive: function(v) { return publicUrl(v) + '/auth/reset-password'; }, label: 'Password reset link' },

    // Where THIS server reaches the sign-in service (not the public address).
    AUTH_URL: { kind: 'derived', from: ['AUTH_PORT'], derive: function(v) { return 'http://127.0.0.1:' + v.AUTH_PORT; }, label: 'Sign-in service address' },
    XEPLR_MONITOR_PORT: { label: 'API port', help: 'The port this API listens on (the setup page is on it too).' },
    AUTH_PORT: { label: 'Sign-in service port' },

    // Fixed for this app when it was generated — not questions for a person.
    REDIS_PREFIX: { kind: 'derived', from: [], derive: function() { return 'xeplr-monitor:'; }, label: 'Redis key prefix',
      locked: 'Keeps this app\'s sign-in keys apart from other apps on the same Redis.' },
    AUTH_TENANT_HEADER: { kind: 'derived', from: [], derive: function() { return 'none'; }, label: 'Company header for roles', locked: 'Part of how this app was generated.' },
    AUTH_REGISTER_ROLES: { kind: 'derived', from: [], derive: function() { return 'Viewer'; }, label: 'Role of a new sign-up' },
    XEPLR_AUTH_MIGRATIONS: { kind: 'derived', from: [],
      derive: function() { return './migrations-auth,./node_modules/@xeplr/jobs/migrations-auth,./node_modules/@xeplr/backups/migrations-auth'; },
      label: 'Sign-in permission files', locked: 'The permission files this app ships, in order.' },

    XEPLR_DATA_DIR: { where: 'path', label: 'Data folder', help: 'Absolute path, e.g. /var/lib/xeplr-monitor/data — where a backup is written before it goes to S3.' },
    REDIS_HOST: { optional: true, label: 'Redis server', help: 'Where sign-in keeps its sessions. Empty means localhost.' },
    REDIS_PORT: { optional: true, label: 'Redis port', help: 'Empty means 6379.' },
    REDIS_PASSWORD: { optional: true, secret: true, label: 'Redis password' },
    // The root-owned command sudoers allows (deploy/control.sh).
    MONITOR_CONTROL_COMMAND: { optional: true, label: 'Service control command', locked: 'Installed by the deploy as the one command sudoers allows.' },
    LOG_DIR: { optional: true, label: 'Log folder', help: 'Empty means ./logs.' },

    AUTH_SUPER_ADMIN_EMAIL: { label: 'Super Admin email', help: 'Who signs in first.', validate: notExample },
    SMTP_HOST: { label: 'Mail server', help: 'Activation, invite and reset emails go out through it.' },
    SMTP_USER: { label: 'Mail user' },
    SMTP_PASS: { label: 'Mail password', secret: true },
    SMTP_FROM: { label: 'Mail from address', validate: notExample }
  };
  var login = encrypt ? encryptedLogin(encrypt) : null;
  CONNECTIONS.forEach(function(name) {
    a[name] = { kind: 'derived', secret: true, from: ['DB_HOST'], uses: ['DB_PORT', 'DB_USER', 'DB_PASSWORD'], clears: ['DB_PASSWORD'],
      derive: login || function() { throw new Error('cannot encrypt the database login: @xeplr/utils is not installed'); },
      // Set, but can this install's key read it? (setup.verify, bin/www)
      verify: decrypt ? function(v, env) {
        return Promise.resolve(decrypt(v, env.ENCRYPTION_KEY)).then(function(text) {
          var l = JSON.parse(text);
          return l && l.host ? null : 'holds no database server';
        }, function() { return 'cannot be read with this ENCRYPTION_KEY — give the database login again'; });
      } : undefined,
      label: 'Database login (' + name + ')' };
  });
  DATABASES.forEach(function(name) { a[name] = { where: 'database', label: 'Database name (' + name + ')' }; });
  return a;
}

/** The schema for an env as it stands (mail is asked only when it goes out over SMTP). */
function schemaFor(env, required, encrypt, decrypt) {
  var core = required.concat(CONNECTIONS, ['AUTH_INVITE_URL', 'LOG_DIR']);
  var lists = { core: core };
  if ((env.EMAIL_PROVIDER || 'smtp') === 'smtp') lists.email = SMTP;
  return setup.fromRequired(lists, about(encrypt, decrypt), {
    features: { email: { label: 'Email', help: 'Without it only the Super Admin can get in: invites, activations and password resets each send a link.' } },
    checks: [setup.checks.postgres({ label: 'Database login' })]
  });
}

/**
 * This process's schema and env file. Deployed (deploy/install.sh), the
 * settings are /opt/xeplr-monitor/shared/production.env — outside every
 * release, read by the systemd units (EnvironmentFile) — and the setup code
 * and FIRST_LOGIN sit beside it. Otherwise <api>/<NODE_ENV>.env.
 */
function envFileFor(apiDir, env) {
  var name = (env.NODE_ENV || 'development') + '.env';
  // <root>/releases/<release>/api → <root>/shared
  var releases = path.dirname(path.dirname(path.resolve(apiDir)));
  var shared = path.join(path.dirname(releases), 'shared', name);
  if (path.basename(releases) === 'releases' && fs.existsSync(shared)) return shared;
  return path.join(apiDir, name);
}

function config(apiDir, env, opts) {
  opts = opts || {};
  env = env || process.env;
  var crypto = opts.crypto || require('@xeplr/utils/isomorphic/crypto');
  var envFile = envFileFor(apiDir, env);
  return {
    schema: schemaFor(env, opts.required || require('./env.required.js'), crypto.encrypt, crypto.decrypt),
    envFile: envFile,
    codeFile: path.join(path.dirname(envFile), 'SETUP_CODE'),
    title: 'xeplr-monitor'
  };
}

module.exports = { config: config, schemaFor: schemaFor, envFileFor: envFileFor, CONNECTIONS: CONNECTIONS };
