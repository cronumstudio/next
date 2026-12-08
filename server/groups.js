/**
 * The sidebar's projects and their groups (migration 13), as Tasks' groups of lists and Notes' of
 * notebooks: a group "Work" with its projects under it, another "Home" with its own.
 *
 * Groups are each person's, and so is where they keep each project: in which group and in what
 * order (`next_project_places`, one row per person and project). A project shared with someone
 * sits in one of their groups, or loose, whatever its owner did with it. A project with no row is
 * loose; the sidebar orders by `position`, then by name. Deleting a group leaves its projects loose.
 *
 * What changes here is only the person's own arrangement: they hear it on their other screens
 * (a live notice without a project), and nobody else does.
 */
import { all, get, run, tx } from './db.js';
import { badRequest, notFound, readJson, sendJson, idOrNull } from './http-utils.js';
import { requireUser } from './auth.js';
import { publish } from './events.js';
import { SEEN, NAME_MAX, PROJECT_COLORS, getProject } from './store.js';

/** How many groups one person may have: far more than a sidebar shows, so that nobody fills a table. */
export const GROUPS_MAX = 100;

/**
 * The most ids one `order` of placeProject may name: far more projects than one place of a sidebar
 * holds, and few enough that a request can't keep the server busy for everyone else.
 */
export const ORDER_MAX = 2000;

const now = () => new Date().toISOString();

function cleanGroupName(value) {
  if (typeof value !== 'string') throw badRequest('field_required', { field: 'name' });
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) throw badRequest('field_required', { field: 'name' });
  if (clean.length > NAME_MAX) throw badRequest('field_too_long', { field: 'name', max: NAME_MAX });
  return clean;
}

/** A group's colour: one of the projects' (PROJECT_COLORS), or null for the plain look. */
function cleanGroupColor(value) {
  if (value == null || value === '') return null;
  if (!PROJECT_COLORS.includes(value)) throw badRequest('field_invalid', { field: 'color', options: PROJECT_COLORS });
  return value;
}

/** One of the person's groups, or 404: someone else's is nobody's to them. */
function ownGroup(userId, id) {
  const group = get('SELECT * FROM next_groups WHERE id = ? AND user_id = ?', id, userId);
  if (!group) throw notFound('group_not_found');
  return group;
}

const serializeGroup = (g) => ({ id: g.id, name: g.name, color: g.color ?? null, position: g.position });

/**
 * What the sidebar draws: the person's groups in their order, and every open project they see
 * (active or paused, theirs and those shared with them) with where they keep it and how many paths
 * it has open. Two statements, whatever the number of projects.
 */
export function navOf(userId) {
  const groups = all('SELECT * FROM next_groups WHERE user_id = ? ORDER BY position, id', userId).map(serializeGroup);
  const projects = all(
    `SELECT p.id, p.name, p.icon, p.color, p.status, p.owner_id, p.last_activity_at,
       pl.group_id, pl.position,
       (SELECT COUNT(*) FROM branches b WHERE b.project_id = p.id AND b.status = 'open') AS open_paths,
       (SELECT COALESCE(NULLIF(u.display_name, ''), u.username) FROM users u WHERE u.id = p.owner_id) AS owner_name
     FROM next_projects p
     LEFT JOIN next_project_places pl ON pl.project_id = p.id AND pl.user_id = ?
     WHERE ${SEEN} AND p.status IN ('active', 'paused')
     ORDER BY p.id`, userId, userId, userId,
  ).map((p) => ({
    id: p.id,
    name: p.name,
    icon: p.icon ?? null,
    color: p.color ?? null,
    status: p.status,
    last_activity_at: p.last_activity_at,
    // A group that went is a project loose (ON DELETE SET NULL).
    group_id: p.group_id ?? null,
    position: p.position ?? null,
    open_paths: Number(p.open_paths) || 0,
    shared_with_me: p.owner_id !== userId,
    // Whose it is, for the sidebar's shared mark ("Shared · by {name}", `kit.side.sharedBy`), of one shared with them.
    ...(p.owner_id !== userId ? { owner_name: p.owner_name || null } : {}),
  }));
  return { groups, projects };
}

/** Map(project id → { id, name }) of the projects the user keeps in a group: one statement. */
export function groupNamesOf(userId) {
  return new Map(all(
    `SELECT pl.project_id, g.id, g.name FROM next_project_places pl JOIN next_groups g ON g.id = pl.group_id
     WHERE pl.user_id = ?`, userId,
  ).map((r) => [r.project_id, { id: r.id, name: r.name }]));
}

