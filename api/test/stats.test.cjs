// THE HISTORY BEHIND THE CHARTS (lib/stats.js, routes/monitor.js):
//   1. what a log line says — requests, ids taken out of addresses, counts;
//   2. on a real Postgres: readings, log counts and requests read back
//      through the routes (permission, steps, spikes, the busiest addresses),
//      30-day pruning — and leaving the page stops the query IN POSTGRES
//      (it is gone from pg_stat_activity), not just on our side;
//   3. on Linux with systemd: a real service's log read from journald by
//      record(), counted, and read only once (the cursor).
// 2 is skipped without Postgres, 3 without Linux, systemd and passwordless sudo.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var { execFileSync } = require('child_process');
var express = require('express');

var stats = require('../lib/stats');

var PG = { host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT || 5432), user: process.env.PG_USER || os.userInfo().username, password: process.env.PG_PASSWORD || '' };

async function pgAnswers() {
  var pg = require('pg');
  var c = new pg.Client(Object.assign({ database: 'postgres', connectionTimeoutMillis: 2000 }, PG));
  try { await c.connect(); await c.end(); return true; } catch (_) { return false; }
}

function wait(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

// ── 1. what a log line says ──────────────────────────────────────────────

test('a request line: method, address without ids, status, time', function() {
  assert.deepEqual(stats.hitOf('[2026-12-03T06:20:36.000Z] [-] [INFO] ← GET /reports/8fe1a788660c093b28992c4e/draft/rows?page=2 400 73ms'),
    { method: 'GET', path: '/reports/:id/draft/rows', status: 400, ms: 73 });
  assert.deepEqual(stats.hitOf('POST /api/orders/12345/items 201 8.6ms'), { method: 'POST', path: '/api/orders/:n/items', status: 201, ms: 9 });
  assert.equal(stats.hitOf('[INFO] → GET /reports/x'), null, 'the line on the way in has no status: not a hit');
  assert.equal(stats.hitOf('nothing to see'), null);
  assert.equal(stats.pathOf('/u/0b9d2c1e-5c1a-4f4e-9a2b-3c4d5e6f7a8b/x'), '/u/:id/x');
  assert.equal(stats.pathOf('/events?ticket=Ukdqv8qSK7IZN40b6Iv3NoEF3VQ8shYO'), '/events', 'the query string, and a ticket in it, are never kept');
  assert.equal(stats.pathOf('/t/Ukdqv8qSK7IZN40b6Iv3NoEF3VQ8shYO'), '/t/:id');
  assert.equal(stats.pathOf('/reports/list'), '/reports/list');
});

test('a read counted per minute: lines, warnings, errors, requests', function() {
  var t = stats.tally();
  var at = Date.parse('2026-12-03T10:00:15Z');
  t.add({ at: at, priority: 6, message: '← GET /a/123 200 10ms' });
  t.add({ at: at + 1000, priority: 6, message: '← GET /a/456 200 30ms' });
  t.add({ at: at + 2000, priority: 4, message: 'slow' });
  t.add({ at: at + 3000, priority: 3, message: '← GET /a/7 500 5ms' });
  t.add({ at: at + 60000, priority: 6, message: 'next minute' });
  assert.deepEqual(t.counts.get('2026-12-03T10:00:00.000Z'), { lines: 4, warnings: 1, errors: 1 });
  assert.deepEqual(t.counts.get('2026-12-03T10:01:00.000Z'), { lines: 1, warnings: 0, errors: 0 });
  var rows = Array.from(t.hits.values());
  var ok = rows.find(function(r) { return r.status === 200; });
  assert.deepEqual([ok.path, ok.hits, ok.totalMs, ok.maxMs], ['/a/:n', 2, 40, 30]);
  assert.equal(rows.find(function(r) { return r.status === 500; }).hits, 1);
});

test('CPU over the minute, a spike between readings, ranges and steps', function() {
  assert.equal(stats.percentBetween({ seconds: 10, at: 0 }, 40, 60000), 50, '30 s of CPU in 60 s is half a core');
  assert.equal(stats.percentBetween(null, 40, 60000), null);
  assert.equal(stats.percentBetween({ seconds: 50, at: 0 }, 40, 60000), null, 'restarted: the counter went back');
  assert.equal(stats.spikeOf(100, 150), 150);
  assert.equal(stats.spikeOf(150, 150), null);
  assert.equal(stats.spikeOf(undefined, 150), null, 'no earlier reading: unknown, not a spike');
  var to = new Date('2026-12-03T12:00:00Z');
  assert.equal(stats.stepOf({ from: new Date(to - 3600e3), to: to }), 60);
  assert.equal(stats.stepOf({ from: new Date(to - 24 * 3600e3), to: to }), 300);
  assert.equal(stats.stepOf({ from: new Date(to - 7 * 24 * 3600e3), to: to }), 1800);
  assert.equal(stats.stepOf({ from: new Date(to - 30 * 24 * 3600e3), to: to }), 7200);
  assert.throws(function() { stats.rangeOf({ from: '2026-10-01', to: '2026-12-03' }); }, /At most 30 days/);
  assert.throws(function() { stats.rangeOf({ from: 'soon' }); }, /are times/);
});

test('a journal line, the reader\'s arguments, /proc/stat as ticks', function() {
  var systemd = require('../lib/systemd');
  var host = require('../lib/host');
  // As journalctl -o json --output-fields=MESSAGE,PRIORITY prints them.
  var line = '{"__CURSOR":"s=a1;i=2f","__REALTIME_TIMESTAMP":"1764756036123456","__MONOTONIC_TIMESTAMP":"1","_BOOT_ID":"b","PRIORITY":"3","MESSAGE":"[ERROR] boom"}';
  assert.deepEqual(systemd.entryOf(line), { at: 1764756036123, priority: 3, message: '[ERROR] boom', cursor: 's=a1;i=2f', pid: null }, 'pid: only when read withPid');
  var bytes = '{"__CURSOR":"c","__REALTIME_TIMESTAMP":"1000000","MESSAGE":[104,105,255]}';
  assert.deepEqual([systemd.entryOf(bytes).message.slice(0, 2), systemd.entryOf(bytes).priority], ['hi', 6], 'not UTF-8: the bytes read, info by default');
  assert.equal(systemd.entryOf('-- No entries --'), null);
  assert.equal(systemd.entryOf(''), null);
  assert.deepEqual(systemd.readArgs('xeplr-bi-api', { cursor: 's=a1' }).slice(-2), ['--after-cursor', 's=a1']);
  assert.deepEqual(systemd.readArgs('xeplr-bi-api', { since: '2026-12-03T10:00:00Z' }).slice(-2), ['--since', '2026-12-03 10:00:00 UTC']);
  assert.equal(systemd.readArgs('xeplr-bi-api', {})[1], 'xeplr-bi-api.service');
  assert.throws(function() { systemd.readArgs('bad name; rm', {}); });
  assert.deepEqual(host.cpuTicks('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4'), { idle: 850, total: 1000 });
  assert.equal(host.cpuTicks('nothing'), null);
});

test('a reading as a row: CPU over the minute, a spike when the peak rose; the server from /proc', function() {
  var unit = 'row-test-' + Date.now() + '.service';
  var t0 = Date.parse('2026-12-03T10:00:00Z');
  var st = { state: 'active', memoryBytes: 100, memoryPeakBytes: 200, memoryMaxBytes: null, swapBytes: 0, cpuSeconds: 10, tasks: 3, restarts: 0 };
  var first = stats.serviceRow(unit, st, t0);
  assert.equal(first.cpuPercent, null, 'no earlier reading of its own');
  assert.equal(first.spikeBytes, null);
  var second = stats.serviceRow(unit, Object.assign({}, st, { cpuSeconds: 40, memoryPeakBytes: 900 }), t0 + 60000);
  assert.equal(second.cpuPercent, 50);
  assert.equal(second.spikeBytes, 900, 'the peak rose: it went that high inside the minute');
  var stopped = stats.serviceRow(unit, Object.assign({}, st, { state: 'inactive', cpuSeconds: null, memoryPeakBytes: null }), t0 + 120000);
  assert.deepEqual([stopped.cpuPercent, stopped.spikeBytes, stopped.cpuSeconds], [null, null, null]);

  var mem = 'MemTotal:       8000000 kB\nMemFree:        1000000 kB\nMemAvailable:   5000000 kB\nBuffers:         100000 kB\nCached:         2000000 kB\nSwapTotal:      0 kB\nSwapFree:       0 kB\nShmem:          0 kB\nSReclaimable:   0 kB\n';
  assert.equal(stats.serverRow(null, null, t0), null, 'not Linux: nothing to read');
  stats.serverRow(mem, 'cpu  100 0 0 900 0 0 0 0 0 0', t0, 0.5);
  var row = stats.serverRow(mem, 'cpu  400 0 0 1600 0 0 0 0 0 0', t0 + 60000, 1.234);
  assert.equal(row.cpuPercent, 30, '300 busy of 1000 ticks');
  assert.equal(row.memoryTotalBytes, 8000000 * 1024);
  assert.equal(row.cacheBytes, 2100000 * 1024);
  assert.equal(row.load1, 1.23);
});

// ── 2. on a real Postgres ────────────────────────────────────────────────

var ctx = null;

async function database(t) {
  if (ctx) return ctx;
  var db = require('@xeplr/db');
  var { encrypt } = require('@xeplr/utils/isomorphic/crypto');
  var tag = 'xm_stats_' + crypto.randomBytes(3).toString('hex');
  var key = crypto.randomBytes(32).toString('hex');
  process.env.ENCRYPTION_KEY = key;
  process.env.DB_API = tag + '_api';
  process.env.XEPLR_MONITOR_CONNECTION = await encrypt(JSON.stringify(PG), key);
  var resolved = await db.resolveConfig('api', process.env.XEPLR_MONITOR_CONNECTION);
  await db.ensureDatabaseFor(resolved, process.env.DB_API);
  await db.sqlMigrator.up({ db: process.env.DB_API, dir: path.join(__dirname, '..', 'migrations'), connectionName: 'api' });
  var knex = await require('../db/setup');
  ctx = { knex: knex, db: db, name: process.env.DB_API };
  return ctx;
}

test.after(async function() {
  if (!ctx) return;
  await ctx.db.destroyAll().catch(function() {});
  var pg = require('pg');
  var c = new pg.Client(Object.assign({ database: 'postgres' }, PG));
  await c.connect();
  await c.query('DROP DATABASE IF EXISTS "' + ctx.name + '" WITH (FORCE)');
  await c.end();
});

async function serve(t) {
  var router = require('../routes/monitor');
  var app = express();
  var who = { access: { apis: Object.keys(router.API).map(function(k) { return router.API[k]; }), roles: ['Viewer'] }, user: { id: 'u1', email: 'v@m.local' } };
  app.use(function(req, res, next) { req.access = who.access; req.user = who.user; next(); });
  app.use('/api/monitor', router);
  app.use(function(err, req, res, next) { res.status(err.status || 500).json({ error: err.message }); }); // eslint-disable-line no-unused-vars
  var server = app.listen(0, '127.0.0.1');
  await new Promise(function(r) { server.on('listening', r); });
  t.after(function() { server.close(); });
  return { url: 'http://127.0.0.1:' + server.address().port + '/api/monitor', who: who };
}

function get(url, signal) { return fetch(url, { signal: signal }).then(async function(r) { return { status: r.status, body: await r.json() }; }); }

test('readings, log counts and requests read back through the routes', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var c = await database(t);
  var k = c.knex;
  var unit = 'demo-api.service';
  await k('monitor_services').insert({ id: crypto.randomBytes(8).toString('hex'), unit: unit, label: 'Demo' });
  var base = Date.parse('2026-12-03T10:00:00Z');
  var rows = [];
  for (var i = 0; i < 10; i++) {
    rows.push({ unit: unit, at: new Date(base + i * 60000), state: 'active', memoryBytes: 100e6 + i * 1e6, memoryPeakBytes: i === 6 ? 400e6 : 120e6,
      spikeBytes: i === 6 ? 400e6 : null, memoryMaxBytes: 512e6, cpuPercent: i === 3 ? 90 : 5, tasks: 11, restarts: 0, cpuSeconds: i });
  }
  await k('monitor_samples').insert(rows);
  await k('monitor_server_samples').insert([{ at: new Date(base), memoryTotalBytes: 8e9, memoryUsedBytes: 2e9, availableBytes: 5e9, cacheBytes: 1e9, swapUsedBytes: 0, cpuPercent: 12, load1: 0.5 }]);
  await k('monitor_log_counts').insert([{ unit: unit, at: new Date(base), lines: 50, warnings: 2, errors: 1 }]);
  await k('monitor_hits').insert([
    { unit: unit, at: new Date(base), method: 'GET', path: '/reports/:id/rows', status: 200, hits: 40, totalMs: 800, maxMs: 90 },
    { unit: unit, at: new Date(base), method: 'GET', path: '/reports/:id/rows', status: 500, hits: 2, totalMs: 20, maxMs: 15 },
    { unit: unit, at: new Date(base + 60000), method: 'POST', path: '/login', status: 401, hits: 3, totalMs: 30, maxMs: 12 }
  ]);
  var s = await serve(t);
  var range = '?from=2026-12-03T10:00:00Z&to=2026-12-03T11:00:00Z';

  var h = await get(s.url + '/services/' + unit + '/history' + range);
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.equal(h.body.stepSeconds, 60);
  assert.equal(h.body.samples.length, 10);
  assert.equal(h.body.samples[6].spike, 400e6, 'the spike between readings is on its minute');
  assert.equal(h.body.samples[3].cpuMax, 90);
  assert.equal(h.body.samples[0].limit, 512e6);
  assert.deepEqual(h.body.logs, [{ at: '2026-12-03T10:00:00.000Z', lines: 50, warnings: 2, errors: 1 }]);
  assert.deepEqual(h.body.hits[0], { at: '2026-12-03T10:00:00.000Z', hits: 42, failed: 2, refused: 0, avgMs: 20, maxMs: 90 });
  assert.equal(h.body.hits[1].refused, 3);

  // A day: 5-minute steps, the highest kept (a spike is never averaged away).
  var day = await get(s.url + '/services/' + unit + '/history?from=2026-12-03T00:00:00Z&to=2026-12-04T00:00:00Z');
  assert.equal(day.body.stepSeconds, 300);
  assert.equal(day.body.samples.length, 2);
  assert.equal(day.body.samples[0].cpuMax, 90);
  assert.equal(day.body.samples[1].spike, 400e6);

  var server = await get(s.url + '/history' + range);
  assert.equal(server.body.samples[0].usedMax, 2e9);
  var traffic = await get(s.url + '/traffic' + range + '&unit=' + unit);
  assert.deepEqual(traffic.body.addresses[0], { unit: unit, method: 'GET', path: '/reports/:id/rows', hits: 42, failed: 2, refused: 0, avgMs: 20, maxMs: 90 });
  assert.equal(traffic.body.addresses.length, 2);

  assert.equal((await get(s.url + '/services/not-watched.service/history' + range)).status, 404);
  assert.equal((await get(s.url + '/history?from=2026-09-01T00:00:00Z&to=2026-12-03T00:00:00Z')).status, 400);
  s.who.access = { apis: [], roles: ['Viewer'] };
  assert.equal((await get(s.url + '/traffic' + range)).status, 403, 'no permission row: refused');

  // Older than 30 days: gone.
  await k('monitor_hits').insert([{ unit: unit, at: new Date(Date.now() - 31 * 24 * 3600e3), method: 'GET', path: '/old', status: 200, hits: 1, totalMs: 1, maxMs: 1 }]);
  var pruned = await stats.prune();
  assert.equal(pruned.monitor_hits, 1);
  assert.equal(pruned.monitor_samples, 0, 'the rows above are recent: kept');
});

