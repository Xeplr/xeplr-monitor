// THE BACKUP JOBS — @xeplr/jobs, in their own database (DB_JOBS), run by this
// API, with @xeplr/backups' two actions: backup-database (databases on a
// saved server → S3 or Google Drive) and backup-folder (folders of THIS APP'S
// OWN data folder → S3 or Google Drive). Each job is set on the Jobs page (@xeplr/ui-jobs), on its schedule.
//
// A job holds the connections' ids; @xeplr/backups' resolveConnection fills
// in the logins only for the run, so no password is in a job or its history.
//
// THE HISTORY BEHIND THE CHARTS is two system jobs of the same runner (no
// timer of our own): "monitor-sample" every minute (lib/stats.js record():
// a reading of each service and of the server, and what their logs said)
// and "monitor-prune" daily (what is older than 30 days goes, and the
// sampler's own run history older than a day — 1,440 runs a day would
// otherwise fill the Jobs page). System jobs: on the Jobs page, can be run
// or paused there, never edited or deleted.
var path = require('path');
var jobs = require('@xeplr/jobs');
var backups = require('@xeplr/backups');
var stats = require('./stats');

var SAMPLE_JOB = 'xeplr-monitor-sample';
var PRUNE_JOB = 'xeplr-monitor-prune';
var RUNS_KEPT_MS = 24 * 3600 * 1000;

var ACTIONS = [
  {
    name: 'monitor-sample',
    description: 'Record a reading of every watched service and of the server, and count what their logs said since the last run (the charts).',
    inputSchema: [],
    example: { services: 8, lines: 412, failed: [], server: true },
    execute: function(ctx) { return stats.record({ signal: ctx.system && ctx.system.signal }); }
  },
  {
    name: 'monitor-prune',
    description: 'Remove readings, log counts and requests older than ' + stats.KEEP_DAYS + ' days, and the sampler\'s own runs older than a day.',
    inputSchema: [],
    example: { monitor_samples: 11520 },
    execute: async function() {
      var out = await stats.prune();
      var sampler = await jobs.boundModels().Job.unscopedQuery().findById(SAMPLE_JOB);
      out.samplerRuns = sampler ? await jobs.boundModels().JobOccurrence.unscopedQuery()
        .where({ jobId: SAMPLE_JOB }).where('startedAt', '<', new Date(Date.now() - RUNS_KEPT_MS).toISOString()).del() : 0;
      return out;
    }
  }
];

/** The jobs database: made if missing, then jobs' own migrations; and backups' table in this app's own. */
async function migrate() {
  var db = require('@xeplr/db');
  var resolved = await db.resolveConfig('api');
  await db.ensureDatabaseFor(resolved, process.env.DB_JOBS);
  var result = await db.migrator.up({
    db: process.env.DB_JOBS,
    dir: path.join(path.dirname(require.resolve('@xeplr/jobs')), 'migrations'),
    connectionName: 'api'
  });
  if (result.migrations.length) console.log('[jobs] ran migrations: ' + result.migrations.join(', '));
  // backup_connections — IF NOT EXISTS: this app made it itself before
  // (migrations/0002), and keeps its rows.
  var own = await db.sqlMigrator.up({ db: process.env.DB_API, dir: backups.migrationsDir, connectionName: 'api' });
  if (own.migrations.length) console.log('[backups] ran migrations: ' + own.migrations.join(', '));
}

/** Migrate, start @xeplr/jobs with only the backup actions, start the scheduler. */
async function start() {
  await migrate();
  await jobs.init({
    database: process.env.DB_JOBS,
    connection: process.env.XEPLR_MONITOR_CONNECTION,
    defaultActions: false,
    resolveConnection: backups.resolveConnection
  });
  var names = backups.register(jobs);
  ACTIONS.forEach(function(a) { jobs.registerAction(a); names.push(a.name); });
  // Kept by id: starting again brings them up to date, and keeps a pause.
  await jobs.keepSchedule(SAMPLE_JOB, { name: 'Monitor: record a reading', description: 'Every minute: each service and the server, and their logs (the charts).', actionName: 'monitor-sample', inputs: {}, cron: '* * * * *' }, { system: true });
  await jobs.keepSchedule(PRUNE_JOB, { name: 'Monitor: remove old readings', description: 'Daily: what is older than ' + stats.KEEP_DAYS + ' days.', actionName: 'monitor-prune', inputs: {}, cron: '30 3 * * *' }, { system: true });
  jobs.startScheduler({ intervalMs: 10000 });
  console.log('[jobs] scheduler started: ' + names.join(', '));
}

module.exports = { start: start };
