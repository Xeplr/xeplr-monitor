-- 0010_monitor_history.sql — the history behind the charts (routes/monitor.js):
-- a service's memory, CPU, spikes, log counts and requests over time; the
-- server's; and requests by address. Read-only, so granted with monitor:view
-- to everyone who may see the services. The names must match routes/monitor.js's
-- API map. Inserts are insert-if-absent, safe to run again.

INSERT INTO "apis" (id, name, "apiGroup", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), name, "group", false, true, '*', now(), now()
FROM (VALUES
  ('View service history', 'monitor:view'),
  ('View server history', 'monitor:view'),
  ('View service requests', 'monitor:view')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a."apiGroup" = v."group" AND a.name = v.name);

WITH grants(role) AS (VALUES ('Super Admin'), ('CompanyAdmin'), ('Admin'), ('Editor'), ('Creator'), ('Viewer'))
INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM grants g
JOIN "roles" r ON r.name = g.role
JOIN "apis" a ON a."apiGroup" = 'monitor:view' AND a.name IN ('View service history', 'View server history', 'View service requests')
WHERE NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);