test('a read written with its cursor; the next starts from it; a minute read twice adds up', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var c = await database(t);
  var unit = 'read-test.service';
  var now = Date.parse('2026-12-03T12:00:30Z');
  assert.ok((await stats.readFrom(unit, now)).since, 'never read: from a minute ago');
  assert.equal(now - (await stats.readFrom(unit, now)).since.getTime(), 60000);
  var t1 = stats.tally();
  t1.add({ at: now, priority: 6, message: '← GET /x/1 200 10ms' });
  t1.add({ at: now, priority: 3, message: 'boom' });
  await stats.saveRead(unit, t1, 'cursor-1', now);
  assert.deepEqual(await stats.readFrom(unit, now + 60000), { cursor: 'cursor-1', limitMs: 30000 });
  var t2 = stats.tally();
  t2.add({ at: now + 5000, priority: 6, message: '← GET /x/2 200 50ms' });
  await stats.saveRead(unit, t2, 'cursor-2', now + 60000);
  var counts = await c.knex('monitor_log_counts').where({ unit: unit }).first();
  assert.deepEqual([counts.lines, counts.errors], [3, 1]);
  var hit = await c.knex('monitor_hits').where({ unit: unit }).first();
  assert.deepEqual([hit.hits, Number(hit.totalMs), hit.maxMs], [2, 60, 50]);
  var stale = await stats.readFrom(unit, now + 3 * 3600e3);
  assert.equal(stale.cursor, undefined, 'after a long gap: not the old cursor');
  assert.equal(now + 3 * 3600e3 - stale.since.getTime(), 3600e3, 'at most the last hour');

  await stats.saveSample(stats.serviceRow(unit, { state: 'active', memoryBytes: 5, memoryPeakBytes: 6, cpuSeconds: 1, tasks: 1, restarts: 0 }, now));
  await stats.saveServer(stats.serverRow('MemTotal: 1000 kB\nMemFree: 500 kB\n', '', now, 0));
  await stats.saveServer(null);
  assert.equal((await c.knex('monitor_samples').where({ unit: unit })).length, 1);
  assert.equal((await c.knex('monitor_server_samples').where({ at: new Date(now) })).length, 1);

  // Where systemd cannot be asked (not Linux), each service is named as failed, the rest goes on.
  if (process.platform !== 'linux') {
    await c.knex('monitor_services').insert({ id: crypto.randomBytes(8).toString('hex'), unit: 'nowhere.service', label: 'Nowhere' });
    var out = await stats.record();
    assert.ok(out.failed.some(function(f) { return f.unit === 'nowhere.service'; }));
    assert.equal(out.server, false);
    await c.knex('monitor_services').where({ unit: 'nowhere.service' }).del();
  }
});

