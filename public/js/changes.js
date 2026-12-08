/**
 * What a change made on this device does to what Next shows, before the server has it: a step
 * logged without signal is on its line at once, and stays there after a restart, until the server
 * takes it and its own answer is drawn instead.
 *
 * A change is the outbox's (suite/outbox.js): `{ id, method, path, body, ts, tempId }`, the request
 * as it will be sent. Each one is applied to the data of a view as the server would apply it
 * (server/store.js): a step logged moves its branch's tip and reactivates a paused or closed
 * project, `close_project` closes it and `close_branch` leaves its branch done (a chip on the
 * line), a branch abandoned or reopened changes its status and its note, a fork opens a branch
 * from the source's tip with the entry it was opened with. What is
 * made here gets a provisional id (`tmp-…`, the kit's tempId), and what is born with it is named
 * after it: a new project's main branch `<id>-b` and first entry `<id>-e`, a new branch's first
 * entry `<id>-e`. Applying a change twice changes nothing the second time: the views are worked out
 * again from the server's answer and the changes still waiting (state.js place), and a copy kept
 * on the device may already carry them.
 *
 * Ids are compared as text wherever a provisional one can turn up: the kit swaps a provisional id
 * in a waiting change for `String(realId)`.
 *
 * It imports nothing: test/offline.test.js runs it as it is.
 */

export const isTemp = (id) => typeof id === 'string' && id.startsWith('tmp-');
export const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/** What a new project is born with, and a new branch: named after its provisional id. */
export const mainBranchOf = (id) => `${id}-b`;
export const firstEntryOf = (id) => `${id}-e`;

/** Each write Next makes, by its method and route: what it is, and the id in its route. */
const ROUTES = [
  ['POST', /^\/api\/projects$/, 'create'],
  ['POST', /^\/api\/projects\/([^/?]+)\/entries$/, 'log'],
  ['POST', /^\/api\/projects\/([^/?]+)\/branches$/, 'fork'],
  ['PATCH', /^\/api\/projects\/([^/?]+)$/, 'project'],
  ['DELETE', /^\/api\/projects\/([^/?]+)$/, 'remove'],
  ['PATCH', /^\/api\/entries\/([^/?]+)$/, 'edit'],
  ['DELETE', /^\/api\/entries\/([^/?]+)$/, 'unlog'],
  ['PATCH', /^\/api\/branches\/([^/?]+)$/, 'branch'],
  ['DELETE', /^\/api\/branches\/([^/?]+)\/working$/, 'free'],
];

/** → `{ kind, id }` of a change, or null for a route Next doesn't know. */
export function kindOf(op) {
  for (const [method, pattern, kind] of ROUTES) {
    const found = op?.method === method ? String(op.path ?? '').match(pattern) : null;
    if (found) return { kind, id: found[1] ?? null };
  }
  return null;
}

/** The real id of what a creation made, from the server's answer (server/api.js). */
export const idOf = (answer) => answer?.branch_id ?? answer?.entry?.id ?? answer?.id;

/**
 * What a creation brings besides its own id, as [provisional, real] pairs: a project's main branch
 * and first entry, a branch's first entry.
 */
export function createdIds(op, answer) {
  const kind = kindOf(op)?.kind;
  if (!op?.tempId) return [];
  const pairs = [];
  if (kind === 'create') {
    pairs.push([mainBranchOf(op.tempId), answer?.branches?.find((b) => b.is_main)?.id]);
    pairs.push([firstEntryOf(op.tempId), answer?.entries?.[0]?.id]);
  } else if (kind === 'fork') {
    pairs.push([firstEntryOf(op.tempId), answer?.entry?.id]);
  }
  return pairs.filter(([, id]) => id != null);
}

/** `value` with every `from` in it (anywhere, as a whole value) turned into `to`. */
export function swapValue(value, from, to) {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((v) => swapValue(v, from, to));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swapValue(v, from, to)]));
  }
  return value;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A waiting change with a provisional id swapped, as the kit does it: a whole segment of its path, and in its body. */