export function createGroup(userId, { name, color } = {}) {
  const clean = cleanGroupName(name);
  const tint = cleanGroupColor(color);
  const count = Number(get('SELECT COUNT(*) AS n FROM next_groups WHERE user_id = ?', userId).n);
  if (count >= GROUPS_MAX) throw badRequest('groups_too_many', { max: GROUPS_MAX });
  const position = Number(get('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM next_groups WHERE user_id = ?', userId).n);
  const { lastInsertRowid } = run(
    'INSERT INTO next_groups (user_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?)',
    userId, clean, tint, position, now(),
  );
  publish({ userId });
  return serializeGroup(get('SELECT * FROM next_groups WHERE id = ?', lastInsertRowid));
}

export function updateGroup(userId, id, { name, color } = {}) {
  const group = ownGroup(userId, id);
  const changes = {};
  if (name !== undefined) changes.name = cleanGroupName(name);
  if (color !== undefined) changes.color = cleanGroupColor(color);
  const columns = Object.keys(changes);
  if (columns.length) {
    run(`UPDATE next_groups SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(changes), group.id);
    publish({ userId });
  }
  return serializeGroup(get('SELECT * FROM next_groups WHERE id = ?', group.id));
}

/** The group goes; its projects stay, loose, and nothing of them changes. */
export function deleteGroup(userId, id) {
  const group = ownGroup(userId, id);
  tx(() => {
    run('UPDATE next_project_places SET group_id = NULL, position = NULL WHERE group_id = ?', group.id);
    run('DELETE FROM next_groups WHERE id = ?', group.id);
  });
  publish({ userId });
}

/** The person's groups in this order (dragged in the sidebar, or a place up or down): others' ids are ignored. */
export function orderGroups(userId, ids) {
  if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id))) throw badRequest('field_invalid', { field: 'ids' });
  const mine = new Set(all('SELECT id FROM next_groups WHERE user_id = ?', userId).map((g) => g.id));
  tx(() => {
    ids.filter((id) => mine.has(id)).forEach((id, i) => run('UPDATE next_groups SET position = ? WHERE id = ?', i, id));
  });
  publish({ userId });
}

/**
 * Where the person keeps a project they see: in one of their groups (`groupId`) or loose (null).
 * `order`, if given, is every project of that place in the order the sidebar is to show them, the
 * moved one among them: each gets its position there. Without it, the project goes last.
 */
export function placeProject(userId, projectId, { groupId = null, order = null } = {}) {
  getProject(userId, projectId, 'view');
  const group = groupId == null ? null : ownGroup(userId, groupId);
  if (order != null && (!Array.isArray(order) || order.length > ORDER_MAX || order.some((id) => !Number.isSafeInteger(id)))) {
    throw badRequest('field_invalid', { field: 'order' });
  }
  const put = (id, position) => run(
    `INSERT INTO next_project_places (user_id, project_id, group_id, position) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, project_id) DO UPDATE SET group_id = excluded.group_id, position = excluded.position`,
    userId, id, group?.id ?? null, position,
  );
  tx(() => {
    if (order) {
      // The projects they see, read once; each id counts the first time it comes, others' are left out.
      const visible = new Set(all(`SELECT p.id FROM next_projects p WHERE ${SEEN}`, userId, userId).map((p) => p.id));
      const ids = new Set(order.filter((id) => id === projectId || visible.has(id)));
      ids.add(projectId);
      [...ids].forEach((id, i) => put(id, i));
    } else {
      const last = get(
        `SELECT MAX(position) AS n FROM next_project_places WHERE user_id = ? AND group_id IS ?`, userId, group?.id ?? null,
      );
      put(projectId, last?.n == null ? null : Number(last.n) + 1);
    }
  });
  publish({ userId });
  return navOf(userId).projects.find((p) => p.id === projectId) ?? null;
}

/* ---------------------------------- routes --------------------------------- */

const pathId = (ctx) => {
  const id = idOrNull(ctx.params.id, 'id');
  if (!id) throw notFound();
  return id;
};

/** The sidebar's groups, at `/api/project-groups` (a name no other module has: suite-core CONVENTIONS.md §9). */
export function groupRoutes(api) {
  api.get('/api/project-groups', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, navOf(user.id));
  });
  api.post('/api/project-groups', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 201, createGroup(user.id, { name: body.name, color: body.color }));
  });
  api.post('/api/project-groups/order', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    orderGroups(user.id, body.ids);
    sendJson(ctx.res, 200, { ok: true });
  });
  api.patch('/api/project-groups/:id', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, updateGroup(user.id, pathId(ctx), { name: body.name, color: body.color }));
  });
  api.delete('/api/project-groups/:id', async (ctx) => {
    const user = requireUser(ctx);
    deleteGroup(user.id, pathId(ctx));
    sendJson(ctx.res, 200, { ok: true });
  });
  api.put('/api/projects/:id/place', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const groupId = body.group_id == null ? null : idOrNull(body.group_id, 'group_id');
    sendJson(ctx.res, 200, placeProject(user.id, pathId(ctx), { groupId, order: body.order ?? null }));
  });
}
