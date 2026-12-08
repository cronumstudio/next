import { requireUser } from './auth.js';
import {
  createRouter, readJson, sendJson, oneOf, isoDate, idOrNull, idParam, badRequest,
} from './http-utils.js';
import {
  listProjects, projectDetail, overview, createProject, updateProject, deleteProject,
  addEntry, updateEntry, deleteEntry, forkBranch, updateBranch, freeStepOf,
  serializeEntry, PROJECT_FILTERS,
} from './store.js';
import { searchNext } from './cards.js';
import { shareRoutes } from './project-sharing.js';
import { publicRoutes } from './public-page.js';
import { groupRoutes } from './groups.js';
import { suite } from './platform.js';

export const api = createRouter();

/**
 * Next's preferences in the one `users.prefs` (suite-core prefs.js): none of its own since "3 days
 * ago" over the dots went (the line has its row of dates, 0.63.0). Declared all the same, so the
 * suite serves GET and PATCH /api/me and what the browser sees of the account (publicUser with
 * has_password, auth_provider, prefs) with the shared keys (lang, lang_seen, tz), leaving the
 * other modules' keys of the row as they are.
 */
export const NEXT_PREFS = {
  defaults: {},
  normalize: () => ({}),
};

/*
 * Signing in and out (/api/auth/*), where someone is signed in, their plan,
 * their MCP tokens, the apps they connected, the admin's routes and the
 * account itself (GET and PATCH /api/me, with NEXT_PREFS) are the suite's:
 * createApp() in index.js registers them. A password sent to PATCH /api/me is
 * refused (use_me_password): POST /api/me/password is the one way to change it.
 */

/*
 * The live notice channel (GET /api/events) is the suite's: modules.live in
 * suite.config.js, and events.js publishes what changed.
 */

/* -------------------------------- projects ------------------------------- */

/** The board's `limit` (entries per project) and `days` (those of its latest days with steps too) of `ctx`. */
function boardTrim(ctx, limitDefault) {
  const asked = ctx.query.get('limit') ?? limitDefault;
  const limit = asked == null ? null : Number(asked);
  if (limit !== null && (!Number.isInteger(limit) || limit < 0 || limit > 100)) {
    throw badRequest('field_invalid', { field: 'limit' });
  }
  const days = Number(ctx.query.get('days') ?? 0);
  if (!Number.isInteger(days) || days < 0 || days > 366) throw badRequest('field_invalid', { field: 'days' });
  return { entriesLimit: limit, entriesDays: limit ? days : 0 };
}

api.get('/api/projects', async (ctx) => {
  const user = requireUser(ctx);
  const status = oneOf(ctx.query.get('status') || 'open', PROJECT_FILTERS, 'status', 'open');
  // Entries per project on the board. The app asks for 40, and those of the latest 60 days with
  // steps (up to store.js DAYS_ENTRIES_MAX), which fill a line's width; each one more is sent
  // for every project, and 500 of them made a board of hundreds of MB.
  sendJson(ctx.res, 200, listProjects(user.id, { status, ...boardTrim(ctx, 40) }));
});

api.post('/api/projects', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const p = createProject(user.id, {
    name: body.name,
    done: body.done,
    doneTitle: body.done_title,
    next: body.next,
    nextDetail: body.next_detail,
    nextSummary: body.next_summary,
    date: isoDate(body.date),
  });
  sendJson(ctx.res, 201, projectDetail(user.id, p.id));
});

// The sidebar's search: projects, branches and steps whose words have `q` (cards.js). Before
// `/api/projects/:id`, which would take "search" for an id: the router answers with the first match.
api.get('/api/projects/search', async (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, searchNext(user, ctx.query.get('q')));
});

api.get('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  // `limit` (and `days`): only its latest entries, as the board has it (the board asks for the
  // one project a live notice touched). Without it, the whole project, as always. `since`: only the
  // entries written or edited since then, with the ids of all (store.js projectDetail).
  const since = ctx.query.get('since');
  if (since != null && (since.length > 40 || Number.isNaN(Date.parse(since)))) throw badRequest('field_invalid', { field: 'since' });
  sendJson(ctx.res, 200, projectDetail(user.id, idParam(ctx), { ...boardTrim(ctx, null), since }));
});

