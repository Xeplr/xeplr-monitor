// REQUESTS STILL RUNNING — what a service is in the middle of, for the "What
// it is doing" panel. Read from its journal: @xeplr/logs (1.1+) writes
// "→ GET /x #12" when a request comes in and "← GET /x 200 35ms #12" when it
// ends, both always and with the same number. A → with no ← is running.
//
// Read as it is written, not again each poll: per unit the open requests and
// the journal cursor are kept, and each call reads only the lines after it.
// A new main process (a restart) starts again from its own start: the
// numbers are per process. Memory: the open ones only, at most MAX_OPEN.
var systemd = require('./systemd');

var START = /(?:^|\s)→\s+([A-Z]+)\s+(\S+)\s+#(\d+)\s*$/;
var END = /(?:^|\s)←\s+[A-Z]+\s+\S+\s+\d{3}\s+\d+(?:\.\d+)?\s?ms\s+#(\d+)\s*$/;
// @xeplr/logs 1.2+: a response that became a server-sent event stream (a
// page's live channel) says so once — open on purpose, never "stuck".
var STREAM = /(?:^|\s)⇢\s+[A-Z]+\s+\S+\s+#(\d+)\s+stream\s*$/;
var LOOK_BACK_MS = 6 * 60 * 60 * 1000;   // a first read goes back at most this far
var MAX_OPEN = 200;
var READ_MS = 10 * 1000;

var state = new Map(); // unit → { pid, cursor, open: Map(no → { method, url, at }), numbered }

/** One journal line, applied to a unit's open requests. → true when it was a numbered request line. */
function apply(s, e) {
  var m = START.exec(e.message);
  if (m) {
    s.open.set(m[3], { method: m[1], url: m[2], at: e.at });
    if (s.open.size > MAX_OPEN) s.open.delete(s.open.keys().next().value); // the oldest: a log that lost its ← lines
    return true;
  }
  var n = END.exec(e.message);
  if (n) { s.open.delete(n[1]); return true; }
  var st = STREAM.exec(e.message);
  if (st) { var o = s.open.get(st[1]); if (o) o.stream = true; return true; }
  return false;
}

/**
 * The requests a unit's main process has started and not finished, the
 * longest running first: { numbered, requests: [{ method, path, startedAt,
 * runningMs, stream }] } (stream: a live channel, open on purpose). `numbered` false: no numbered request line seen yet (an
 * app on an older @xeplr/logs, or no request since it started). The path
 * leaves out the query string, which may carry a token.
 */
async function running(unit, st, now) {
  if (!st || !st.pid || st.state !== 'active') { state.delete(unit); return { numbered: false, requests: [] }; }
  var s = state.get(unit);
  if (!s || s.pid !== st.pid) {
    s = { pid: st.pid, cursor: null, open: new Map(), numbered: false };
    state.set(unit, s);
  }
  var t = now || Date.now();
  var since = Math.max(st.since ? new Date(st.since).getTime() : 0, t - LOOK_BACK_MS);
  var read = await systemd.readNew(unit, { cursor: s.cursor, since: s.cursor ? null : new Date(since), withPid: true, limitMs: READ_MS }, function(e) {
    if (e.pid && e.pid !== s.pid) return; // an earlier process's lines, or a helper's
    if (apply(s, e)) s.numbered = true;
  });
  if (read && read.cursor) s.cursor = read.cursor;
  var requests = Array.from(s.open.values()).sort(function(a, b) { return a.at - b.at; }).map(function(r) {
    return { method: r.method, path: String(r.url).split(/[?#]/)[0], startedAt: new Date(r.at).toISOString(), runningMs: Math.max(0, t - r.at), stream: Boolean(r.stream) };
  });
  return { numbered: s.numbered, requests: requests };
}

module.exports = { running: running, apply: apply, START: START, END: END, STREAM: STREAM, MAX_OPEN: MAX_OPEN };
