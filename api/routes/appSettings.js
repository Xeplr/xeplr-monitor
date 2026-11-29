// THE APP'S OWN SETTINGS (settings menu → App settings) — the install's env
// file seen and changed after setup; the app restarts into the change.
//
//   GET  /api/app-settings          every setting, grouped Core / each feature;
//                                   secrets only "set"
//   POST /api/app-settings/check    { values } — refusals + the live database
//                                   login check, nothing written
//   POST /api/app-settings          { values } — save, audit, answer, restart (exit 75)
//
// SUPER ADMIN ONLY, twice over: requireApi (the apis rows of
// migrations-auth/0009, mapped to Super Admin alone, scope 'system') and the
// role itself checked here (superAdminOnly below) — this route rewrites the
// whole install's settings for everyone on it.
//
// WHAT may be changed is @xeplr/setup's settingsRouter and the schema
// (setup.schema.js): the same refusals and checks as the setup page. What
// lives here: who may, and the audit row (settings_audit, migrations/0003) —
// setting NAMES only, never values. A change that cannot be recorded is not
// saved: the library puts the file back.
var express = require('express');
var crypto = require('crypto');
var setup = require('@xeplr/setup');
var { requireApi } = require('@xeplr/base-apis');

var SUPER_ADMIN = 'Super Admin';
function superAdminOnly(req, res, next) {
  var roles = (req.access && req.access.roles) || (req.user && req.user.roles) || [];
  if (roles.indexOf(SUPER_ADMIN) !== -1) return next();
  res.status(403).json({ code: 'SYSTEM_SCOPE', error: 'Only the Super Admin can see or change the app\'s settings.' });
}

var API = {
  view: 'View app settings',
  check: 'Check app settings',
  save: 'Save app settings'
};

/** One audit row. Install-wide: no tenant columns. */
async function audit(change, req) {
  var knex = await require('../db/setup');
  await knex('settings_audit').insert({
    id: crypto.randomBytes(12).toString('hex'),
    userId: (req.user && req.user.id) || null,
    userEmail: (req.user && req.user.email) || change.who || null,
    names: JSON.stringify(change.names),
    changedAt: new Date(change.at)
  });
}

/**
 * @param {object} cfg   setup.schema.js config() + { env } (the env as bin/www found it)
 * @param {object} [opts] { envFile, onRestart, restartDelayMs } — tests only
 */
module.exports = function appSettingsRoutes(cfg, opts) {
  opts = opts || {};
  var router = express.Router();
  if (!cfg) return router;     // built without setup (a test app): no settings screen
  var handler = setup.settingsRouter({
    schema: cfg.schema,
    envFile: opts.envFile || cfg.envFile,
    env: cfg.env,
    // RestartSec=3 in deploy/install.sh's units, then migrations and the boot.
    restartSeconds: 20,
    restartDelayMs: opts.restartDelayMs,
    onRestart: opts.onRestart,
    onChange: audit
  });
  router.get('/', requireApi(API.view), superAdminOnly, handler);
  router.post('/check', requireApi(API.check), superAdminOnly, handler);
  router.post('/', requireApi(API.save), superAdminOnly, handler);
  return router;
};
module.exports.API = API;