export function swapInOp(op, from, to) {
  const segment = new RegExp(`/${escape(from)}(?=/|\\?|$)`, 'g');
  return { ...op, path: String(op.path).replace(segment, `/${to}`), body: swapValue(op.body, from, String(to)) };
}

/** The same with several pairs; the change itself when none is in it. */
export function swapAll(op, pairs) {
  let out = op;
  for (const [from, to] of pairs) out = swapInOp(out, from, to);
  return JSON.stringify(out) === JSON.stringify(op) ? op : out;
}

/**
 * The ids born with a creation, swapped in the changes still waiting in the outbox (stored, not
 * only in memory): the kit swaps the creation's own id, not these. → how many changed.
 */
export function swapQueued(local, pairs) {
  if (!pairs.length) return Promise.resolve(0);
  return local.rewrite('outbox', (op) => {
    const out = swapAll(op, pairs);
    return out === op ? undefined : out;
  });
}

/** A body as the server wants it: an id the kit swapped in as text (`"12"`) goes back to a number. */
export function forServer(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [
    k, k.endsWith('_id') && typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v,
  ]));
}

/* --------------------------------- the model --------------------------------- */

const text = (value) => String(value ?? '').trim();
const line = (value) => text(value).replace(/\s+/g, ' ');
/** Whether an entry is a step taken: something done. The lines (graph.js) and the public page ask the same. */
export const isStep = (e) => Boolean(text(e?.done) || text(e?.done_title));
const when = (op) => new Date(op.ts ?? Date.now()).toISOString();
const find = (list, id) => (list || []).find((x) => sameId(x.id, id)) || null;
const openOf = (project) => {
  const open = project.branches.filter((b) => b.status === 'open');
  return open.length === 1 ? open[0] : null;
};

/** Every copy of an entry in a project: in its entries, and as the tip of its branch. */
const copiesOf = (project, id) => [
  ...(project.entries || []).filter((e) => sameId(e.id, id)),
  ...project.branches.map((b) => b.tip).filter((tip) => tip && sameId(tip.id, id)),
];
const hasEntry = (project, id) => copiesOf(project, id).length > 0;

/** An entry as the server serializes it (store.js serializeEntry), marked as not sent yet. */
function entryOf(project, branch, id, body, at, extra = {}) {
  return {
    id,
    project_id: project.id,
    branch_id: branch.id,
    date: at,
    done_title: line(body.done_title),
    done: text(body.done),
    next: line(body.next),
    next_summary: line(body.next_summary),
    next_detail: text(body.next_detail),
    created_at: at,
    ...extra,
    pending: true,
  };
}

/** An entry put at the end of its branch: its tip, counted, and the project's latest activity. */
function addEntry(project, branch, entry) {
  project.entries = [...(project.entries || []), entry];
  Object.assign(branch, {
    tip: entry, last_at: entry.date, entries_count: (branch.entries_count || 0) + 1, working: null,
  });
  project.entries_count = (project.entries_count || 0) + 1;
  if (isStep(entry)) project.steps_count = (project.steps_count ?? 0) + 1;
  if (!project.last_activity_at || entry.date > project.last_activity_at) project.last_activity_at = entry.date;
}

/** A project made here (POST /api/projects), with its main branch and its first entry if it has one. */
export function newProject(op) {
  const body = op.body || {};
  const at = when(op);
  const project = {
    id: op.tempId,
    name: line(body.name),
    color: null,
    icon: null,
    status: 'active',
    created_at: at,
    last_activity_at: at,
    entries_count: 0,
    steps_count: 0,
    branches: [],
    entries: [],
    pending: true,
  };
  const main = {
    id: mainBranchOf(op.tempId), name: null, is_main: true, status: 'open', parent_id: null,
    fork_entry_id: null, close_note: null, created_at: at, closed_at: null, entries_count: 0,
    last_at: null, tip: null, working: null,
  };
  project.branches.push(main);
  if (text(body.done) || text(body.done_title) || line(body.next)) {
    addEntry(project, main, entryOf(project, main, firstEntryOf(op.tempId), body, at));
  }
  return project;
}

