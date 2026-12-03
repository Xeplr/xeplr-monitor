// THE HISTORY BEHIND THE CHARTS (migrations/0004_monitor_stats.sql).
//
// Every minute the "monitor-sample" job (a system job of @xeplr/jobs, kept by
// lib/jobs.js — no timer of our own) runs record():
//   - a reading of every watched service (memory, its peak, CPU over the
//     minute, threads, restarts) and of the server (memory, CPU, swap, load);
//   - what each service's log said since the last read (journald, from its
//     cursor): lines, warnings and errors per minute, and the requests it
//     logged — "← GET /reports/:id/rows 200 73ms" (@xeplr/logs' request line,
//     which every xeplr app writes), counted per minute per address.
// Daily, "monitor-prune" removes what is older than KEEP_DAYS.
//
// A SPIKE BETWEEN READINGS: systemd's MemoryPeak is the most a service has
// held since it started. When it rose since the last reading, the service
// went that high inside this minute even if the reading itself is lower —
// kept as spikeBytes, the dot on the chart.
//
// Reading back (the routes): points grouped into steps that fit the range —
// a minute for an hour, 5 minutes for a day, 30 for a week, 2 hours for a
// month — each step's highest memory and CPU (a spike is never averaged
// away) and its average. Every query is stoppable: the person leaving the
// page cancels it in Postgres (@xeplr/base-apis stoppable).
var os = require('os');
var systemd = require('./systemd');
var host = require('./host');
var { MonitoredService } = require('../models');

var KEEP_DAYS = 30;
var MAX_ADDRESSES = 1000;      // distinct addresses per service per read; the rest count as "(other)"
var MAX_BACK_MS = 60 * 60 * 1000; // after a gap (the monitor was down), read at most the last hour
var READ_TIMEOUT_MS = 30000;
var QUERY_TIMEOUT_MS = 30000;
var MAX_RANGE_MS = KEEP_DAYS * 24 * 3600 * 1000;

function knex() { return MonitoredService.knex(); }
function refuse(message, status) { var e = new Error(message); e.status = status || 400; return e; }

// ── what a log line says ─────────────────────────────────────────────────

var METHODS = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';
// "← GET /x 200 73ms" (@xeplr/logs), and the same words without the arrow.
var HIT = new RegExp('(?:^|\\s)(?:←\\s*)?(' + METHODS + ')\\s+(\\S+)\\s+([1-5]\\d\\d)\\s+(\\d+(?:\\.\\d+)?)\\s?ms\\b');

