-- 0004_monitor_stats.sql — the history behind the charts: a reading of every
-- watched service and of the server each minute, and per minute what each
-- service's log said (lines, warnings, errors, and the requests it logged).
-- Written by the sampling job (lib/stats.js, the "monitor-sample" action, a
-- system job of @xeplr/jobs every minute); rows older than 30 days are
-- removed by "monitor-prune" (daily). Measurements, not records: no ids,
-- tenants or audit columns — this app runs one install, and the key is
-- (what, when).

-- One reading of one service.
CREATE TABLE IF NOT EXISTS "monitor_samples" (
  "unit"            varchar(200) NOT NULL,
  "at"              timestamptz NOT NULL,
  "state"           varchar(20),            -- active | inactive | failed | …
  "memoryBytes"     bigint,
  "memoryPeakBytes" bigint,                 -- systemd's MemoryPeak: the most since the service started
  "spikeBytes"      bigint,                 -- the peak, when it rose since the last reading: a spike inside this minute
  "memoryMaxBytes"  bigint,                 -- its limit (null: none)
  "swapBytes"       bigint,
  "cpuSeconds"      double precision,       -- CPU used in all, since it started
  "cpuPercent"      real,                   -- over the minute since the last reading (100 = one core)
  "tasks"           integer,
  "restarts"        integer,
  PRIMARY KEY ("unit", "at")
);
CREATE INDEX IF NOT EXISTS "monitor_samples_at" ON "monitor_samples" ("at");

-- One reading of the server.
CREATE TABLE IF NOT EXISTS "monitor_server_samples" (
  "at"              timestamptz PRIMARY KEY,
  "memoryTotalBytes" bigint,
  "memoryUsedBytes" bigint,
  "availableBytes"  bigint,
  "cacheBytes"      bigint,
  "swapUsedBytes"   bigint,
  "cpuPercent"      real,                   -- all cores together, over the minute
  "load1"           real
);

-- Per service per minute: how many log lines, warnings and errors.
CREATE TABLE IF NOT EXISTS "monitor_log_counts" (
  "unit"            varchar(200) NOT NULL,
  "at"              timestamptz NOT NULL,   -- the minute
  "lines"           integer NOT NULL DEFAULT 0,
  "warnings"        integer NOT NULL DEFAULT 0,
  "errors"          integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("unit", "at")
);
CREATE INDEX IF NOT EXISTS "monitor_log_counts_at" ON "monitor_log_counts" ("at");

-- Per service per minute per address: the requests its log reported
-- ("← GET /reports/:id/rows 200 73ms"). Ids in the address are replaced by
-- :id, so one address is one row however many records it was asked for.
CREATE TABLE IF NOT EXISTS "monitor_hits" (
  "unit"            varchar(200) NOT NULL,
  "at"              timestamptz NOT NULL,   -- the minute
  "method"          varchar(10) NOT NULL,
  "path"            varchar(300) NOT NULL,
  "status"          smallint NOT NULL,
  "hits"            integer NOT NULL DEFAULT 0,
  "totalMs"         bigint NOT NULL DEFAULT 0,
  "maxMs"           integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("unit", "at", "method", "path", "status")
);
CREATE INDEX IF NOT EXISTS "monitor_hits_at" ON "monitor_hits" ("at");

-- Where the last read of each service's log stopped (journald's cursor), so
-- each minute reads only what is new.
CREATE TABLE IF NOT EXISTS "monitor_log_reads" (
  "unit"            varchar(200) PRIMARY KEY,
  "cursor"          text,
  "readAt"          timestamptz
);