/** What each change does to its project (cloned: changed in place). → whether it changed anything. */
const APPLY = {
  log(project, op) {
    const body = op.body || {};
    const branch = body.branch_id != null ? find(project.branches, body.branch_id) : openOf(project);
    const id = op.tempId ?? `tmp-${op.id}`;
    const closing = body.close_branch === true;
    if (!branch || branch.status !== 'open' || hasEntry(project, id) || (closing && branch.is_main)) return false;
    // The step that closes a branch is what it achieved: there is nothing next.
    const at = when(op);
    addEntry(project, branch, entryOf(project, branch, id, closing ? { ...body, next: '' } : body, at));
    // Done, it stays where it ended as a chip, at once: also without signal.
    if (closing) Object.assign(branch, { status: 'done', close_note: null, closed_at: at, working: null });
    // Logging reactivates a paused or closed project; the last step closes it.
    if (body.close_project === true) project.status = 'closed';
    else project.status = 'active';
    return true;
  },

  fork(project, op) {
    const body = op.body || {};
    // A finished branch can be gone on from too (its card's "go on from here"): it stays finished.
    const source = body.from_branch_id != null ? find(project.branches, body.from_branch_id) : openOf(project);
    if (!source || !op.tempId || find(project.branches, op.tempId)) return false;
    const at = when(op);
    const branch = {
      id: op.tempId, name: line(body.name), is_main: false, status: 'open', parent_id: source.id,
      fork_entry_id: source.tip?.id ?? null, close_note: null, created_at: at, closed_at: null,
      entries_count: 0, last_at: null, tip: null, working: null, pending: true,
    };
    project.branches = [...project.branches, branch];
    addEntry(project, branch, entryOf(project, branch, firstEntryOf(op.tempId), body, at));
    project.status = 'active';
    return true;
  },

  edit(project, op, id) {
    const body = op.body || {};
    const copies = copiesOf(project, id);
    if (!copies.length) return false;
    // A bare day is placed at noon UTC, as the server does (http-utils.js isoDate).
    const day = body.date ? (/^\d{4}-\d{2}-\d{2}$/.test(body.date) ? `${body.date}T12:00:00.000Z` : body.date) : null;
    for (const e of copies) {
      if (body.done_title !== undefined) e.done_title = line(body.done_title);
      if (body.done !== undefined) e.done = text(body.done);
      if (body.next !== undefined) e.next = line(body.next);
      if (body.next_summary !== undefined) e.next_summary = line(body.next_summary);
      if (body.next_detail !== undefined) e.next_detail = text(body.next_detail);
      if (day) e.date = day;
      e.pending = true;
    }
    if (day) {
      for (const b of project.branches) if (b.tip && sameId(b.tip.id, id)) b.last_at = day;
      if (!project.last_activity_at || day > project.last_activity_at) project.last_activity_at = day;
    }
    return true;
  },

  unlog(project, op, id) {
    const [entry] = copiesOf(project, id);
    if (!entry) return false;
    project.entries = (project.entries || []).filter((e) => !sameId(e.id, id));
    project.entries_count = Math.max(0, (project.entries_count || 0) - 1);
    if (isStep(entry) && project.steps_count != null) project.steps_count = Math.max(0, project.steps_count - 1);
    const branch = find(project.branches, entry.branch_id);
    if (branch) {
      branch.entries_count = Math.max(0, (branch.entries_count || 0) - 1);
      if (sameId(branch.tip?.id, id)) {
        branch.tip = project.entries.filter((e) => sameId(e.branch_id, branch.id)).at(-1) ?? null;
        branch.last_at = branch.tip?.date ?? null;
      }
      // The only entry of a secondary branch: the branch goes, and what came out of it hangs from its parent.
      if (!branch.entries_count && !branch.is_main) {
        project.branches = project.branches.filter((b) => b !== branch);
        for (const b of project.branches) if (sameId(b.parent_id, branch.id)) b.parent_id = branch.parent_id;
      }
    }
    if (entry.date === project.last_activity_at) {
      const dates = project.entries.map((e) => e.date).sort();
      project.last_activity_at = dates.at(-1) ?? project.created_at;
    }
    return true;
  },

  project(project, op) {
    const body = op.body || {};
    if (body.name !== undefined) project.name = line(body.name);
    if (body.color !== undefined) project.color = body.color || null;
    if (body.icon !== undefined) project.icon = text(body.icon) || null;
    if (body.status !== undefined) project.status = body.status;
    return true;
  },

  branch(project, op, id) {
    const body = op.body || {};
    const branch = find(project.branches, id);
    if (!branch) return false;
    if (body.name !== undefined && !branch.is_main) branch.name = line(body.name);
    const note = body.note === undefined ? undefined : text(body.note) || null;
    if (['done', 'abandoned'].includes(body.status) && body.status !== branch.status && !branch.is_main) {
      // Done or abandoned, it stays where it ended as a chip, with what its note says.
      Object.assign(branch, { status: body.status, close_note: note ?? null, closed_at: when(op), working: null });
    } else if (body.status === 'open' && branch.status !== 'open') {
      // Reopened, it forgets its note and its pending step is its tip's again.
      Object.assign(branch, { status: 'open', close_note: null, closed_at: null });
    } else if (note !== undefined && branch.status !== 'open') {
      branch.close_note = note;
    }
    return true;
  },

  free(project, op, id) {
    const branch = find(project.branches, id);
    if (!branch?.working) return false;
    branch.working = null;
    return true;
  },
};