api.patch('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const p = updateProject(user.id, idParam(ctx), {
    name: body.name, status: body.status, color: body.color, icon: body.icon,
  });
  // The project as it is now without its history: the live notice that follows brings what changed.
  sendJson(ctx.res, 200, projectDetail(user.id, p.id, { entriesLimit: 0 }));
});

api.delete('/api/projects/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx);
  deleteProject(user.id, id);
  // What a person deletes from the web goes in the audit log, as what an assistant does
  // goes there as mcp.tool: who, when, which project, from where; never its name. Sharing and the public
  // page are the kit's (sharing.js, public-page.js).
  suite.audit?.record({ action: 'project.delete', actor: user, req: ctx.req, targetType: 'project', targetId: id, meta: { module: 'next' } });
  sendJson(ctx.res, 200, { ok: true });
});

/* -------------------------------- entries -------------------------------- */

api.post('/api/projects/:id/entries', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const { entry, reactivated } = addEntry(user.id, idParam(ctx), {
    branchId: idOrNull(body.branch_id, 'branch_id'),
    done: body.done,
    doneTitle: body.done_title,
    next: body.next,
    nextDetail: body.next_detail,
    nextSummary: body.next_summary,
    date: isoDate(body.date),
    // The project's last step: it is closed with it.
    closeProject: body.close_project === true,
    // A branch's last step, what it achieved: it is done with it.
    closeBranch: body.close_branch === true,
  });
  sendJson(ctx.res, 201, { entry: serializeEntry(entry), reactivated });
});

api.patch('/api/entries/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const entry = updateEntry(user.id, idParam(ctx), {
    done: body.done,
    doneTitle: body.done_title,
    next: body.next,
    nextDetail: body.next_detail,
    nextSummary: body.next_summary,
    date: isoDate(body.date) ?? undefined,
  });
  sendJson(ctx.res, 200, serializeEntry(entry));
});

api.delete('/api/entries/:id', async (ctx) => {
  const user = requireUser(ctx);
  deleteEntry(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

/* -------------------------------- branches ------------------------------- */

api.post('/api/projects/:id/branches', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const { branch, entry } = forkBranch(user.id, idParam(ctx), {
    fromBranchId: idOrNull(body.from_branch_id, 'from_branch_id'),
    name: body.name,
    next: body.next,
    nextDetail: body.next_detail,
    nextSummary: body.next_summary,
    done: body.done,
    doneTitle: body.done_title,
  });
  sendJson(ctx.res, 201, { branch_id: branch.id, entry: serializeEntry(entry) });
});

api.patch('/api/branches/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const branch = updateBranch(user.id, idParam(ctx), {
    name: body.name, status: body.status, note: body.note,
  });
  sendJson(ctx.res, 200, {
    id: branch.id, name: branch.name, status: branch.status, close_note: branch.close_note ?? null,
  });
});

// Frees a step an assistant took and left: the session ended, or it is no longer on it.
api.delete('/api/branches/:id/working', async (ctx) => {
  const user = requireUser(ctx);
  freeStepOf(user.id, idParam(ctx));
  sendJson(ctx.res, 200, { ok: true });
});

/* -------------------------------- sharing -------------------------------- */

// Offering a project to someone, answering an offer, taking it back (project-sharing.js).
shareRoutes(api);
// A project's public page: a link anyone may open, read only (public-page.js).
publicRoutes(api);
// The sidebar's groups of projects, each person's own (groups.js).
groupRoutes(api);

/* -------------------------------- overview ------------------------------- */

api.get('/api/overview', async (ctx) => {
  const user = requireUser(ctx);
  // The overview's widest range is a year (state.js, RANGES); ten years
  // sent everything ever written, all at once.
  const days = Number(ctx.query.get('days') ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    throw badRequest('field_invalid', { field: 'days' });
  }
  const since = new Date(Date.now() - days * 86400000).toISOString();
  sendJson(ctx.res, 200, { since, days, projects: overview(user.id, since) });
});
