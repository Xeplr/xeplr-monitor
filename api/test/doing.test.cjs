// "WHAT IT IS DOING" — the requests a service is still running (lib/running.js)
// and where its CPU goes, thread by thread (lib/systemd.js threads).
//
// The pairing of @xeplr/logs' numbered request lines runs anywhere. The rest is
// a REAL service: a unit in /run/systemd/system running an HTTP server with the
// real @xeplr/logs requestLogger, one request answered at once and one held in
// a JavaScript loop — the monitor must name the held one, not the answered one,
// and find the CPU on the main thread. Needs Linux with systemd and
// passwordless sudo (GitHub's ubuntu runners have both); skipped elsewhere.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var { execFileSync } = require('child_process');
var systemd = require('../lib/systemd');
var running = require('../lib/running');

function state() { return { pid: 1, cursor: null, open: new Map(), numbered: false }; }
function line(message, at) { return { message: message, at: at || 1000, pid: 1 }; }

test('numbered request lines pair up: a → with no ← is still running', function() {
  var s = state();
  assert.equal(running.apply(s, line('[2026-12-22T13:46:27.001Z] [xeplr_bi_api] [INFO] → POST /dashboards/69015e29/run #41')), true);
  assert.equal(running.apply(s, line('[2026-12-22T13:46:27.002Z] [xeplr_bi_api] [INFO] → GET /errors/count #42')), true);
  assert.equal(running.apply(s, line('[2026-12-22T13:47:06.730Z] [xeplr_bi_api] [INFO] ← GET /errors/count 304 3847ms #42')), true);
  assert.deepEqual(Array.from(s.open.keys()), ['41'], 'only the one with no finished line');
  assert.equal(s.open.get('41').url, '/dashboards/69015e29/run');
  assert.equal(running.apply(s, line('[x] [INFO] ← GET /errors/count 304 3847ms')), false, 'an older, unnumbered finished line pairs nothing');
  assert.equal(running.apply(s, line('[x] [INFO] → GET /licence')), false, 'nor an unnumbered way-in line');
  assert.equal(running.apply(s, line('a line that only mentions → GET /x #3 in passing, then more')), false, 'only a whole request line counts');
});

test('a stream says so and is marked, not counted as stuck', function() {
  var s = state();
  running.apply(s, line('[x] [INFO] → GET /events #7'));
  running.apply(s, line('[x] [INFO] → GET /dashboards/b1/run #8'));
  assert.equal(running.apply(s, line('[x] [INFO] ⇢ GET /events #7 stream')), true);
  assert.equal(s.open.get('7').stream, true, 'the live channel is marked');
  assert.ok(!s.open.get('8').stream, 'an ordinary request is not');
  assert.equal(running.apply(s, line('[x] [INFO] ⇢ GET /events #99 stream')), true, 'a stream line for a request not seen changes nothing');
  assert.equal(s.open.size, 2);
});

test('a log that lost its finished lines cannot grow without end', function() {
  var s = state();
  for (var i = 1; i <= running.MAX_OPEN + 5; i++) running.apply(s, line('→ GET /a #' + i, i));
  assert.equal(s.open.size, running.MAX_OPEN);
  assert.ok(!s.open.has('1') && s.open.has(String(running.MAX_OPEN + 5)), 'the oldest go first');
});

test('a stopped service is doing nothing, and nothing is kept for it', async function() {
  var out = await running.running('xeplr-none.service', { state: 'inactive', pid: null });
  assert.deepEqual(out, { numbered: false, requests: [] });
});

function why() {
  if (process.platform !== 'linux') return 'not Linux';
  if (!fs.existsSync('/run/systemd/system')) return 'systemd is not running here';
  try { execFileSync('sudo', ['-n', 'true'], { stdio: 'ignore' }); } catch (e) { return 'no passwordless sudo'; }
  return null;
}
var skip = why();
if (skip) console.log('  skipped: the real service needs Linux with systemd and passwordless sudo (' + skip + ')');