/** The project of a list a change touches: by its id, or by the branch or the entry it names. */
export function projectOf(projects, op) {
  const { kind, id } = kindOf(op) || {};
  if (['log', 'fork', 'project', 'remove'].includes(kind)) return projects.find((p) => sameId(p.id, id)) || null;
  if (kind === 'edit' || kind === 'unlog') return projects.find((p) => hasEntry(p, id)) || null;
  if (['branch', 'free'].includes(kind)) return projects.find((p) => find(p.branches, id)) || null;
  return null;
}

/** Applies one change to one project (changed in place). → whether it changed anything. */
export function applyToProject(project, op) {
  const { kind, id } = kindOf(op) || {};
  return Boolean(project && APPLY[kind]?.(project, op, id));
}

/** The statuses each filter of the board shows (server/store.js FILTERS). */
export const FILTER_STATUSES = {
  open: ['active', 'paused'],
  active: ['active'],
  paused: ['paused'],
  closed: ['closed'],
  all: ['active', 'paused', 'closed'],
};

/** The board's order: latest activity first, then the newest (one made here is newer than any). */
export const byActivity = (a, b) => {
  if (a.last_activity_at !== b.last_activity_at) return a.last_activity_at < b.last_activity_at ? 1 : -1;
  const rank = (p) => (isTemp(p.id) ? Infinity : Number(p.id) || 0);
  return rank(b) === rank(a) ? 0 : rank(b) > rank(a) ? 1 : -1;
};

/** A view kept as the text it came as, or as it is. */
const parse = (kept) => {
  if (typeof kept !== 'string') return kept ?? null;
  try { return JSON.parse(kept); } catch { return null; }
};

/**
 * A board (kept, or the one on screen) with the projects `fresh` (id → the project as the board has
 * it, or null if gone or no longer shared) fitted in, as a live notice brings them (state.js
 * refreshProjects) and as the copy of a hidden Next is kept (fresh.js): each one out, and back
 * where its activity puts it if the board's filter shows it. → the board, or null when the copy
 * is not a board (then it is left as it is).
 */
export function fitBoard(kept, filter, fresh) {
  const board = parse(kept);
  if (!Array.isArray(board)) return null;
  const statuses = FILTER_STATUSES[filter] || FILTER_STATUSES.open;
  const out = board.filter((p) => !fresh.has(p.id));
  for (const p of fresh.values()) if (p && statuses.includes(p.status)) out.push(p);
  return out.sort(byActivity);
}