/** One address with its ids taken out: /reports/8fe1a7…/rows?x=1 → /reports/:id/rows. */
function pathOf(url) {
  var p = String(url || '').split(/[?#]/)[0] || '/';
  p = p.split('/').map(function(seg) {
    if (!seg) return seg;
    if (/^\d+$/.test(seg)) return ':n';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
    if (/^[0-9a-f]{16,}$/i.test(seg)) return ':id';
    if (seg.length >= 20 && /\d/.test(seg) && /^[A-Za-z0-9_-]+$/.test(seg)) return ':id';
    return seg;
  }).join('/');
  return p.length > 300 ? p.slice(0, 299) + '…' : p;
}

/** A request the line reports → { method, path, status, ms }, or null. */
function hitOf(message) {
  var m = HIT.exec(String(message || ''));
  if (!m) return null;
  return { method: m[1], path: pathOf(m[2]), status: Number(m[3]), ms: Math.round(Number(m[4])) };
}

function minuteOf(ms) { return new Date(Math.floor(ms / 60000) * 60000); }

/** One read's lines, counted: { counts: Map(minute → {lines,warnings,errors}), hits: Map(key → row) }. */
function tally() {
  var counts = new Map();
  var hits = new Map();
  var addresses = new Set();
  return {
    counts: counts,
    hits: hits,
    add: function(entry) {
      var at = minuteOf(entry.at).toISOString();
      var c = counts.get(at) || { lines: 0, warnings: 0, errors: 0 };
      c.lines++;
      if (entry.priority <= 3) c.errors++;
      else if (entry.priority === 4) c.warnings++;
      counts.set(at, c);
      var h = hitOf(entry.message);
      if (!h) return;
      var key = h.method + ' ' + h.path;
      if (!addresses.has(key)) {
        if (addresses.size >= MAX_ADDRESSES) h.path = '(other)';
        else addresses.add(key);
      }
      var k = at + '\u0000' + h.method + '\u0000' + h.path + '\u0000' + h.status;
      var row = hits.get(k) || { at: at, method: h.method, path: h.path, status: h.status, hits: 0, totalMs: 0, maxMs: 0 };
      row.hits++;
      row.totalMs += h.ms;
      row.maxMs = Math.max(row.maxMs, h.ms);
      hits.set(k, row);
    }
  };
}

// ── recording ────────────────────────────────────────────────────────────

var lastCpu = new Map();   // unit → { seconds, at }: CPU over the minute, not since the page's last look
var lastPeak = new Map();  // unit → MemoryPeak at the last reading
var lastServerCpu = null;

/** CPU % between two readings of a counter in seconds (100 = one core), or null. */
function percentBetween(prev, seconds, at) {
  if (!prev || seconds === null || seconds === undefined || seconds < prev.seconds || at <= prev.at) return null;
  return Math.round(((seconds - prev.seconds) / ((at - prev.at) / 1000)) * 1000) / 10;
}

/** The peak, when it rose since the last reading (a spike inside this minute), else null. */
function spikeOf(prev, peak) {
  if (peak === null || peak === undefined || prev === undefined || prev === null) return null;
  return peak > prev ? peak : null;
}

/**
 * One service's reading as a row, from what systemd said (systemd.status):
 * CPU over the minute since this job's own last reading (not the page's
 * 5-second look), and the peak when it rose — a spike inside the minute.
 */
function serviceRow(unit, st, at) {
  var cpu = st.cpuSeconds === null || st.cpuSeconds === undefined ? null : st.cpuSeconds;
  var row = {
    unit: unit,
    at: new Date(at),
    state: st.state,
    memoryBytes: st.memoryBytes,
    memoryPeakBytes: st.memoryPeakBytes,
    spikeBytes: spikeOf(lastPeak.get(unit), st.memoryPeakBytes),
    memoryMaxBytes: st.memoryMaxBytes,
    swapBytes: st.swapBytes,
    cpuSeconds: cpu,
    cpuPercent: st.state === 'active' ? percentBetween(lastCpu.get(unit), cpu, at) : null,
    tasks: st.tasks,
    restarts: st.restarts
  };
  if (cpu !== null) lastCpu.set(unit, { seconds: cpu, at: at });
  if (st.memoryPeakBytes !== null && st.memoryPeakBytes !== undefined) lastPeak.set(unit, st.memoryPeakBytes);
  return row;
}

/** The server's reading as a row, from /proc/meminfo's and /proc/stat's text; null without them. */
function serverRow(memText, statText, at, load1) {
  if (memText === null || memText === undefined) return null;
  var mem = host.memoryOf(host.meminfo(memText));
  if (!mem) return null;
  var ticks = host.cpuTicks(statText);
  var cpu = null;
  if (ticks && lastServerCpu && ticks.total > lastServerCpu.total) {
    cpu = Math.round((1 - (ticks.idle - lastServerCpu.idle) / (ticks.total - lastServerCpu.total)) * 1000) / 10;
  }
  if (ticks) lastServerCpu = ticks;
  return {
    at: new Date(at),
    memoryTotalBytes: mem.totalBytes,
    memoryUsedBytes: mem.usedBytes,
    availableBytes: mem.availableBytes,
    cacheBytes: mem.cacheBytes + mem.buffersBytes,
    swapUsedBytes: mem.swapUsedBytes,
    cpuPercent: cpu,
    load1: load1 === undefined || load1 === null ? null : Math.round(load1 * 100) / 100
  };
}

async function saveSample(row) { await knex()('monitor_samples').insert(row).onConflict(['unit', 'at']).ignore(); }
async function saveServer(row) { if (row) await knex()('monitor_server_samples').insert(row).onConflict('at').ignore(); }

/** Where to read the unit's log from: its cursor when the last read was recent, else a time. */
async function readFrom(unit, now) {
  var last = await knex()('monitor_log_reads').where({ unit: unit }).first();
  if (last && last.cursor && last.readAt && now - new Date(last.readAt).getTime() < MAX_BACK_MS) return { cursor: last.cursor, limitMs: READ_TIMEOUT_MS };
  return { since: new Date(now - (last ? MAX_BACK_MS : 60000)), limitMs: READ_TIMEOUT_MS };
}

/**
 * A read's counts written, with where it stopped — in one transaction, so a
 * minute is never counted without its cursor moving. A minute read in two
 * runs adds up, never replaces.
 */
async function saveRead(unit, t, cursor, now) {
  var counts = [];
  t.counts.forEach(function(c, at) { counts.push({ unit: unit, at: new Date(at), lines: c.lines, warnings: c.warnings, errors: c.errors }); });
  var hits = [];
  t.hits.forEach(function(h) { hits.push({ unit: unit, at: new Date(h.at), method: h.method, path: h.path, status: h.status, hits: h.hits, totalMs: h.totalMs, maxMs: h.maxMs }); });
  await knex().transaction(async function(trx) {
    for (var i = 0; i < counts.length; i += 500) {
      await trx('monitor_log_counts').insert(counts.slice(i, i + 500)).onConflict(['unit', 'at']).merge({
        lines: trx.raw('"monitor_log_counts"."lines" + excluded."lines"'),
        warnings: trx.raw('"monitor_log_counts"."warnings" + excluded."warnings"'),
        errors: trx.raw('"monitor_log_counts"."errors" + excluded."errors"')
      });
    }
    for (var j = 0; j < hits.length; j += 500) {
      await trx('monitor_hits').insert(hits.slice(j, j + 500)).onConflict(['unit', 'at', 'method', 'path', 'status']).merge({
        hits: trx.raw('"monitor_hits"."hits" + excluded."hits"'),
        totalMs: trx.raw('"monitor_hits"."totalMs" + excluded."totalMs"'),
        maxMs: trx.raw('greatest("monitor_hits"."maxMs", excluded."maxMs")')
      });
    }
    await trx('monitor_log_reads').insert({ unit: unit, cursor: cursor, readAt: new Date(now) }).onConflict('unit').merge();
  });
}

/**
 * One minute's recording: every watched service read and its log counted,
 * then the server. One service failing does not stop the others; the run
 * says which did. → what was recorded, for the job's run history.
 */
async function record(o) {
  o = o || {};
  var now = o.now || Date.now();
  var list = await MonitoredService.query().select('unit');
  var out = { services: 0, lines: 0, failed: [] };
  for (var i = 0; i < list.length; i++) {
    if (o.signal && o.signal.aborted) break;
    var unit = list[i].unit;
    try {
      await saveSample(serviceRow(unit, await systemd.status(unit), now));
      var t = tally();
      var read = await systemd.readNew(unit, await readFrom(unit, now), t.add);
      await saveRead(unit, t, read.cursor, now);
      out.lines += read.lines;
      out.services++;
    } catch (err) {
      out.failed.push({ unit: unit, error: err.message });
    }
  }
  var server = serverRow(host.readText('/proc/meminfo'), host.readText('/proc/stat'), now, os.loadavg()[0]);
  await saveServer(server);
  out.server = Boolean(server);
  return out;
}

/** Everything older than KEEP_DAYS, gone. → rows removed per table. */
async function prune(o) {
  var before = new Date(((o && o.now) || Date.now()) - KEEP_DAYS * 24 * 3600 * 1000);
  var k = knex();
  var out = {};
  var tables = ['monitor_samples', 'monitor_server_samples', 'monitor_log_counts', 'monitor_hits'];
  for (var i = 0; i < tables.length; i++) out[tables[i]] = await k(tables[i]).where('at', '<', before).del();
  return out;
}

// ── reading back ─────────────────────────────────────────────────────────

/** A range from the request: { from, to } as Dates (default the last hour), at most KEEP_DAYS. */
function rangeOf(q) {
  q = q || {};
  var to = q.to ? new Date(q.to) : new Date();
  var from = q.from ? new Date(q.from) : new Date(to.getTime() - 3600 * 1000);
  if (isNaN(from) || isNaN(to)) throw refuse('from and to are times, e.g. 2026-12-03T10:00:00Z');
  if (from >= to) throw refuse('from must be before to');
  if (to - from > MAX_RANGE_MS) throw refuse('At most ' + KEEP_DAYS + ' days at a time: that is how long the history is kept');
  return { from: from, to: to };
}

/** The step points are grouped by, in seconds, so a chart holds at most a few hundred. */
function stepOf(range) {
  var span = range.to - range.from;
  if (span <= 2 * 3600 * 1000) return 60;
  if (span <= 26 * 3600 * 1000) return 300;
  if (span <= 8 * 24 * 3600 * 1000) return 1800;
  return 7200;
}

/**
 * Raw SQL on the request's one held connection (stoppable): the person
 * leaving cancels it in Postgres, and Postgres ends it at the time limit.
 */
function onConnection(stopper, sql, args, order) {
  var bind;
  stopper.onBuild({ onBuildKnex: function(fn) { bind = fn; }, timeout: function() {} });
  // Only a query builder can be held to one connection (knex's raw cannot),
  // so the SQL is read as a subquery of one.
  var k = knex();
  return bind(k.select('*').from(k.raw('(' + sql + ') AS "q"', args)).orderBy(order)).timeout(QUERY_TIMEOUT_MS, { cancel: true });
}

function bucket(step) { return 'to_timestamp(floor(extract(epoch from "at") / ' + Number(step) + ') * ' + Number(step) + ')'; }

function num(v) { return v === null || v === undefined ? null : Number(v); }

/** One service's history: memory, CPU, threads, restarts, spikes, log counts and requests per step. */
async function serviceHistory(stopper, unit, q) {
  var range = rangeOf(q);
  var step = stepOf(range);
  var k = knex();
  var b = bucket(step);
  var args = { unit: unit, from: range.from, to: range.to };
  var samples = (await onConnection(stopper,
    'SELECT ' + b + ' AS "at", max("memoryBytes") AS "memoryMax", avg("memoryBytes") AS "memoryAvg", max("spikeBytes") AS "spike",' +
    ' max("memoryMaxBytes") AS "limit", max("swapBytes") AS "swap", max("cpuPercent") AS "cpuMax", avg("cpuPercent") AS "cpuAvg",' +
    ' max("tasks") AS "tasks", max("restarts") AS "restarts", count(*) FILTER (WHERE "state" <> \'active\') AS "down"' +
    ' FROM "monitor_samples" WHERE "unit" = :unit AND "at" >= :from AND "at" < :to GROUP BY 1', args, [{ column: 'at' }]));
  var logs = (await onConnection(stopper,
    'SELECT ' + b + ' AS "at", sum("lines") AS "lines", sum("warnings") AS "warnings", sum("errors") AS "errors"' +
    ' FROM "monitor_log_counts" WHERE "unit" = :unit AND "at" >= :from AND "at" < :to GROUP BY 1', args, [{ column: 'at' }]));
  var hits = (await onConnection(stopper,
    'SELECT ' + b + ' AS "at", sum("hits") AS "hits", sum("hits") FILTER (WHERE "status" >= 500) AS "failed",' +
    ' sum("hits") FILTER (WHERE "status" >= 400 AND "status" < 500) AS "refused", sum("totalMs") AS "totalMs", max("maxMs") AS "maxMs"' +
    ' FROM "monitor_hits" WHERE "unit" = :unit AND "at" >= :from AND "at" < :to GROUP BY 1', args, [{ column: 'at' }]));
  return {
    unit: unit, from: range.from.toISOString(), to: range.to.toISOString(), stepSeconds: step,
    samples: samples.map(function(r) {
      return { at: new Date(r.at).toISOString(), memoryMax: num(r.memoryMax), memoryAvg: r.memoryAvg === null ? null : Math.round(Number(r.memoryAvg)), spike: num(r.spike),
        limit: num(r.limit), swap: num(r.swap), cpuMax: num(r.cpuMax), cpuAvg: r.cpuAvg === null ? null : Math.round(Number(r.cpuAvg) * 10) / 10,
        tasks: num(r.tasks), restarts: num(r.restarts), down: Number(r.down) };
    }),
    logs: logs.map(function(r) { return { at: new Date(r.at).toISOString(), lines: Number(r.lines), warnings: Number(r.warnings), errors: Number(r.errors) }; }),
    hits: hits.map(function(r) {
      var n = Number(r.hits);
      return { at: new Date(r.at).toISOString(), hits: n, failed: Number(r.failed || 0), refused: Number(r.refused || 0), avgMs: n ? Math.round(Number(r.totalMs) / n) : null, maxMs: num(r.maxMs) };
    })
  };
}

/** The server's history: memory used, available, cache, swap, CPU and load per step. */
async function serverHistory(stopper, q) {
  var range = rangeOf(q);
  var step = stepOf(range);
  var rows = (await onConnection(stopper,
    'SELECT ' + bucket(step) + ' AS "at", max("memoryTotalBytes") AS "total", max("memoryUsedBytes") AS "usedMax", avg("memoryUsedBytes") AS "usedAvg",' +
    ' min("availableBytes") AS "availableMin", avg("cacheBytes") AS "cache", max("swapUsedBytes") AS "swap", max("cpuPercent") AS "cpuMax",' +
    ' avg("cpuPercent") AS "cpuAvg", max("load1") AS "load"' +
    ' FROM "monitor_server_samples" WHERE "at" >= :from AND "at" < :to GROUP BY 1', { from: range.from, to: range.to }, [{ column: 'at' }]));
  return {
    from: range.from.toISOString(), to: range.to.toISOString(), stepSeconds: step,
    samples: rows.map(function(r) {
      return { at: new Date(r.at).toISOString(), total: num(r.total), usedMax: num(r.usedMax), usedAvg: r.usedAvg === null ? null : Math.round(Number(r.usedAvg)),
        availableMin: num(r.availableMin), cache: r.cache === null ? null : Math.round(Number(r.cache)), swap: num(r.swap), cpuMax: num(r.cpuMax),
        cpuAvg: r.cpuAvg === null ? null : Math.round(Number(r.cpuAvg) * 10) / 10, load: num(r.load) };
    })
  };
}

/** Requests by address over a range: the busiest first, for one service or all. */
async function traffic(stopper, q) {
  var range = rangeOf(q);
  var args = { from: range.from, to: range.to };
  var where = '"at" >= :from AND "at" < :to';
  if (q && q.unit) { where += ' AND "unit" = :unit'; args.unit = systemd.unitName(q.unit); }
  var limit = Math.min(Math.max(parseInt(q && q.limit, 10) || 200, 1), 1000);
  var rows = (await onConnection(stopper,
    'SELECT "unit", "method", "path", sum("hits") AS "hits", sum("hits") FILTER (WHERE "status" >= 500) AS "failed",' +
    ' sum("hits") FILTER (WHERE "status" >= 400 AND "status" < 500) AS "refused", sum("totalMs") AS "totalMs", max("maxMs") AS "maxMs"' +
    ' FROM "monitor_hits" WHERE ' + where + ' GROUP BY 1, 2, 3 ORDER BY 4 DESC, 3 LIMIT ' + limit, args, [{ column: 'hits', order: 'desc' }, { column: 'path' }]));
  return {
    from: range.from.toISOString(), to: range.to.toISOString(),
    addresses: rows.map(function(r) {
      var n = Number(r.hits);
      return { unit: r.unit, method: r.method, path: r.path, hits: n, failed: Number(r.failed || 0), refused: Number(r.refused || 0),
        avgMs: n ? Math.round(Number(r.totalMs) / n) : null, maxMs: num(r.maxMs) };
    })
  };
}

module.exports = {
  record: record, prune: prune, serviceHistory: serviceHistory, serverHistory: serverHistory, traffic: traffic,
  hitOf: hitOf, pathOf: pathOf, tally: tally, serviceRow: serviceRow, serverRow: serverRow, saveSample: saveSample, saveServer: saveServer, readFrom: readFrom, saveRead: saveRead, percentBetween: percentBetween, spikeOf: spikeOf, rangeOf: rangeOf, stepOf: stepOf,
  KEEP_DAYS: KEEP_DAYS
};
