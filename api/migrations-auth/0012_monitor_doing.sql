-- 0012_monitor_doing.sql — "What it is doing" (routes/monitor.js
-- GET /services/:unit/doing): a service's busiest threads and the requests it
-- is still running. Read-only, so granted with monitor:view to everyone who may
-- see the services. The name must match routes/monitor.js's API map.
-- Insert-if-absent, safe to run again.

INSERT INTO "apis" (id, name, "apiGroup", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), name, "group", false, true, '*', now(), now()
FROM (VALUES
  ('See what a service is doing', 'monitor:view')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a."apiGroup" = v."group" AND a.name = v.name);

WITH grants(role) AS (VALUES ('Super Admin'), ('CompanyAdmin'), ('Admin'), ('Editor'), ('Creator'), ('Viewer'))
INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM grants g
JOIN "roles" r ON r.name = g.role
JOIN "apis" a ON a."apiGroup" = 'monitor:view' AND a.name = 'See what a service is doing'
WHERE NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);
