-- 0013_every_route.sql — every route the API serves, as the `METHOD /path` row
-- the gate matches it by, in its group, granted to the roles that use it.
--
-- Auth runs AUTH_ROUTES=closed: a request no `apis` row matches, or whose row
-- no role holds, is refused to everyone (403 NOT_IN_CATALOG / NOT_MAPPED).
-- Until now these rows came only from the catalogs the API registers at
-- startup (routes/catalog.js, @xeplr/backups', @xeplr/jobs'); here a fresh
-- install has them before the API first starts. Registration then finds them
-- and adds nothing. test/catalog.test.cjs lists the REAL routers against the
-- catalog these files make (auth catalogCheck.findGaps) and fails on a gap.
--
-- Grants by group, as 0006/0008/0011 give the label rows of each group
-- (every label row of a group holds the same roles, so a path row gets
-- exactly what its label row has):
--   monitor:view     Super Admin, CompanyAdmin, Admin, Editor, Creator, Viewer
--   monitor:control  Super Admin, CompanyAdmin, Admin, Editor
--   monitor:manage   Super Admin, CompanyAdmin, Admin
--   monitor:audit    Super Admin, CompanyAdmin, Admin
--   backups:view     Super Admin, CompanyAdmin, Admin    (the logins to every database)
--   backups:manage   Super Admin, CompanyAdmin, Admin
--   jobs:view        Super Admin, CompanyAdmin, Admin, Editor, Creator, Viewer
--   jobs:create      Super Admin, CompanyAdmin, Admin, Editor, Creator
--   jobs:run         Super Admin, CompanyAdmin, Admin, Editor, Creator
--   jobs:manage      Super Admin, CompanyAdmin, Admin    (pause/resume, edit runs)
--   settings:app     Super Admin only — system scope, as 0009
-- GET /health is public (app.js publicPaths): the gate never sees it.
--
-- Only rows no role holds yet get these grants: a row registered on an older
-- install already holds its group's roles, and whatever the Access Matrix
-- changed on it stays. Insert-if-absent by name, as registration does: safe
-- to run again.

INSERT INTO "apis" (id, name, "apiGroup", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), v.name, v."group", false, true, '*', now(), now()
FROM (VALUES
  ('GET /', 'monitor:view'),
  ('GET /whoami', 'monitor:view'),
  ('GET /api/monitor/settings', 'monitor:view'),
  ('GET /api/monitor/host', 'monitor:view'),
  ('GET /api/monitor/services', 'monitor:view'),
  ('GET /api/monitor/services/:unit/logs', 'monitor:view'),
  ('GET /api/monitor/services/:unit/logs/live', 'monitor:view'),
  ('GET /api/monitor/services/:unit/doing', 'monitor:view'),
  ('GET /api/monitor/services/:unit/history', 'monitor:view'),
  ('GET /api/monitor/history', 'monitor:view'),
  ('GET /api/monitor/traffic', 'monitor:view'),
  ('POST /api/monitor/services/:unit/:action', 'monitor:control'),
  ('POST /api/monitor/services', 'monitor:manage'),
  ('PATCH /api/monitor/services/:unit', 'monitor:manage'),
  ('DELETE /api/monitor/services/:unit', 'monitor:manage'),
  ('GET /api/monitor/audit', 'monitor:audit'),
  ('GET /api/monitor/connections', 'backups:view'),
  ('GET /api/monitor/connections/servers', 'backups:view'),
  ('GET /api/monitor/connections/buckets', 'backups:view'),
  ('GET /api/monitor/connections/databases', 'backups:view'),
  ('POST /api/monitor/connections/:id/test', 'backups:view'),
  ('POST /api/monitor/connections', 'backups:manage'),
  ('PATCH /api/monitor/connections/:id', 'backups:manage'),
  ('DELETE /api/monitor/connections/:id', 'backups:manage'),
  ('GET /api/jobs', 'jobs:view'),
  ('GET /api/jobs/:id', 'jobs:view'),
  ('GET /api/jobs/:id/occurrences', 'jobs:view'),
  ('GET /api/jobs/active', 'jobs:view'),
  ('GET /api/jobs/run-contract', 'jobs:view'),
  ('GET /api/job-occurrences', 'jobs:view'),
  ('GET /api/job-occurrences/:id', 'jobs:view'),
  ('GET /api/actions', 'jobs:view'),
  ('POST /api/jobs/save', 'jobs:create'),
  ('POST /api/jobs/delete', 'jobs:create'),
  ('POST /api/jobs/:id/trigger', 'jobs:run'),
  ('POST /api/jobs/run', 'jobs:run'),
  ('POST /api/jobs/:id/pause', 'jobs:manage'),
  ('POST /api/jobs/:id/resume', 'jobs:manage'),
  ('POST /api/job-occurrences/save', 'jobs:manage'),
  ('POST /api/job-occurrences/delete', 'jobs:manage')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a.name = v.name);

WITH grants(role, "group") AS (VALUES
  ('Super Admin', 'monitor:view'), ('Super Admin', 'monitor:control'), ('Super Admin', 'monitor:manage'), ('Super Admin', 'monitor:audit'),
  ('CompanyAdmin', 'monitor:view'), ('CompanyAdmin', 'monitor:control'), ('CompanyAdmin', 'monitor:manage'), ('CompanyAdmin', 'monitor:audit'),
  ('Admin', 'monitor:view'), ('Admin', 'monitor:control'), ('Admin', 'monitor:manage'), ('Admin', 'monitor:audit'),
  ('Editor', 'monitor:view'), ('Editor', 'monitor:control'),
  ('Creator', 'monitor:view'),
  ('Viewer', 'monitor:view'),
  ('Super Admin', 'backups:view'), ('Super Admin', 'backups:manage'),
  ('CompanyAdmin', 'backups:view'), ('CompanyAdmin', 'backups:manage'),
  ('Admin', 'backups:view'), ('Admin', 'backups:manage'),
  ('Super Admin', 'jobs:view'), ('Super Admin', 'jobs:create'), ('Super Admin', 'jobs:run'), ('Super Admin', 'jobs:manage'),
  ('CompanyAdmin', 'jobs:view'), ('CompanyAdmin', 'jobs:create'), ('CompanyAdmin', 'jobs:run'), ('CompanyAdmin', 'jobs:manage'),
  ('Admin', 'jobs:view'), ('Admin', 'jobs:create'), ('Admin', 'jobs:run'), ('Admin', 'jobs:manage'),
  ('Editor', 'jobs:view'), ('Editor', 'jobs:create'), ('Editor', 'jobs:run'),
  ('Creator', 'jobs:view'), ('Creator', 'jobs:create'), ('Creator', 'jobs:run'),
  ('Viewer', 'jobs:view')
)
INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM grants g
JOIN "roles" r ON r.name = g.role
JOIN "apis" a ON a."apiGroup" = g."group" AND a.name ~ '^(GET|POST|PUT|PATCH|DELETE) /'
WHERE NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."apiId" = a.id);

-- The App settings routes: system scope, Super Admin alone (as 0009).
INSERT INTO "apis" (id, name, "apiGroup", "scope", "scopeLocked", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), v.name, v."group", 'system', true, false, true, '*', now(), now()
FROM (VALUES
  ('GET /api/app-settings', 'settings:app'),
  ('POST /api/app-settings/check', 'settings:app'),
  ('POST /api/app-settings', 'settings:app')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a.name = v.name);

INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "apis" a
WHERE a."apiGroup" = 'settings:app' AND r.name = 'Super Admin'
  AND NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);
