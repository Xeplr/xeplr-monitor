// Claude Code in this app: before every file it writes, the guard from
// @xeplr/ui-factory runs, and a change that draws UI by hand asks the person.
// The settings, the agent and the pre-commit are checked as files; the guard
// itself is run exactly as Claude Code runs it, from ui/node_modules (skipped
// when ui/ is not installed).
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;

var root = path.join(__dirname, '..', '..');
var settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
var command = settings.hooks.PreToolUse[0].hooks[0].command;

test('the guard runs before every Write / Edit / MultiEdit', function() {
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'Write|Edit|MultiEdit');
  assert.equal(command, 'node "$CLAUDE_PROJECT_DIR/ui/node_modules/@xeplr/ui-factory/bin/xeplr-factory.js" guard');
  var pkg = JSON.parse(fs.readFileSync(path.join(root, 'ui/package.json'), 'utf8'));
  var range = (pkg.dependencies || {})['@xeplr/ui-factory'] || (pkg.devDependencies || {})['@xeplr/ui-factory'];
  assert.match(range, /^\^1\.(2[2-9]|[3-9]\d)\./, 'a ui-factory that has the guard');
});

test('UI work has its agent, told this app\'s rules', function() {
  var agent = fs.readFileSync(path.join(root, '.claude/agents/ui-builder.md'), 'utf8');
  var front = /^---\n([\s\S]*?)\n---\n/.exec(agent);
  assert.ok(front);
  assert.match(front[1], /^name: ui-builder$/m);
  assert.match(front[1], /^tools: /m);
  ['CLAUDE.md', 'ui/pages.json', '@xeplr/ui-monitor', 'pages ui --check', 'catalog.js', 'migrations-auth'].forEach(function(s) { assert.ok(agent.indexOf(s) !== -1, 'the agent is told: ' + s); });
});

test('the pre-commit fails a page nobody accounted for', function() {
  var hook = fs.readFileSync(path.join(root, '.githooks/pre-commit'), 'utf8');
  assert.match(hook, /xeplr-factory pages ui --check \|\| exit 1/);
});

test('the guard, as Claude Code runs it: a hand-made page asks, wiring does not', function(t) {
  if (!fs.existsSync(path.join(root, 'ui/node_modules/@xeplr/ui-factory/bin/xeplr-factory.js'))) { t.skip('ui/ not installed'); return; }
  function run(input) {
    var r = spawnSync('bash', ['-c', command], { input: JSON.stringify(input), encoding: 'utf8', env: Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: root }) });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
  }
  var page = run({ tool_name: 'Write', cwd: root, tool_input: { file_path: path.join(root, 'ui/src/pages/Disks.jsx'), content: 'export default () => <table />\n' } });
  assert.equal(page.permissionDecision, 'ask');
  assert.match(page.permissionDecisionReason, /ui\/src\/pages\/Disks\.jsx/);
  var web = run({ tool_name: 'Edit', cwd: root, tool_input: { file_path: path.join(root, 'ui/pages.json'), old_string: '"webOnly": [', new_string: '"webOnly": [\n    { "path": "/disks", "reason": "x" },' } });
  assert.equal(web.permissionDecision, 'ask', 'a new web-only page asks');
  assert.equal(run({ tool_name: 'Write', cwd: root, tool_input: { file_path: path.join(root, 'ui/src/api/disks.js'), content: 'export var x = 1\n' } }), null);
  assert.ok(!fs.existsSync(path.join(root, 'ui/src/pages/Disks.jsx')), 'the guard never writes');
});