function wait(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

test('a real service: the held request is named, the answered one is not, and the CPU is on its main thread', { skip: skip || false, timeout: 120000 }, async function() {
  var unit = 'xeplr-monitortest-doing-' + Date.now().toString(36) + '.service';
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeplr-monitor-doing-'));
  var port = 41000 + Math.floor(Math.random() * 2000);
  var script = path.join(dir, 'server.js');
  fs.writeFileSync(script, [
    "var http = require('http');",
    "var logs = require(" + JSON.stringify(require.resolve('@xeplr/logs')) + ");",
    "logs.configure({ appName: 'doingtest', isDev: false }); // production, as createApp sets it",
    "var mw = logs.requestLogger();",
    "http.createServer(function(req, res) { mw(req, res, function() {",
    "  if (req.url === '/fast') return res.end('ok');",
    "  if (req.url === '/events') { res.setHeader('Content-Type', 'text/event-stream'); res.flushHeaders(); res.write('data: hi\\n\\n'); return; }",
    // Held: JavaScript busy for 60 s, letting the loop breathe between slices so
    // the service still answers — as a board run that crunches rows does.
    "  var end = Date.now() + 60000;",
    "  (function spin() { var t = Date.now() + 200; while (Date.now() < t) {} if (Date.now() < end) setImmediate(spin); else res.end('done'); })();",
    "}); }).listen(" + port + ", '127.0.0.1');"
  ].join('\n') + '\n');
  execFileSync('sudo', ['-n', 'tee', '/run/systemd/system/' + unit], { input: '[Unit]\nDescription=xeplr-monitor doing test\n[Service]\nExecStart=' + process.execPath + ' ' + script + '\nWorkingDirectory=' + dir + '\nRestart=no\n', stdio: ['pipe', 'ignore', 'inherit'] });
  execFileSync('sudo', ['-n', 'systemctl', 'daemon-reload']);
  systemd.configure({ sudo: 'all' });
  var held = new AbortController();
  try {
    var started = await systemd.act(unit, 'start');
    assert.equal(started.state, 'active');
    var base = 'http://127.0.0.1:' + port;
    for (var i = 0; i < 50; i++) { try { await fetch(base + '/fast?token=secret'); break; } catch (e) { await wait(100); } }
    fetch(base + '/events', { signal: held.signal }).catch(function() {});
    fetch(base + '/boards/b1/run?token=secret', { signal: held.signal }).catch(function() {});
    await wait(1500);

    var st = await systemd.status(unit);
    systemd.threads(st);            // the first reading
    await wait(1500);
    st = await systemd.status(unit);
    var threads = systemd.threads(st);
    assert.ok(threads.length > 1, 'a Node process has several threads: ' + JSON.stringify(threads));
    assert.equal(threads[0].main, true, 'the busiest is the main thread — its JavaScript: ' + JSON.stringify(threads.slice(0, 3)));
    assert.equal(threads[0].tid, st.pid);
    assert.ok(threads[0].cpuPercent > 50, 'busy most of the time: ' + threads[0].cpuPercent);

    var doing = await running.running(unit, st);
    assert.equal(doing.numbered, true, 'its @xeplr/logs numbers its request lines');
    var work = doing.requests.filter(function(r) { return !r.stream; });
    assert.deepEqual(work.map(function(r) { return r.method + ' ' + r.path; }), ['GET /boards/b1/run'], 'the held one only, without its query string');
    assert.deepEqual(doing.requests.filter(function(r) { return r.stream; }).map(function(r) { return r.path; }), ['/events'], 'the live channel listed, marked as a stream');
    assert.ok(work[0].runningMs >= 1000, 'running for a while: ' + work[0].runningMs);

    // Read again: only the new lines are read, and the held one is still there.
    await fetch(base + '/fast');
    var again = await running.running(unit, await systemd.status(unit));
    assert.deepEqual(again.requests.filter(function(r) { return !r.stream; }).map(function(r) { return r.path; }), ['/boards/b1/run'], 'a new answered request changes nothing');

    // A restart is a new process: what the old one had open is gone with it.
    var restarted = await systemd.act(unit, 'restart');
    var after = await running.running(unit, restarted);
    assert.deepEqual(after.requests, [], 'nothing running in the new process');
  } finally {
    held.abort();
    try { execFileSync('sudo', ['-n', 'systemctl', 'stop', unit], { stdio: 'ignore' }); } catch (e) { /* not running */ }
    try { execFileSync('sudo', ['-n', 'systemctl', 'reset-failed', unit], { stdio: 'ignore' }); } catch (e) { /* not failed */ }
    execFileSync('sudo', ['-n', 'rm', '-f', '/run/systemd/system/' + unit]);
    execFileSync('sudo', ['-n', 'systemctl', 'daemon-reload']);
    // The service ran as root in this folder (its logs may be there): removed as root.
    try { execFileSync('sudo', ['-n', 'rm', '-rf', dir]); } catch (e) { /* left in /tmp */ }
  }
});
