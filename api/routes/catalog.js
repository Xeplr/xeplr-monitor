// WHAT THIS APP SERVES, by group — registered with auth at startup.
//
// app.js mounts each router with its catalog (createApp routes
// `{ router, catalog }`, @xeplr/base-apis 3.3), and base-apis sends it to auth
// with the mount prefix in front. Auth adds the `METHOD /path` rows it lacks:
// a route that names its `label` (the requireApi row guarding it today) gets
// exactly that row's roles; a route without one gets the roles holding its
// group (migrations-auth/0006…0010). Rows already there are never changed.
//
// The packages bring their own: @xeplr/backups' catalog (/api/monitor/connections)
// and @xeplr/jobs' (/api). Every route each router serves is here and nothing
// else: test/catalog.test.cjs lists the real routers and fails when they differ.
var monitorApi = require('./monitor').API;
var settingsApi = require('./appSettings').API;

function on(method, path, group, label) {
  var r = { method: method, path: path, group: group };
  if (label) r.label = label;
  return r;
}

// routes/index.js, at '/'
exports.base = {
  source: '@xeplr/monitor',
  groups: ['monitor:view'],
  routes: [
    { method: 'GET', path: '/health', public: true },
    on('GET', '/', 'monitor:view'),
    on('GET', '/whoami', 'monitor:view')
  ],
  menus: [
    { name: 'Home', group: 'monitor:view' },
    { name: 'Monitor', group: 'monitor:view' }
  ]
};

// routes/monitor.js, at /api/monitor
exports.monitor = {
  source: '@xeplr/monitor',
  groups: ['monitor:view', 'monitor:control', 'monitor:manage', 'monitor:audit'],
  routes: [
    on('GET', '/settings', 'monitor:view', monitorApi.settings),
    on('GET', '/host', 'monitor:view', monitorApi.host),
    on('GET', '/services', 'monitor:view', monitorApi.list),
    on('POST', '/services', 'monitor:manage', monitorApi.add),
    on('PATCH', '/services/:unit', 'monitor:manage', monitorApi.edit),
    on('DELETE', '/services/:unit', 'monitor:manage', monitorApi.remove),
    on('POST', '/services/:unit/:action', 'monitor:control', monitorApi.control),
    on('GET', '/services/:unit/logs', 'monitor:view', monitorApi.logs),
    on('GET', '/services/:unit/logs/live', 'monitor:view', monitorApi.live),
    on('GET', '/services/:unit/doing', 'monitor:view', monitorApi.doing),
    on('GET', '/services/:unit/history', 'monitor:view', monitorApi.history),
    on('GET', '/history', 'monitor:view', monitorApi.serverHistory),
    on('GET', '/traffic', 'monitor:view', monitorApi.traffic),
    on('GET', '/audit', 'monitor:audit', monitorApi.audit)
  ],
  menus: []
};

// routes/appSettings.js, at /api/app-settings — Super Admin alone (system scope)
exports.appSettings = {
  source: '@xeplr/monitor',
  groups: ['settings:app'],
  routes: [
    on('GET', '/', 'settings:app', settingsApi.view),
    on('POST', '/check', 'settings:app', settingsApi.check),
    on('POST', '/', 'settings:app', settingsApi.save)
  ],
  menus: [
    { name: 'App settings', group: 'settings:app' }
  ]
};
