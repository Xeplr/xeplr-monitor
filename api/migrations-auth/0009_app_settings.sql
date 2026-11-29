-- 0009_app_settings.sql
-- THE APP'S OWN SETTINGS (settings menu → App settings): the install's env
-- file seen and changed after setup, then the app restarts into it
-- (routes/appSettings.js over @xeplr/setup settingsRouter; the page is
-- @xeplr/ui-setup's, mounted in ui/src/App.jsx).
--
-- SUPER ADMIN ONLY, deliberately: it changes the whole install (database
-- login, mail, data folder) for every company on it, so a company admin,
-- whose rights end at their own company, must never reach it. Marked scope
-- 'system' — the one kind of API that may be mapped to Super Admin alone.
--
--   settings:app — Super Admin only (system)
--     View app settings     GET  /api/app-settings
--     Check app settings    POST /api/app-settings/check
--     Save app settings     POST /api/app-settings
--
-- Insert-if-absent throughout: safe to run again.

INSERT INTO "apis" (id, name, "apiGroup", "scope", "scopeLocked", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), v.name, v."group", 'system', true, false, true, '*', now(), now()
FROM (VALUES
  ('View app settings', 'settings:app'),
  ('Check app settings', 'settings:app'),
  ('Save app settings', 'settings:app')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a.name = v.name AND a."apiGroup" = v."group");

INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "apis" a
WHERE a."apiGroup" = 'settings:app' AND r.name = 'Super Admin'
  AND NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);

-- The page, in the settings menu. The name is the KEY: it must match
-- ui/src/App.jsx settingsOverrides `key` EXACTLY ('App settings').
INSERT INTO "menus" (id, name, "menuGroup", "isPublic", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), 'App settings', 'settings:app', false, true, '*', now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "menus" WHERE name = 'App settings');

INSERT INTO "menuRolesMapping" (id, "roleId", "menuId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, m.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "menus" m
WHERE r.name = 'Super Admin' AND m.name = 'App settings'
  AND NOT EXISTS (SELECT 1 FROM "menuRolesMapping" x WHERE x."roleId" = r.id AND x."menuId" = m.id);
