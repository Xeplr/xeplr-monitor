var express = require('express');

var router = express.Router();

// PUBLIC — listed in app.js's auth.publicPaths. Whatever polls this has never
// signed in, so it has no token to send. It reports liveness and nothing else.
router.get('/health', function(req, res) {
  res.json({ status: 'ok' });
});

// GATED, like everything not named public.
router.get('/', function(req, res) {
  res.json({ service: 'api', status: 'running', name: 'xeplr-monitor-api' });
});

// Who is calling, and what they are allowed to reach. Both were put on the
// request by the auth gate, so this makes no call of its own.
router.get('/whoami', function(req, res) {
  res.json({ user: req.user, roles: (req.access || {}).roles || [] });
});

// ── the monitor ──────────────────────────────────────────────────────────
//
// MOUNTED UNDER /api, and that prefix matters: the UI's dev server forwards
// /api to this API and serves every other path as a page.
//
// mounts() gives app.js every router with its catalog (routes/catalog.js, and
// the packages' own), so @xeplr/base-apis registers each route with auth at
// startup, prefix applied. A function, not built here: jobs' router needs its
// connection, which setup mode does not have.
//
//   /api/monitor/connections  the logins the backups use (@xeplr/backups'
//                             router): each route checked by this app's
//                             requireApi; each change in the monitor's audit
//                             log, by the connection's name
//   /api/monitor              the server's services (routes/monitor.js)
//   /api                      the backup jobs (@xeplr/jobs, lib/jobs.js):
//                             /api/jobs, /api/job-occurrences, /api/actions —
//                             checked against jobs' own apis rows
//                             (node_modules/@xeplr/jobs/migrations-auth)
//   /                         /health, /, /whoami (above)
var catalog = require('./catalog');

function mounts() {
  var { requireApi } = require('@xeplr/base-apis');
  var backups = require('@xeplr/backups');
  var jobs = require('@xeplr/jobs');
  var services = require('../lib/services');
  return {
    '/api/monitor/connections': {
      router: backups.router({
        requireApi: requireApi,
        audit: function(e) { return services.audit({ email: e.email, ip: e.ip, action: e.action, unit: 'connection: ' + e.name, ok: e.ok, error: e.error }); }
      }),
      catalog: backups.catalog
    },
    '/api/monitor': { router: require('./monitor'), catalog: catalog.monitor },
    '/api': {
      router: jobs.router({
        auth: { list: requireApi('List jobs'), getById: requireApi('Get job'), save: requireApi('Save job'), delete: requireApi('Delete job') }
      }),
      catalog: jobs.catalog
    },
    '/': { router: router, catalog: catalog.base }
  };
}

module.exports = router;
module.exports.mounts = mounts;
