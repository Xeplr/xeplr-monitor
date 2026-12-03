#!/usr/bin/env node

// THE SIGN-IN SERVICE — @xeplr/auth does the work; this is its entry point
// for this app, so it loads its settings the same way bin/www does
// (<NODE_ENV>.env beside it) and follows the same setup.
require('dotenv').config({ path: require('path').join(__dirname, '..', (process.env.NODE_ENV || 'development') + '.env') });

var path = require('path');
var setup = require('@xeplr/setup');
var setupConfig = require('../setup.schema.js').config(path.join(__dirname, '..'));

// While the app is being set up (core settings missing — the API serves the
// setup page) this waits instead of crash-looping, and exits 75 once the env
// file is complete, so the service manager starts it again.
var waiting = setup.waitForSetup(setupConfig.schema, process.env, { envFile: setupConfig.envFile, appName: 'auth' });

// A change on the App settings page (routes/appSettings.js) restarts this
// service too: exit 75 when a setting in the env file changes. In production
// only — there a service manager (deploy/install.sh's xeplr-monitor-auth unit, Restart=always) starts
// it again; locally nothing would.
if (!waiting && process.env.NODE_ENV === 'production') {
  setup.restartOnChange({ envFile: setupConfig.envFile, schema: setupConfig.schema, appName: 'auth' });
}

// The permission files of THIS release, worked out where npm put the
// packages — never a stored path, which could name another release.
process.env.XEPLR_AUTH_MIGRATIONS = require('../setup.schema.js').authMigrations().join(',');

async function start() {
  // The sign-in database, made when missing — after the setup page nobody is
  // there to run `npm run setup`. Then @xeplr/auth migrates it itself.
  var made = await require('@xeplr/db').ensureDatabaseFor(process.env.AUTH_DB_CONNECTION_INFO_ENCRYPTED, process.env.AUTH_DB_NAME);
  if (made && made.created) console.log('[auth] made database ' + process.env.AUTH_DB_NAME);
  await require('@xeplr/auth').boot();
  if (process.send) process.send({ status: 'ready' });
}

if (!waiting) start().catch(function(err) {
  console.error('[auth] startup failed:', err.stack || err.message);
  process.exit(1);
});