/** A list of projects with the changes applied, filtered and sorted as the server would. → null if none touched it. */
function onList(projects, ops, statuses) {
  let list = projects;
  let changed = false;
  for (const op of ops) {
    const { kind } = kindOf(op) || {};
    if (kind === 'create') {
      if (!op.tempId || list.some((p) => sameId(p.id, op.tempId))) continue;
      list = [...list, newProject(op)];
      changed = true;
      continue;
    }
    const project = projectOf(list, op);
    if (!project) continue;
    if (kind === 'remove') {
      list = list.filter((p) => p !== project);
      changed = true;
    } else if (applyToProject(project, op)) {
      changed = true;
    }
  }
  if (!changed) return null;
  return list.filter((p) => statuses.includes(p.status)).sort(byActivity);
}

const clone = (data) => (typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data)));

/**
 * The data of a view with the changes still waiting applied, in their order: the board (a list of
 * projects, for its `filter`), the overview (`{ projects }`, open ones) or a project (`id`, the one
 * the route names: one made here is built from its creation). → `data` itself when no change
 * touches it, else a new copy (what is on screen is never changed under it).
 */
export function applyChanges(view, data, ops, { filter = 'open', id = null } = {}) {
  if (!ops?.length) return data;
  if (view === 'project') {
    const real = data && !data.notFound;
    let project = real ? clone(data) : null;
    let changed = false;
    for (const op of ops) {
      const { kind, id: target } = kindOf(op) || {};
      if (kind === 'create' && !project && sameId(op.tempId, id)) {
        project = newProject(op);
        changed = true;
      } else if (project && kind === 'remove' && sameId(target, project.id)) {
        return { notFound: true, id };
      } else if (project && projectOf([project], op) && applyToProject(project, op)) {
        changed = true;
      }
    }
    return changed ? project : data;
  }
  if (view === 'overview') {
    if (!Array.isArray(data?.projects)) return data;
    const projects = onList(clone(data.projects), ops, ['active', 'paused']);
    return projects ? { ...data, projects } : data;
  }
  if (!Array.isArray(data)) return data;
  return onList(clone(data), ops, FILTER_STATUSES[filter] || FILTER_STATUSES.open) ?? data;
}

/**
 * What a change was, for a toast when the server refused it: its kind (`offline.what.<kind>`) and
 * the name of the project it touched, found in `projects` (what is on screen) or in its own body.
 */
export function describe(op, projects = []) {
  const { kind } = kindOf(op) || {};
  const name = kind === 'create' ? line(op.body?.name) : projectOf(projects, op)?.name ?? '';
  return { kind: kind || 'change', name };
}

/* ------------------------- only what is new (since) ------------------------- */

/**
 * The `since` to ask a project with (GET /api/projects/:id?since=, server/store.js projectDetail):
 * the latest its entries here were written, as the server dated them. Null when it has none of the
 * server's: then it is asked whole.
 */
export function sinceOf(project) {
  let latest = null;
  for (const e of project?.entries || []) {
    if (Number.isInteger(e?.id) && typeof e.created_at === 'string' && (latest == null || e.created_at > latest)) latest = e.created_at;
  }
  return latest;
}

/**
 * A project as the server gives it with `since` (`entry_ids`, every entry the whole answer has, in
 * its order, and only those written or edited since in `entries`), with the others as `was` has them:
 * → the project as the whole answer is, or null when `was` lacks one of them (it is asked whole
 * then). An answer without `entry_ids` is whole already, and comes back as it is.
 */
export function mergeSince(was, part) {
  if (!part || !Array.isArray(part.entry_ids) || !Array.isArray(part.entries)) return part;
  const given = new Map(part.entries.map((e) => [e.id, e]));
  const had = new Map((Array.isArray(was?.entries) ? was.entries : []).map((e) => [e.id, e]));
  const entries = [];
  for (const id of part.entry_ids) {
    const e = given.get(id) ?? had.get(id);
    if (!e) return null;
    entries.push(e);
  }
  const { entry_ids: ids, ...whole } = part;
  return { ...whole, entries };
}
