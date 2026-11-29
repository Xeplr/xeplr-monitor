-- 0003_settings_audit.sql
-- WHO CHANGED WHICH APP SETTING, AND WHEN (settings menu → App settings,
-- routes/appSettings.js over @xeplr/setup settingsRouter).
--
-- A change that cannot be recorded here is not saved — the library puts the
-- env file back. Setting NAMES only, never a value: a row here must be safe
-- to show anyone who may read the table.
--
-- Install-wide (no tenant columns): a setting belongs to the install, not to
-- a company. Never pruned by anything.
CREATE TABLE IF NOT EXISTS "settings_audit" (
  "id"         varchar(25) PRIMARY KEY,
  "userId"     varchar(25),
  "userEmail"  varchar(320),
  "names"      jsonb NOT NULL,
  "changedAt"  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "settings_audit_when" ON "settings_audit" ("changedAt" DESC);
