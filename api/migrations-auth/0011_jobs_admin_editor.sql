-- 0011_jobs_admin_editor.sql — the backup jobs for Admin and Editor.
--
-- @xeplr/jobs' own migrations-auth grants its groups to Super Admin,
-- CompanyAdmin, Creator and Viewer only, so in this app Admin and Editor could
-- not open Jobs at all. Here:
--   Admin   jobs:view, jobs:create, jobs:run, jobs:manage   (as CompanyAdmin)
--   Editor  jobs:view, jobs:create, jobs:run                (as Creator: no pause/resume)
--
-- Granted by GROUP, so it reaches every row of the group: jobs' label rows
-- ('List jobs', …) and the `METHOD /path` rows the API registered from jobs'
-- catalog at startup (/api/jobs/…). A row registered later copies these grants
-- from its group. Insert-if-absent, safe to run again.

WITH grants(role, "group") AS (VALUES
  ('Admin', 'jobs:view'), ('Admin', 'jobs:create'), ('Admin', 'jobs:run'), ('Admin', 'jobs:manage'),
  ('Editor', 'jobs:view'), ('Editor', 'jobs:create'), ('Editor', 'jobs:run')
)
INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM grants g
JOIN "roles" r ON r.name = g.role
JOIN "apis" a ON a."apiGroup" = g."group"
WHERE NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);

-- The Jobs and Job Runs menus (both jobs:view).
INSERT INTO "menuRolesMapping" (id, "menuId", "roleId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), m.id, r.id, true, '*', now(), now()
FROM "roles" r JOIN "menus" m ON m."menuGroup" = 'jobs:view'
WHERE r.name IN ('Admin', 'Editor')
  AND NOT EXISTS (SELECT 1 FROM "menuRolesMapping" x WHERE x."roleId" = r.id AND x."menuId" = m.id);
