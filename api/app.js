var createApp = require('@xeplr/base-apis/express');
// ./routes is required in buildApp, not here: it builds @xeplr/jobs' router,
// which needs the jobs connection — there is none in setup mode.
var appSettings = require('./routes/appSettings');

// No `|| 19402` fallback — the port is required in env.required.js, so a
// default could only ever fire in a process that skipped that check.
var port = process.env.XEPLR_MONITOR_PORT;

// The paths the gate never asks auth about (no token to send). Prefixes, so
// '/health' also covers '/health/anything'. test/catalog.test.cjs reads it.
var PUBLIC_PATHS = ['/health'];

module.exports = buildApp;
module.exports.setupMode = setupMode;
module.exports.PUBLIC_PATHS = PUBLIC_PATHS;

/**
 * Core settings missing (bin/www): NO app — the setup page on this port,
 * served by @xeplr/setup through createApp. → { setupMode: true, ready }
 */
function setupMode(setupConfig, invalid) {
  return createApp(port, 'xeplr-monitor_api', { setup: Object.assign({}, setupConfig, { invalid: invalid || [] }) });
}

/**
 * @param {object} [extraRoutes] { '<mountPath>': router }
 * @param {object} [opts]        { setup: setup.schema.js config() + { env } } — bin/www
 */
function buildApp(extraRoutes, opts) {
  opts = opts || {};
  return createApp(port, 'xeplr-monitor_api', {
    // GET /setup/status (before the gate): which features are off for which
    // setting. bin/www already decided this is not setup mode.
    setup: opts.setup,
    // Every route needs a valid token, checked against the auth service at
    // AUTH_URL. This app names no `middleware` of its own — it takes the
    // framework's gate rather than writing one. Each monitor route then checks
    // its own permission (requireApi, routes/monitor.js).
    auth: {
      // The only exception, and it earns it: a health check has no token to
      // send (PUBLIC_PATHS, above).
      publicPaths: PUBLIC_PATHS
    },
    // Absolute in production (the deploy sets it); ./logs only in development.
    log: { logDir: process.env.LOG_DIR || './logs' },
    // /api/app-settings: the Super Admin's App settings page — the env file
    // seen and changed; the app restarts into it (routes/appSettings.js).
    // Each router with its catalog (routes/index.js mounts()): base-apis
    // registers every route with auth at startup, prefix applied.
    routes: Object.assign({}, extraRoutes || {},
      { '/api/app-settings': { router: appSettings(opts.setup), catalog: require('./routes/catalog').appSettings } },
      require('./routes').mounts())
  });
}