test('leaving the page stops the query in Postgres itself', { timeout: 60000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var c = await database(t);
  var s = await serve(t);
  s.who.access = { apis: [require('../routes/monitor').API.serverHistory], roles: ['Viewer'] };
  // Hold the table so the history read waits inside Postgres.
  var pg = require('pg');
  var locker = new pg.Client(Object.assign({ database: c.name }, PG));
  await locker.connect();
  t.after(function() { return locker.end(); });
  await locker.query('BEGIN');
  await locker.query('LOCK TABLE "monitor_server_samples" IN ACCESS EXCLUSIVE MODE');
  // Watched from outside any transaction: inside one, Postgres shows the same
  // pg_stat_activity snapshot all along.
  var watcher = new pg.Client(Object.assign({ database: c.name }, PG));
  await watcher.connect();
  t.after(function() { return watcher.end(); });
  var waiting = function() {
    return watcher.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%from (SELECT%monitor_server_samples%'", [c.name])
      .then(function(r) { return r.rows[0].n; });
  };
  var ac = new AbortController();
  var asked = get(s.url + '/history', ac.signal).catch(function(e) { return e.name; });
  for (var i = 0; i < 50 && (await waiting()) === 0; i++) await wait(100);
  assert.equal(await waiting(), 1, 'the read is waiting in Postgres');
  ac.abort();
  for (var j = 0; j < 50 && (await waiting()) > 0; j++) await wait(100);
  assert.equal(await waiting(), 0, 'gone from pg_stat_activity once the page left');
  assert.equal(await asked, 'AbortError');
  await locker.query('ROLLBACK');
});

// ── 3. a real service's log, on Linux with systemd ───────────────────────

function why() {
  if (process.platform !== 'linux') return 'not Linux';
  if (!fs.existsSync('/run/systemd/system')) return 'systemd is not running here';
  try { execFileSync('sudo', ['-n', 'true'], { stdio: 'ignore' }); } catch (e) { return 'no passwordless sudo'; }
  return null;
}
var skip = why();

test('a real service: its log counted from journald, each line once', { skip: skip || false, timeout: 120000 }, async function(t) {
  if (!(await pgAnswers())) { t.skip('no Postgres'); return; }
  var c = await database(t);
  var systemd = require('../lib/systemd');
  systemd.configure({ sudo: 'all' });
  var unit = 'xeplr-monitorstats-' + Date.now().toString(36) + '.service';
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeplr-monitor-stats-'));
  var script = path.join(dir, 'lines.js');
  fs.writeFileSync(script, [
    "console.log('[INFO] \\u2190 GET /reports/8fe1a788660c093b28992c4e/rows 200 12ms');",
    "console.log('[INFO] \\u2190 GET /reports/91ab0000660c093b28992c4e/rows 200 30ms');",
    "console.log('<4>a warning');",
    "console.log('<3>an error');",
    "setInterval(function() {}, 1000);"
  ].join('\n'));
  execFileSync('sudo', ['-n', 'tee', '/run/systemd/system/' + unit], { input: '[Service]\nExecStart=' + process.execPath + ' ' + script + '\nRestart=no\n', stdio: ['pipe', 'ignore', 'inherit'] });
  execFileSync('sudo', ['-n', 'systemctl', 'daemon-reload']);
  t.after(function() {
    try { execFileSync('sudo', ['-n', 'systemctl', 'stop', unit]); } catch (e) { /* gone */ }
    execFileSync('sudo', ['-n', 'rm', '-f', '/run/systemd/system/' + unit]);
    execFileSync('sudo', ['-n', 'systemctl', 'daemon-reload']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await c.knex('monitor_services').del();
  await c.knex('monitor_services').insert({ id: crypto.randomBytes(8).toString('hex'), unit: unit, label: 'Stats test' });
  await systemd.act(unit, 'start');
  await wait(1500);
  var first = await stats.record();
  assert.deepEqual(first.failed, []);
  assert.equal(first.services, 1);
  assert.equal(first.server, true, 'the server read too');
  var counts = await c.knex('monitor_log_counts').where({ unit: unit }).sum({ lines: 'lines', warnings: 'warnings', errors: 'errors' }).first();
  assert.ok(Number(counts.lines) >= 4, 'its lines counted');
  assert.equal(Number(counts.warnings), 1);
  assert.equal(Number(counts.errors), 1);
  var hits = await c.knex('monitor_hits').where({ unit: unit });
  assert.deepEqual(hits.map(function(h) { return [h.method, h.path, h.status, h.hits, Number(h.totalMs), h.maxMs]; }), [['GET', '/reports/:id/rows', 200, 2, 42, 30]]);
  var sample = await c.knex('monitor_samples').where({ unit: unit }).first();
  assert.equal(sample.state, 'active');
  assert.ok(Number(sample.memoryBytes) > 0);

  // The next minute reads only what is new: nothing.
  await stats.record({ now: Date.now() + 60000 });
  var again = await c.knex('monitor_hits').where({ unit: unit }).sum({ hits: 'hits' }).first();
  assert.equal(Number(again.hits), 2, 'read from the cursor: no line counted twice');
  assert.equal((await c.knex('monitor_samples').where({ unit: unit })).length, 2);
});
