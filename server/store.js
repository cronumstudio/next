/**
 * The domain: projects, branches and entries.
 *
 * Everything that changes data goes through here, whether the web asks or an
 * AI asks through the MCP. That way the rules (which branch is used by
 * default, what closing a branch does, when a project is reactivated) are the same
 * whichever way in, and the live notice to open screens comes from one place.
 */
import { all, get, run, tx } from './db.js';
import { inBatches } from './suite/db.js';
import { publicPageUrl } from './suite/public-page.js';
import { badRequest, notFound, forbidden, conflict, HttpError } from './http-utils.js';
import { publish, audienceOf } from './events.js';
import { entitlements } from './entitlements.js';
import { suite } from './platform.js';
import { ownership } from './ownership.js';
import { KIT_COLOR_NAMES } from './suite/web/palette.js';

/** Where a project's public page is (public-page.js): Next's address, which in a host is already its mount (…/next). */
export const publicUrl = (token) => publicPageUrl(suite.config.install.baseUrl, token);

export const PROJECT_STATUSES = ['active', 'paused', 'closed'];
export const BRANCH_STATUSES = ['open', 'done', 'abandoned'];

export const NAME_MAX = 120;
export const TEXT_MAX = 4000;
export const TITLE_MAX = 160;
/** The next step's summary: a sentence or two, not the detail. */
export const SUMMARY_MAX = 300;
/** Who has taken a step: an assistant's name ("Claude Code"), not a sentence. */
export const AGENT_MAX = 60;
/**
 * The colours a project can have, by name: each theme says what each one is
 * (--hue-<name> in styles.css), so the same project reads well in light and
 * dark. Without one, the interface picks it from the id. The kit's palette, the
 * same as in every module, but green (a branch that moves), and magenta, Next's
 * own from before it. Same list in util.js.
 */
export const PROJECT_COLORS = [...KIT_COLOR_NAMES.filter((name) => name !== 'green'), 'magenta'];
/** A project's icon is one emoji; some are several code points long (👩‍💻, 🇪🇸). */
const ICON_MAX = 16;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
/**
 * How long a taken step goes without news before it counts as quiet: a
 * working day. Whoever goes on working renews it each time they log a
 * milestone; a session that ended without logging or freeing it leaves it
 * quiet, and then the next one may take it without asking (saying so).
 */
export const WORKING_HOURS = 8;

const now = () => new Date().toISOString();

/* --------------------------------- access -------------------------------- */

/*
 * Who may do what with a project (project-sharing.js): its owner, everything; whoever accepted it
 * to edit, everything but deleting it, sharing it, closing it, renaming it, deleting its steps and
 * editing a step that isn't its branch's latest (updateEntry); whoever
 * accepted it to view, reading it. Anyone else, and whoever has only been offered it, doesn't see
 * it: 404, as for a project nobody has. The plan's cap and what a plan keeps (requireRoom, sweep)
 * are always the owner's.
 *
 * What is the owner's alone is the suite's rule (ownership.js): what someone shares stays theirs,
 * and whoever edits it doesn't destroy it. A step is deleted by the owner or by whoever logged it
 * (`logged_by`, as in Tasks and Projects), but one with no author
 * (logged before migration 12) or that would take its branch with it is the owner's alone; closing
 * the project is a deletion put off on a plan with retention (sweep), so only the owner closes it.
 * Both answer 403 `not_yours`, with the owner's name. Pausing it, closing or abandoning a branch (a chip that stays on the line, never swept)
 * and reopening are an editor's too.
 */

/** The projects someone sees, as `p`: theirs, and those they accepted. Two `?`: their id, twice. */
export const SEEN = '(p.owner_id = ? OR p.id IN (SELECT project_id FROM next_project_shares WHERE user_id = ? AND accepted = 1))';

/** What someone may do with a project: 'owner', 'edit' or 'view'; null when it isn't theirs to see. */
export function roleIn(userId, project) {
  if (!project) return null;
  if (project.owner_id === userId) return 'owner';
  return get('SELECT permission FROM next_project_shares WHERE project_id = ? AND user_id = ? AND accepted = 1',
    project.id, userId)?.permission ?? null;
}

const RANK = { view: 1, edit: 2, owner: 3 };

/** Whether the person may `need` the project ('view', 'edit' or 'owner'): 404 if they don't see it, 403 if they may less. */
function reach(userId, project, need, missing) {
  const role = roleIn(userId, project);
  if (!role) throw notFound(missing);
  if (RANK[role] < RANK[need]) throw forbidden(need === 'owner' ? 'project_owner_only' : 'project_read_only');
  return role;
}

/** A project, for what the person is about to do with it (`need`): to change it, by default. */
export function getProject(userId, id, need = 'edit') {
  const p = get('SELECT * FROM next_projects WHERE id = ?', id);
  reach(userId, p, need, 'project_not_found');
  return p;
}

function getBranch(userId, id, need = 'edit') {
  const b = get('SELECT * FROM branches WHERE id = ?', id);
  reach(userId, b && get('SELECT * FROM next_projects WHERE id = ?', b.project_id), need, 'branch_not_found');
  return b;
}

function getEntry(userId, id, need = 'edit') {
  const e = get('SELECT * FROM entries WHERE id = ?', id);
  reach(userId, e && get('SELECT * FROM next_projects WHERE id = ?', e.project_id), need, 'entry_not_found');
  return e;
}

/* -------------------------------- reading -------------------------------- */

/**
 * In Cronum Work, what Next's things are linked with in the other modules
 * (suite-core links.js; cards.js says how they look). On its own there are no
 * links and these do nothing.
 */
const linked = {
  /** A step logged (or unlogged): what is linked with it "done together" follows, in the same transaction. */
  done: (entry, isDone, userId) => {
    if (entry?.next) suite.links?.done('step', entry.id, isDone, { user: suite.accounts.byId(userId) });
  },
  changed: (type, id) => { if (id != null) suite.links?.changed(type, id); },
  /** The pending steps of a project's open branches, when the project itself changes (closed, reopened). */
  tips: (projectId) => {
    const tips = tipsOf(openBranchesOf(projectId).map((b) => b.id));
    for (const tip of tips.values()) linked.changed('step', tip.id);
  },
  /**
   * A project about to go (deleted, or swept): what its links point at, read while it is there.
   * Called once it has gone, they hear that the project, its branches and their pending steps
   * are no more.
   */
  going: (projectId) => {
    if (!suite.links) return () => {};
    const branches = branchesOf(projectId).map((b) => b.id);
    const tips = [...tipsOf(branches).values()].map((e) => e.id);
    return () => {
      linked.changed('project', projectId);
      for (const id of branches) linked.changed('branch', id);
      for (const id of tips) linked.changed('step', id);
    };
  },
};

/** The tip of a branch: its most recent entry. */
export const tipOf = (branchId) => get(
  'SELECT * FROM entries WHERE branch_id = ? ORDER BY date DESC, id DESC LIMIT 1', branchId,
);

/** The names of some accounts, by id: one statement per 500, none for none. → Map<id, name>. */
export function namesOf(ids) {
  return new Map(inBatches(ids.filter(Number.isInteger), (marks, batch) => all(
    `SELECT id, display_name, username FROM users WHERE id IN (${marks})`, ...batch,
  )).map((u) => [u.id, u.display_name || u.username]));
}

/**
 * The tips of several branches at once, by branch id: one statement per 500
 * branches instead of one per branch. A branch with no entries has none.
 * @returns {Map<number, object>}
 */
export function tipsOf(branchIds) {
  const rows = inBatches(branchIds, (marks, batch) => all(
    `SELECT e.* FROM branches b JOIN entries e ON e.id = (
       SELECT t.id FROM entries t WHERE t.branch_id = b.id ORDER BY t.date DESC, t.id DESC LIMIT 1)
     WHERE b.id IN (${marks})`, ...batch,
  ));
  return new Map(rows.map((e) => [e.branch_id, e]));
}

/**
 * What makes an entry a step taken: something done. The entry a
 * branch is opened with, carrying only its pending step, is no progress.
 * idx_entries_steps (migration 8) is a partial index on these same words:
 * SQLite only uses it when a query says them as they are written there, and
 * then counting steps reads the index alone instead of every entry's texts.
 */
export const IS_STEP = (e = '') => `(trim(${e}done) <> '' OR trim(${e}done_title) <> '')`;

export const branchesOf = (projectId) => all(
  'SELECT * FROM branches WHERE project_id = ? ORDER BY is_main DESC, created_at, id', projectId,
);

export const openBranchesOf = (projectId) =>
  branchesOf(projectId).filter((b) => b.status === 'open');

/**
 * Who is working on a branch's next step and since when (the last news:
 * taking it or logging a milestone and going on), or null. After
 * WORKING_HOURS without news it is `quiet`: it doesn't vanish, so nobody loses
 * track of it in silence, but it no longer holds the step. Decided here, for
 * the board and the MCP alike.
 * @returns {{by: string, since: string, quiet: boolean}|null}
 */
export function workingOn(branch) {
  if (!branch?.working_by || !branch.working_since || branch.status !== 'open') return null;
  const quiet = Date.now() - Date.parse(branch.working_since) > WORKING_HOURS * 3600 * 1000;
  return { by: branch.working_by, since: branch.working_since, quiet };
}

/** Frees a branch's step: whatever was taken refers to a step that is no longer pending. */
const freeStep = (branchId) => run(
  'UPDATE branches SET working_by = NULL, working_since = NULL WHERE id = ?', branchId,
);

/**
 * After a step is logged on a branch, its new next step is taken by whoever
 * goes on with it (`who`, with the time renewed) or free if nobody does.
 */
const handOn = (branchId, who, at) => (who
  ? run('UPDATE branches SET working_by = ?, working_since = ? WHERE id = ?', who, at, branchId)
  : freeStep(branchId));

function cleanAgent(value, { required = false } = {}) {
  const who = cleanText(value, 'agent', { required }).replace(/\s+/g, ' ');
  if (who.length > AGENT_MAX) throw badRequest('field_too_long', { field: 'agent', max: AGENT_MAX });
  return who;
}

/* ----------------------------- serialization ----------------------------- */

export const serializeEntry = (e) => ({
  id: e.id,
  project_id: e.project_id,
  branch_id: e.branch_id,
  date: e.date,
  done_title: e.done_title ?? '',
  done: e.done,
  next: e.next,
  next_summary: e.next_summary ?? '',
  next_detail: e.next_detail ?? '',
  created_at: e.created_at,
  // The account it was logged from (migration 12; null before it): the MCP's answers mark what
  // someone else wrote (mcp-tools.js othersIn), and the page offers its author to delete it.
  logged_by: e.logged_by ?? null,
});

/** An entry with the account it was logged from, as every entry now says it (serializeEntry). */
const withAuthor = serializeEntry;

/** The most entries `entriesDays` brings of one project: a project of many steps a day keeps the board light. */
export const DAYS_ENTRIES_MAX = 300;

/**
 * Projects with their branches and entries, ready to draw.
 *
 * `entriesLimit` trims the entries to the N most recent of each project (the
 * board needs no more), but the tips of open branches always come along: a
 * branch stalled for months is exactly the one worth seeing. `entriesDays`
 * adds those of its latest N days with steps (up to DAYS_ENTRIES_MAX): a
 * project's 40 latest, made in two busy days, stood in a few columns, and its
 * line opened short until the rest came. `since` trims by date, for the overview. `authors`: each
 * entry says the account it was logged from (`logged_by`), for the MCP's answers alone (withAuthor).
 */
function hydrate(projects, { entriesLimit = null, entriesDays = 0, since = null, viewer = null, authors = false } = {}) {
  if (!projects.length) return [];
  const serialize = authors ? withAuthor : serializeEntry;
  const ids = projects.map((p) => p.id);
  const marks = ids.map(() => '?').join(',');
  const shared = viewer == null ? null : sharingOf(projects, viewer);

  const branches = all(
    `SELECT b.*,
       (SELECT COUNT(*) FROM entries e WHERE e.branch_id = b.id) AS entries_count,
       (SELECT id FROM entries e WHERE e.branch_id = b.id
        ORDER BY e.date DESC, e.id DESC LIMIT 1) AS tip_id
     FROM branches b WHERE b.project_id IN (${marks})
     ORDER BY b.is_main DESC, b.created_at, b.id`, ...ids,
  );

  let entries;
  if (entriesLimit === 0) entries = [];
  else if (entriesLimit) {
    // The N most recent of each project are ranked on the index alone (project_id,
    // date and the id), and only those are read whole: ranking the whole rows sorted
    // every entry's texts, 12,000 of them on a board of 40 projects, to keep 1,600.
    // Days by the date's first ten characters, the server's (UTC): a day or two off from the
    // person's, which the days asked for leave room for.
    entries = all(
      `SELECT e.* FROM entries e JOIN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY date DESC, id DESC) AS rn,
             DENSE_RANK() OVER (PARTITION BY project_id ORDER BY substr(date, 1, 10) DESC) AS day
           FROM entries WHERE project_id IN (${marks})
         ) WHERE rn <= ? OR (day <= ? AND rn <= ?)
       ) recent ON recent.id = e.id`, ...ids, entriesLimit, entriesDays, DAYS_ENTRIES_MAX,
    );
  } else if (since) {
    entries = all(
      `SELECT * FROM entries WHERE project_id IN (${marks}) AND date >= ?`, ...ids, since,
    );
  } else {
    entries = all(`SELECT * FROM entries WHERE project_id IN (${marks})`, ...ids);
  }

  // Tips and fork points left out by the trim: without them nobody would
  // know the next step or where a branch comes from. Every branch keeps its
  // tip, but only an open one's goes on the line: a done or abandoned
  // branch's last step, alone without the steps before it, was a loose stub
  // at the start of the board's lines.
  const present = new Set(entries.map((e) => e.id));
  const missing = new Set();
  const drawn = new Set();
  for (const b of branches) {
    if (b.tip_id && !present.has(b.tip_id)) {
      missing.add(b.tip_id);
      if (b.status === 'open') drawn.add(b.tip_id);
    }
    if (since && b.fork_entry_id && !present.has(b.fork_entry_id)) {
      missing.add(b.fork_entry_id);
      drawn.add(b.fork_entry_id);
    }
  }
  let extra = [];
  if (missing.size) {
    const wanted = [...missing];
    extra = all(`SELECT * FROM entries WHERE id IN (${wanted.map(() => '?').join(',')})`, ...wanted);
    entries.push(...extra.filter((e) => drawn.has(e.id)));
  }

  const byId = new Map([...extra, ...entries].map((e) => [e.id, e]));
  // Entries and steps taken (IS_STEP) of each project, both counted on indexes
  // (idx_entries_project, idx_entries_steps) without reading a single text.
  const counts = new Map(all(
    `SELECT p.id AS project_id,
       (SELECT COUNT(*) FROM entries e WHERE e.project_id = p.id) AS n,
       (SELECT COUNT(*) FROM entries e WHERE e.project_id = p.id AND ${IS_STEP('e.')}) AS steps
     FROM next_projects p WHERE p.id IN (${marks})`, ...ids,
  ).map((r) => [r.project_id, r]));

  // Each project's branches and entries, sorted out once: filtering the whole
  // lot again for every project grew with projects × entries and held the
  // server for seconds on a big board.
  const group = (rows) => {
    const by = new Map();
    for (const row of rows) {
      if (!by.has(row.project_id)) by.set(row.project_id, []);
      by.get(row.project_id).push(row);
    }
    return by;
  };
  const branchesOf = group(branches);
  const entriesOf = group(entries);

  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color ?? null,
    icon: p.icon ?? null,
    status: p.status,
    created_at: p.created_at,
    last_activity_at: p.last_activity_at,
    entries_count: counts.get(p.id)?.n || 0,
    steps_count: counts.get(p.id)?.steps || 0,
    ...(shared ? shared(p) : {}),
    branches: (branchesOf.get(p.id) || []).map((b) => {
      const tip = b.tip_id ? byId.get(b.tip_id) : null;
      return {
        id: b.id,
        name: b.name,
        is_main: Boolean(b.is_main),
        status: b.status,
        parent_id: b.parent_id,
        fork_entry_id: b.fork_entry_id,
        close_note: b.close_note ?? null,
        created_at: b.created_at,
        closed_at: b.closed_at,
        entries_count: b.entries_count,
        last_at: tip?.date || null,
        tip: tip ? serialize(tip) : null,
        working: workingOn(b),
      };
    }),
    entries: (entriesOf.get(p.id) || [])
      .sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1))
      .map(serialize),
  }));
}

/**
 * What the board says of each project's sharing, for `viewer`: `role` ('owner', 'edit',
 * 'view'); of one shared with them, `owner`, whose it is, by name; of their own, `shared`,
 * how many it is offered to, accepted or not (an account waiting by its address counts once),
 * and `public_url`, its public page's link while it is on (public-page.js). Read for every project at once.
 */
function sharingOf(projects, viewer) {
  const theirs = projects.filter((p) => p.owner_id !== viewer).map((p) => p.id);
  const roles = new Map(inBatches(theirs, (marks, batch) => all(
    `SELECT project_id, permission FROM next_project_shares WHERE user_id = ? AND accepted = 1 AND project_id IN (${marks})`,
    viewer, ...batch,
  )).map((r) => [r.project_id, r.permission]));
  const mine = projects.filter((p) => p.owner_id === viewer).map((p) => p.id);
  const offered = new Map(inBatches(mine, (marks, batch) => all(
    `SELECT project_id, COUNT(*) AS n FROM (
       SELECT s.project_id FROM next_project_shares s JOIN users u ON u.id = s.user_id
         WHERE s.project_id IN (${marks}) AND (s.accepted = 1 OR s.by_id = 1 OR NOT EXISTS (
           SELECT 1 FROM next_address_offers o WHERE o.project_id = s.project_id AND o.email = u.email COLLATE NOCASE))
       UNION ALL SELECT project_id FROM next_address_offers WHERE project_id IN (${marks})
     ) GROUP BY project_id`, ...batch, ...batch,
  )).map((r) => [r.project_id, r.n]));
  const owners = new Map();
  const ownerOf = (id) => {
    if (!owners.has(id)) {
      const u = get('SELECT id, display_name, username FROM users WHERE id = ?', id);
      owners.set(id, u ? { id: u.id, name: u.display_name || u.username } : null);
    }
    return owners.get(id);
  };
  return (p) => (p.owner_id === viewer
    ? { role: 'owner', shared: offered.get(p.id) || 0, public_url: publicUrl(p.public_token) }
    : { role: roles.get(p.id) || 'view', owner: ownerOf(p.owner_id) });
}

/** Which statuses each board filter includes. */
const FILTERS = {
  open: ['active', 'paused'],
  active: ['active'],
  paused: ['paused'],
  closed: ['closed'],
  all: PROJECT_STATUSES,
};
export const PROJECT_FILTERS = Object.keys(FILTERS);

/** `authors`: each entry with the account it was logged from (the MCP's answers; withAuthor). */
export function listProjects(userId, { status = 'open', entriesLimit = 40, entriesDays = 0, authors = false } = {}) {
  const statuses = FILTERS[status] || FILTERS.open;
  const projects = all(
    `SELECT * FROM next_projects p WHERE ${SEEN} AND status IN (${statuses.map(() => '?').join(',')})
     ORDER BY last_activity_at DESC, id DESC`, userId, userId, ...statuses,
  );
  return hydrate(projects, { entriesLimit, entriesDays, viewer: userId, authors });
}

/**
 * How far before `since` an entry still comes whole: what a page has was read a moment after its
 * latest entry was written, and a clock put back a little must not leave an edit out. More is only
 * a few entries sent again.
 */
export const SINCE_MARGIN_MS = 60_000;

/**
 * A project with its branches and entries: all of them, or its latest as on the board (`entriesLimit`,
 * `entriesDays`). With `since` (a date: the latest an entry the page has of it was written), the same
 * answer, but its `entries` only those written or edited since then (SINCE_MARGIN_MS before), and
 * `entry_ids`, the ids of every entry the whole answer has, in its order: the page keeps the others as
 * it has them, and asks again without `since` for one it doesn't have (public/js/changes.js
 * mergeSince). A live notice on a busy project asked for its 300 latest entries, texts and all, to add one.
 */
export function projectDetail(userId, id, { entriesLimit = null, entriesDays = 0, since = null } = {}) {
  const project = hydrate([getProject(userId, id, 'view')], { entriesLimit, entriesDays, viewer: userId })[0];
  if (since == null) return project;
  const from = new Date(Date.parse(since) - SINCE_MARGIN_MS).toISOString();
  const changed = new Set(all(
    'SELECT id FROM entries WHERE project_id = ? AND (created_at >= ? OR updated_at >= ?)', project.id, from, from,
  ).map((e) => e.id));
  return {
    ...project,
    entries: project.entries.filter((e) => changed.has(e.id)),
    entry_ids: project.entries.map((e) => e.id),
  };
}

/**
 * A page of a project's history, most recent first (project_history): the
 * project with its branches and their tips, as the board has them, `limit`
 * entries from `offset`, of one branch only with `branchId`, and how many there
 * are in all. Only the page is read: the whole history, texts and all, was
 * loaded to show ten. `firsts` is the entry each branch opens with. The entries and the tips say
 * the account each was logged from, and `ownerId` is the project's owner, whose the entries without
 * one are: the answer marks what someone else wrote.
 * @returns {{project: object, ownerId: number, total: number, entries: object[], firsts: Map<number, number>}}
 */
export function historyPage(userId, projectId, { branchId = null, limit = 10, offset = 0 } = {}) {
  const row = getProject(userId, projectId, 'view');
  const [project] = hydrate([row], { entriesLimit: 0, authors: true });
  // A branch's own, by its index: with the project's too, SQLite walked the project's
  // index looking for them, back to the start for a branch that ended long ago.
  if (branchId != null && !project.branches.some((b) => b.id === branchId)) throw badRequest('branch_not_in_project');
  const where = branchId == null ? 'project_id = ?' : 'branch_id = ?';
  const scope = [branchId ?? project.id];
  const total = Number(get(`SELECT COUNT(*) AS n FROM entries WHERE ${where}`, ...scope).n);
  const entries = total > offset
    ? all(`SELECT * FROM entries WHERE ${where} ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`, ...scope, limit, offset)
    : [];
  const firsts = new Map(all(
    `SELECT b.id, (SELECT e.id FROM entries e WHERE e.branch_id = b.id ORDER BY e.date, e.id LIMIT 1) AS first_id
     FROM branches b WHERE b.project_id = ?`, project.id,
  ).filter((r) => r.first_id != null).map((r) => [r.id, r.first_id]));
  return { project, ownerId: row.owner_id, total, entries: entries.map(withAuthor), firsts };
}

/** Open projects with what happened since `since`, for the overview. */
export function overview(userId, since) {
  const projects = all(
    `SELECT * FROM next_projects p WHERE ${SEEN} AND status IN ('active', 'paused')
     ORDER BY last_activity_at DESC, id DESC`, userId, userId,
  );
  return hydrate(projects, { since, viewer: userId });
}

/**
 * What a working session leaves behind, for an assistant about to close it
 * (session_review): the steps someone has taken and not logged nor freed, the
 * branches touched since `since` (a step logged, opened, done or abandoned),
 * each with what was logged on it meanwhile, and the projects closed meanwhile.
 * Nothing records which conversation did what: the time and the assistant's
 * name are what tell a session apart, and the assistant knows the rest.
 * @returns {{held: object[], touched: object[], closedProjects: object[]}}
 */
export function sessionActivity(userId, { since, projectId = null } = {}) {
  const only = projectId == null ? '' : ' AND p.id = ?';
  const scope = projectId == null ? [] : [projectId];

  const heldRows = all(
    `SELECT b.*, p.name AS project_name, p.status AS project_status FROM branches b
     JOIN next_projects p ON p.id = b.project_id
     WHERE ${SEEN} AND b.status = 'open' AND b.working_by IS NOT NULL${only}
     ORDER BY b.working_since DESC, b.id`, userId, userId, ...scope,
  );

  const touchedRows = all(
    `SELECT b.*, p.name AS project_name, p.status AS project_status FROM branches b
     JOIN next_projects p ON p.id = b.project_id
     WHERE ${SEEN}${only} AND (b.created_at >= ? OR b.closed_at >= ?
       OR EXISTS (SELECT 1 FROM entries e WHERE e.branch_id = b.id AND e.created_at >= ?))
     ORDER BY p.last_activity_at DESC, p.id, b.is_main DESC, b.created_at, b.id`,
    userId, userId, ...scope, since, since, since,
  );

  // Tips and what was logged meanwhile, for every branch at once: they were
  // two statements per branch.
  const tips = tipsOf([...heldRows, ...touchedRows].map((b) => b.id));
  const withProject = (b) => ({ ...b, working: workingOn(b), tip: tips.get(b.id) });
  const logged = new Map();
  const sinceRows = inBatches(touchedRows.map((b) => b.id), (marks, batch) => all(
    `SELECT * FROM entries WHERE branch_id IN (${marks}) AND created_at >= ?`, ...batch, since,
  ));
  sinceRows.sort((a, b) => (a.created_at === b.created_at ? a.id - b.id : a.created_at < b.created_at ? -1 : 1));
  for (const e of sinceRows) {
    if (!logged.has(e.branch_id)) logged.set(e.branch_id, []);
    logged.get(e.branch_id).push(e);
  }

  const held = heldRows.map(withProject);
  const touched = touchedRows.map((b) => ({
    ...withProject(b),
    opened: !b.is_main && b.created_at >= since,
    entries: logged.get(b.id) || [],
  }));

  const closedProjects = all(
    `SELECT * FROM next_projects p WHERE ${SEEN} AND p.status = 'closed' AND p.closed_at >= ?${only}
     ORDER BY p.closed_at`, userId, userId, since, ...scope,
  );
  return { held, touched, closedProjects };
}

/* ------------------------------- validation ------------------------------ */

function cleanText(value, field, { required = false } = {}) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw badRequest('field_invalid', { field });
  const clean = value.trim();
  if (required && !clean) throw badRequest('field_required', { field });
  if (clean.length > TEXT_MAX) throw badRequest('field_too_long', { field, max: TEXT_MAX });
  return clean;
}

function cleanName(value, field = 'name') {
  const clean = cleanText(value, field, { required: true }).replace(/\s+/g, ' ');
  if (clean.length > NAME_MAX) throw badRequest('field_too_long', { field, max: NAME_MAX });
  return clean;
}

/**
 * The next step is three things: a short title, which is what the card shows
 * and what invites you to get on with it ("Publish on GitHub"); an optional
 * summary, a sentence or two saying what it is about, which is the first
 * thing read when the step is opened; and an optional detail, as long as
 * needed, with how to do it (steps, commands, files, decisions). Title and
 * summary are single paragraphs; a summary or a detail without a title makes
 * no sense, because the card would have nothing to show.
 *
 * The title limit here is generous on purpose: entries from before the detail
 * existed carry the whole step in the title and must stay editable. Brevity
 * is asked for by the interface and enforced by the MCP.
 */
function nextStep(next, detail, summary, { required = false } = {}) {
  const title = cleanText(next, 'next', { required }).replace(/\s+/g, ' ');
  if (title.length > TITLE_MAX) throw badRequest('field_too_long', { field: 'next', max: TITLE_MAX });
  const tldr = cleanText(summary, 'next_summary').replace(/\s+/g, ' ');
  if (tldr.length > SUMMARY_MAX) {
    throw badRequest('field_too_long', { field: 'next_summary', max: SUMMARY_MAX });
  }
  const body = cleanText(detail, 'next_detail');
  if ((body || tldr) && !title) throw badRequest('field_required', { field: 'next' });
  return { next: title, summary: tldr, detail: body };
}

/**
 * What was done is two things too: a short title, which is what a dot of the
 * line shows ("Version 0.6.0 published"), and the text, as long as it needs.
 * Either may come alone. Entries from before the title existed have only the
 * text; the interface shows its beginning instead.
 */
function doneParts(done, doneTitle) {
  const text = cleanText(done, 'done');
  const title = cleanText(doneTitle, 'done_title').replace(/\s+/g, ' ');
  if (title.length > TITLE_MAX) {
    throw badRequest('field_too_long', { field: 'done_title', max: TITLE_MAX });
  }
  return { title, text };
}

function recomputeActivity(projectId) {
  run(
    `UPDATE next_projects SET last_activity_at = COALESCE(
       (SELECT MAX(date) FROM entries WHERE project_id = ?), created_at)
     WHERE id = ?`, projectId, projectId,
  );
}

/**
 * The branch a step goes to when none is given: the only open one. With
 * several open there is no guessing; logging on the wrong one would change the
 * next step of a path nobody touched.
 */
export function defaultBranch(projectId) {
  const open = openBranchesOf(projectId);
  if (open.length === 1) return open[0];
  throw new HttpError(400, 'branch_required', {
    branches: open.map((b) => ({ id: b.id, name: b.name, is_main: Boolean(b.is_main) })),
  });
}

/* -------------------------------- projects ------------------------------- */

/** What the plan's cap on projects counts (activeProjectsOf, usageAll). */
const IN_CAP = "status IN ('active', 'paused')";
/**
 * The plan's cap on projects (projects.max): one's own active and paused
 * ones. Closed projects don't count, so closing one makes room, and bringing
 * a closed one back —changing its status, logging on it or branching
 * in it— needs room like creating one does. No limit unless PLANS
 * sets one (entitlements.js).
 */
export const activeProjectsOf = (userId) => Number(get(
  `SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ? AND ${IN_CAP}`, userId,
).n);

function requireRoom(userId) {
  entitlements.require(get('SELECT * FROM users WHERE id = ?', userId), 'projects.max', {
    current: activeProjectsOf(userId),
  });
}

/**
 * What someone has in Next, for the Usage an instance admin sees of an account
 * (suite-core host.js, through createModule().usage). Plain counts, cheap
 * enough to run for every person on the page; an unknown id has nothing.
 *   · projects: the count the plan's cap measures, so it is activeProjectsOf
 *     itself: the admin shows it against projects.max, and any other number
 *     would put a person nearer or further from the cap than they are.
 *   · entries: the steps taken in the projects they own, whatever the
 *     project's status, counted as the board counts them (hydrate): something
 *     done. The entry a branch is opened with carries only its
 *     pending step and is no progress. Deleting is for good here (and the
 *     sweep's too), so there is nothing deleted to leave out.
 * Next keeps no files, so there is no files count.
 * active_at: the last time they created or changed something that leaves a
 * date: an entry written, a project created or closed, a branch done or
 * abandoned. Editing an entry or pausing a project leaves none, and is missed.
 * With `{ activity: false }` (suite-core 0.275.0: Settings › Plan and the admin's list, which show
 * no dates) active_at is null and its MAXes are not run.
 */
export function usageOf(userId, options) {
  // Whatever the host passes, a bad id is nobody, not an error on the admin's page.
  const id = Number(userId) || 0;
  const steps = get(`SELECT COUNT(*) AS n FROM ${STEPS_OF} WHERE p.owner_id = ? AND ${IS_STEP('e.')}`, id);
  // Each MAX on its own: a project with no entries, or with no branch closed,
  // must not leave the whole result NULL.
  const last = options?.activity === false ? { at: null } : get(
    `SELECT MAX(at) AS at FROM (${ACTIVITY.map(([at, from]) => `SELECT MAX(${at}) AS at FROM ${from} WHERE p.owner_id = ?`).join(' UNION ALL ')})`,
    ...ACTIVITY.map(() => id),
  );
  return usageAnswer(activeProjectsOf(id), steps.n, last.at);
}

/**
 * usageOf for many people at once, for the admin's list of every account
 * (suite-core usage.js, peaksOf, through createModule().usageAll): a Map from
 * each id as it was passed to what usageOf(id) answers, every id in it (an
 * unknown or bad one has nothing). Three statements per 500 people, each
 * grouped by owner, instead of three per person; the same words as usageOf
 * (IN_CAP, STEPS_OF and IS_STEP, ACTIVITY, usageAnswer), so both count alike. `options` as usageOf's.
 */
export function usageAll(userIds, options) {
  const keys = [...userIds];
  const idOf = (key) => Number(key) || 0;
  const byOwner = (query) => new Map(inBatches(keys.map(idOf), query).map((r) => [r.owner_id, r.v]));
  const projects = byOwner((marks, batch) => all(
    `SELECT owner_id, COUNT(*) AS v FROM next_projects WHERE owner_id IN (${marks}) AND ${IN_CAP} GROUP BY owner_id`, ...batch,
  ));
  const steps = byOwner((marks, batch) => all(
    `SELECT p.owner_id, COUNT(*) AS v FROM ${STEPS_OF} WHERE p.owner_id IN (${marks}) AND ${IS_STEP('e.')} GROUP BY p.owner_id`, ...batch,
  ));
  const last = options?.activity === false ? new Map() : byOwner((marks, batch) => all(
    `SELECT owner_id, MAX(at) AS v FROM (${ACTIVITY.map(([at, from]) => `SELECT p.owner_id AS owner_id, MAX(${at}) AS at FROM ${from}
       WHERE p.owner_id IN (${marks}) GROUP BY p.owner_id`).join(' UNION ALL ')}) GROUP BY owner_id`,
    ...ACTIVITY.flatMap(() => batch),
  ));
  return new Map(keys.map((key) => {
    const id = idOf(key);
    return [key, usageAnswer(projects.get(id) ?? 0, steps.get(id) ?? 0, last.get(id))];
  }));
}

/** The entries of the projects someone owns (p.owner_id), for counting their steps. */
const STEPS_OF = 'entries e JOIN next_projects p ON p.id = e.project_id';
/** Where someone's changes leave a date: [that date, FROM … whose owner is p.owner_id]. */
const ACTIVITY = [
  ['e.created_at', STEPS_OF],
  ['p.created_at', 'next_projects p'],
  ['p.closed_at', 'next_projects p'],
  ['b.closed_at', 'branches b JOIN next_projects p ON p.id = b.project_id'],
];
/** What usageOf and usageAll answer for one person. active_at as stored, not normalised. */
const usageAnswer = (projects, steps, at) => ({
  counts: [
    { id: 'projects', count: Number(projects), feature: 'projects.max' },
    { id: 'entries', count: Number(steps) },
  ],
  active_at: at || null,
});

/** Whoever brings a closed project back needs room for it in their plan. */
const reopening = (p) => { if (p.status === 'closed') requireRoom(p.owner_id); };

/**
 * Key to compare names ignoring case. SQLite's lower() won't do: it only knows
 * ASCII, and to it «Ñandú» and «ñandú» are different.
 */
const nameKey = (value) => String(value ?? '').normalize('NFC').toLocaleLowerCase('und');

export function findProjectByName(userId, name) {
  const wanted = nameKey(name);
  return all('SELECT * FROM next_projects WHERE owner_id = ?', userId)
    .find((p) => nameKey(p.name) === wanted) || null;
}

/**
 * Creates a project with its main branch and, if given, its first entry,
 * whose next step is taken by `workingBy` if someone goes on with it.
 */
export function createProject(userId, {
  name, done = '', doneTitle = '', next = '', nextDetail = '', nextSummary = '', date = null,
  workingBy = null,
} = {}) {
  const clean = cleanName(name);
  const existing = findProjectByName(userId, clean);
  if (existing) throw conflict('project_exists', { id: existing.id });
  requireRoom(userId);

  const did = doneParts(done, doneTitle);
  const step = nextStep(next, nextDetail, nextSummary);
  const who = cleanAgent(workingBy);
  const at = now();

  const id = tx(() => {
    const { lastInsertRowid: projectId } = run(
      `INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at)
       VALUES (?, ?, 'active', ?, ?)`, userId, clean, at, at,
    );
    const { lastInsertRowid: branchId } = run(
      `INSERT INTO branches (project_id, name, is_main, status, created_at)
       VALUES (?, NULL, 1, 'open', ?)`, projectId, at,
    );
    if (did.text || did.title || step.next) {
      run(
        `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary,
           next_detail, created_at, logged_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId, branchId, date || at, did.text, did.title, step.next, step.summary, step.detail, at, userId,
      );
      handOn(branchId, who, at);
      recomputeActivity(projectId);
    }
    return projectId;
  });
  publish({ userId, projectId: id });
  return get('SELECT * FROM next_projects WHERE id = ?', id);
}

/** A project's colour: one of PROJECT_COLORS, or null to let the interface choose. */
function cleanColor(value) {
  if (value == null || value === '') return null;
  if (!PROJECT_COLORS.includes(value)) {
    throw badRequest('field_invalid', { field: 'color', options: PROJECT_COLORS });
  }
  return value;
}

/** A project's icon: a single emoji (one grapheme, no letters or digits), or null. */
function cleanIcon(value) {
  if (value == null) return null;
  if (typeof value !== 'string') throw badRequest('field_invalid', { field: 'icon' });
  const icon = value.trim();
  if (!icon) return null;
  const one = [...graphemes.segment(icon)].length === 1;
  if (!one || icon.length > ICON_MAX || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(icon)) {
    throw badRequest('field_invalid', { field: 'icon' });
  }
  return icon;
}

export function updateProject(userId, id, {
  name, status, color, icon,
} = {}) {
  // Its name, colour and icon are its owner's, as a list's and a notebook's are:
  // whoever edits it may change its status, not what it is called.
  const own = name !== undefined || color !== undefined || icon !== undefined;
  const p = getProject(userId, id, own ? 'owner' : 'edit');
  // Everything is checked before anything is written: a change is saved whole or not at all.
  const changes = {};
  if (name !== undefined) {
    changes.name = cleanName(name);
    // Names don't repeat among the owner's projects. Only the owner gets here, so the id the
    // conflict carries is of a project they see.
    const existing = findProjectByName(p.owner_id, changes.name);
    if (existing && existing.id !== p.id) throw conflict('project_exists', { id: existing.id });
  }
  if (status !== undefined) {
    if (!PROJECT_STATUSES.includes(status)) {
      throw badRequest('field_invalid', { field: 'status', options: PROJECT_STATUSES });
    }
    changes.status = status;
    if (status !== p.status) {
      // Closed, a plan with retention deletes it in time (sweep): the owner's alone.
      if (status === 'closed') ownership.requireOwner(userId, p.owner_id, { action: 'close' });
      if (status !== 'closed') reopening(p);
      changes.closed_at = status === 'closed' ? now() : null;
    }
  }
  if (color !== undefined) changes.color = cleanColor(color);
  if (icon !== undefined) changes.icon = cleanIcon(icon);
  const columns = Object.keys(changes);
  if (columns.length) {
    run(`UPDATE next_projects SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
      ...Object.values(changes), p.id);
    linked.changed('project', p.id);
    if (changes.status !== undefined && changes.status !== p.status) linked.tips(p.id);
  }
  publish({ userId, projectId: p.id });
  return get('SELECT * FROM next_projects WHERE id = ?', p.id);
}

export function deleteProject(userId, id) {
  const p = getProject(userId, id, 'owner');
  // Whoever had it hears that it went: afterwards its shares are gone with it.
  const audience = audienceOf(p.id);
  const used = all('SELECT user_id FROM next_project_shares WHERE project_id = ? AND accepted = 1', p.id)
    .map((r) => r.user_id);
  // Whoever was only invited isn't in that audience: told apart, with no project named, which is how
  // their invitations are asked for again, so the card of one that is gone leaves their board.
  const invited = all('SELECT user_id FROM next_project_shares WHERE project_id = ? AND accepted = 0', p.id)
    .map((r) => r.user_id);
  const gone = linked.going(p.id);
  run('DELETE FROM next_projects WHERE id = ?', p.id);
  gone();
  publish({ userId, projectId: p.id, audience });
  for (const id of invited) publish({ userId: id });
  // And whoever had accepted it is told, by push and email, with no copy offered (ownership.js).
  // It never throws, and the deletion doesn't wait for it.
  if (used.length) {
    ownership.tellGone({ kind: 'plan', name: p.name, icon: p.icon || null, actorId: userId, audience: used })
      .catch(() => {});
  }
}

/**
 * A name for a project that comes to `ownerId`, free among theirs: the same, or with " (2)" after it.
 * A project handed over takes one (handOverSharedProjects), and so does the sample project (sample-data.js).
 */
export function freeName(ownerId, name) {
  const taken = new Set(all('SELECT name FROM next_projects WHERE owner_id = ?', ownerId).map((p) => nameKey(p.name)));
  if (!taken.has(nameKey(name))) return name;
  for (let n = 2; ; n += 1) {
    const tail = ` (${n})`;
    const candidate = `${String(name).slice(0, NAME_MAX - tail.length).trimEnd()}${tail}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

/**
 * Someone leaves: their account is deleted, or they erase their data (suite-core accounts.remove
 * and portability.erase, before their rows go). Each project of theirs that someone accepted
 * passes, whole (branches, steps, who has a step, the other people's shares), to whoever the
 * suite picks (pickHeir: an editor before a viewer, the longest in it first): the people using
 * it keep it. The heir's share goes, and the offer by address that waited for them; with a name
 * the heir already has, it gets " (2)". Its public page goes off: it would show the heir's name
 * to anyone, which they never chose (they may turn it on again). The heir's plan counts it from
 * now on (its cap; what it keeps counts from `owner_since`, sweep). The other offers by address
 * still wait, and the heir sees their addresses masked (project-sharing.js). A project nobody
 * accepted goes with its owner. The hand-over itself is the suite's, the same in every module
 * (ownership.handOver: an account in use before a disabled one). → the ids of the projects handed over.
 */
export function handOverSharedProjects(userId) {
  const handed = ownership.handOver(userId, {
    table: 'next_projects',
    candidates: (p) => all(`SELECT user_id AS userId, permission, created_at AS since
      FROM next_project_shares WHERE project_id = ? AND accepted = 1`, p.id),
    set: (p, heir) => ({ name: freeName(heir.userId, p.name) }),
    // The heir owns it now: their share goes, and the offer by address that waited for them.
    moved(p, heir) {
      run('DELETE FROM next_project_shares WHERE project_id = ? AND user_id = ?', p.id, heir.userId);
      const email = get('SELECT email FROM users WHERE id = ?', heir.userId)?.email;
      if (email) run('DELETE FROM next_address_offers WHERE project_id = ? AND email = ?', p.id, email);
    },
  }).map((h) => h.id);
  // Whoever has them sees the new owner (the one leaving is signed out with the account).
  for (const projectId of handed) publish({ userId: null, projectId });
  return handed;
}

/** The names of what handOverSharedProjects would pass on: the plan of a "replace" says it first. */
export function passingOn(userId) {
  return all(`SELECT p.name FROM next_projects p WHERE p.owner_id = ?
    AND EXISTS (SELECT 1 FROM next_project_shares s WHERE s.project_id = p.id AND s.accepted = 1 AND s.user_id <> ?) ORDER BY p.id`, userId, userId).map((p) => p.name);
}

/* -------------------------------- entries -------------------------------- */

/**
 * Logs a step. A paused or closed project is reactivated: whoever logs
 * progress on it is, by definition, working on it again. The branch's new
 * next step is taken by `workingBy`, if someone goes on with it, or left free.
 *
 * With `closeProject` the step is the project's last one: it is closed in the
 * same go, so a failure halfway never leaves the step logged and the project
 * open (and a second try logging it twice).
 * @returns {{entry: object, reactivated: boolean}}
 */
export function addEntry(userId, projectId, {
  branchId = null, done, doneTitle = '', next, nextDetail = '', nextSummary = '', date = null,
  workingBy = null, closeProject = false, closeBranch = false,
} = {}) {
  const p = getProject(userId, projectId);
  const branch = branchId ? getBranch(userId, branchId) : defaultBranch(p.id);
  if (branch.project_id !== p.id) throw badRequest('branch_not_in_project');
  if (branch.status !== 'open') throw conflict(`branch_${branch.status}`);
  if (closeBranch && branch.is_main) throw badRequest('cannot_close_main');

  const did = doneParts(done, doneTitle);
  // The step that closes a branch is what it achieved: there is nothing next.
  const step = closeBranch ? nextStep('', '', '') : nextStep(next, nextDetail, nextSummary);
  if (closeBranch && !did.text && !did.title) throw badRequest('field_required', { field: 'done' });
  if (!did.text && !did.title && !step.next) throw badRequest('entry_empty');
  const who = cleanAgent(workingBy);
  // The project's last step closes it: its owner's alone, like closing it from its status.
  if (closeProject) ownership.requireOwner(userId, p.owner_id, { action: 'close' });
  if (!closeProject) reopening(p);

  const at = now();
  const reactivated = !closeProject && p.status !== 'active';
  const before = tipOf(branch.id);
  const id = tx(() => {
    const { lastInsertRowid } = run(
      `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary,
         next_detail, created_at, logged_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, branch.id, date || at, did.text, did.title, step.next, step.summary, step.detail, at, userId,
    );
    handOn(branch.id, closeProject || closeBranch ? null : who, at);
    if (closeBranch) {
      run("UPDATE branches SET status = 'done', close_note = NULL, closed_at = ? WHERE id = ?", at, branch.id);
      linked.changed('branch', branch.id);
    }
    if (closeProject) run("UPDATE next_projects SET status = 'closed', closed_at = ? WHERE id = ?", at, p.id);
    else if (reactivated) run("UPDATE next_projects SET status = 'active', closed_at = NULL WHERE id = ?", p.id);
    recomputeActivity(p.id);
    // The step pending until now is done: what is linked with it hears it.
    linked.done(before, true, userId);
    if (closeProject || reactivated) {
      linked.tips(p.id);
      linked.changed('project', p.id);
    }
    return lastInsertRowid;
  });
  publish({ userId, projectId: p.id });
  return { entry: get('SELECT * FROM entries WHERE id = ?', id), reactivated, branch };
}

/**
 * Corrects a step. Its owner corrects any; whoever edits the project, only the latest step of each
 * branch, as the assistant's edit_step does: an earlier one would be rewritten with no version kept.
 * Anyone else's try answers 403 `entry_not_last`, with the owner's name, whom to ask. Whoever edits
 * may also change the latest step's date, as long as it stays the latest: a date that would put it
 * before another step of its branch answers 403 `entry_date_not_last`, as only the owner reorders
 * the history (otherwise the step before it would become the latest, and so editable).
 */
export function updateEntry(userId, id, {
  done, doneTitle, next, nextDetail, nextSummary, date,
} = {}) {
  const e = getEntry(userId, id);
  const ownerId = get('SELECT owner_id FROM next_projects WHERE id = ?', e.project_id).owner_id;
  const notOwner = ownerId !== userId;
  const refuse = (code) => {
    const owner = ownership.personOf(ownerId);
    throw new HttpError(403, code, { owner: owner?.name ?? null, owner_id: owner?.id ?? null });
  };
  if (notOwner && tipOf(e.branch_id)?.id !== e.id) refuse('entry_not_last');
  const did = doneParts(done !== undefined ? done : e.done,
    doneTitle !== undefined ? doneTitle : e.done_title);
  const step = nextStep(
    next !== undefined ? next : e.next,
    nextDetail !== undefined ? nextDetail : e.next_detail,
    nextSummary !== undefined ? nextSummary : e.next_summary,
  );
  // The entry a branch is born with may have no "done": it only opens the
  // path with its first next step. What it can't be is empty.
  if (!did.text && !did.title && !step.next) throw badRequest('entry_empty');
  tx(() => {
    // updated_at: a page that has this entry asks for it again (projectSince, ?since=).
    run(`UPDATE entries SET done = ?, done_title = ?, next = ?, next_summary = ?, next_detail = ?,
         date = ?, updated_at = ? WHERE id = ?`,
    did.text, did.title, step.next, step.summary, step.detail, date || e.date, now(), e.id);
    // Read with the new date in place, by the same order the tip is chosen by; refusing rolls it back.
    if (notOwner && tipOf(e.branch_id)?.id !== e.id) refuse('entry_date_not_last');
    recomputeActivity(e.project_id);
    linked.changed('step', e.id);
  });
  publish({ userId, projectId: e.project_id });
  return get('SELECT * FROM entries WHERE id = ?', e.id);
}

/**
 * Deletes an entry, for good. The only entry of a secondary branch takes the
 * branch with it, because a branch without steps has no next step to show.
 * The project's owner deletes any; whoever logged it (`logged_by`), their own,
 * unless it would take its branch with it (ownership.js requireOwnerOrAuthor).
 * One with no author is the owner's. Anyone else answers 403 `not_yours`.
 */
export function deleteEntry(userId, id) {
  const e = getEntry(userId, id);
  const own = get('SELECT b.is_main, (SELECT COUNT(*) FROM entries c WHERE c.branch_id = b.id) AS n FROM branches b WHERE b.id = ?', e.branch_id);
  const takesBranch = Boolean(own) && !own.is_main && own.n <= 1;
  ownership.requireOwnerOrAuthor(userId, {
    ownerId: get('SELECT owner_id FROM next_projects WHERE id = ?', e.project_id).owner_id,
    authorId: takesBranch ? null : e.logged_by ?? null,
  });
  const wasTip = tipOf(e.branch_id)?.id === e.id;
  tx(() => {
    run('DELETE FROM entries WHERE id = ?', e.id);
    const branch = get('SELECT * FROM branches WHERE id = ?', e.branch_id);
    const left = get('SELECT COUNT(*) AS n FROM entries WHERE branch_id = ?', branch.id).n;
    if (!left && !branch.is_main) {
      // Branches that came out of this one now hang from its parent.
      run('UPDATE branches SET parent_id = ? WHERE parent_id = ?', branch.parent_id, branch.id);
      run('DELETE FROM branches WHERE id = ?', branch.id);
      linked.changed('branch', branch.id);
    }
    recomputeActivity(e.project_id);
    linked.changed('step', e.id);
    // Unlogged: the step it had done is pending again, and what was done with it reopens.
    if (wasTip && left) linked.done(tipOf(branch.id), false, userId);
  });
  publish({ userId, projectId: e.project_id });
}

/* -------------------------------- branches ------------------------------- */

function checkBranchName(projectId, clean, exceptId = null) {
  const wanted = nameKey(clean);
  const existing = openBranchesOf(projectId)
    .find((b) => b.id !== exceptId && b.name != null && nameKey(b.name) === wanted);
  if (existing) throw conflict('branch_exists', { id: existing.id });
}

/**
 * Opens a branch from the tip of another. The source stays as it was, with its
 * pending step (and whoever had it); the new one is born with an entry that
 * says how it goes on, taken by `workingBy` if someone goes on with it now.
 * A done or abandoned branch can be a source too: the work goes on from where
 * it ended ("Go on from here", `chip.follow`), and the source stays closed.
 */
export function forkBranch(userId, projectId, {
  fromBranchId = null, name, next, nextDetail = '', nextSummary = '', done = '', doneTitle = '',
  workingBy = null,
} = {}) {
  const p = getProject(userId, projectId);
  const source = fromBranchId ? getBranch(userId, fromBranchId) : defaultBranch(p.id);
  if (source.project_id !== p.id) throw badRequest('branch_not_in_project');

  const clean = cleanName(name, 'branch_name');
  checkBranchName(p.id, clean);
  const step = nextStep(next, nextDetail, nextSummary, { required: true });
  const did = doneParts(done, doneTitle);
  const who = cleanAgent(workingBy);
  reopening(p);
  const tip = tipOf(source.id);
  const at = now();

  const ids = tx(() => {
    const { lastInsertRowid: branchId } = run(
      `INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, created_at)
       VALUES (?, ?, 0, 'open', ?, ?, ?)`, p.id, clean, source.id, tip?.id ?? null, at,
    );
    handOn(branchId, who, at);
    const { lastInsertRowid: entryId } = run(
      `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary,
         next_detail, created_at, logged_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, branchId, at, did.text, did.title, step.next, step.summary, step.detail, at, userId,
    );
    recomputeActivity(p.id);
    if (p.status !== 'active') {
      // Woken up: its steps are pending again (no longer cancelled), and the project open.
      run("UPDATE next_projects SET status = 'active', closed_at = NULL WHERE id = ?", p.id);
      linked.tips(p.id);
      linked.changed('project', p.id);
    }
    return { branchId, entryId };
  });
  publish({ userId, projectId: p.id });
  return {
    branch: get('SELECT * FROM branches WHERE id = ?', ids.branchId),
    entry: get('SELECT * FROM entries WHERE id = ?', ids.entryId),
    from: source,
  };
}

/**
 * Renames a branch, or closes or reopens it. Closed, a branch stays where it
 * ended as a chip: done, or abandoned with `note` saying why. A branch is
 * usually done by logging its last step with `closeBranch` (addEntry), which
 * says what it achieved; done from here, `note` says it instead. Reopened, it
 * forgets the note and its pending step is its tip's again.
 */
export function updateBranch(userId, branchId, { name, status, note } = {}) {
  const branch = getBranch(userId, branchId);
  if (name !== undefined) {
    if (branch.is_main) throw badRequest('cannot_rename_main');
    const clean = cleanName(name, 'branch_name');
    checkBranchName(branch.project_id, clean, branch.id);
    run('UPDATE branches SET name = ? WHERE id = ?', clean, branch.id);
  }
  if (status !== undefined && status !== branch.status) {
    if (!BRANCH_STATUSES.includes(status)) {
      throw badRequest('field_invalid', { field: 'status', options: BRANCH_STATUSES });
    }
    if (branch.is_main) throw badRequest('cannot_close_main');
    if (status === 'open') checkBranchName(branch.project_id, branch.name, branch.id);
    const closing = status !== 'open';
    run('UPDATE branches SET status = ?, close_note = ?, closed_at = ? WHERE id = ?',
      status, closing ? cleanText(note, 'note') || null : null, closing ? now() : null, branch.id);
    if (closing) freeStep(branch.id);
    // Its pending step is done or cancelled, or pending again.
    const tip = tipOf(branch.id);
    if (status === 'done') linked.done(tip, true, userId);
    else linked.changed('step', tip?.id);
  } else if (note !== undefined && branch.status !== 'open') {
    // The note of a closed branch can be corrected without reopening it.
    run('UPDATE branches SET close_note = ? WHERE id = ?', cleanText(note, 'note') || null, branch.id);
  }
  if (name !== undefined || status !== undefined || note !== undefined) linked.changed('branch', branch.id);
  publish({ userId, projectId: branch.project_id });
  return get('SELECT * FROM branches WHERE id = ?', branch.id);
}

/* ------------------------------ taken steps ------------------------------ */

/**
 * Takes a branch's next step for whoever is about to work on it (an
 * assistant says its name), so that other sessions, assistants or people see
 * that it is being done. If someone else has it and has given news lately,
 * nothing changes unless `takeOver` says so: whoever asked finds out, and
 * decides with the user. A quiet one is taken over, and the answer says from
 * whom. Logging on the branch frees it or hands it on; so does `freeStepOf`.
 * @returns {{taken: boolean, branch: object, current: object|null}}
 *   `current` is who had it before (null if nobody)
 */
export function takeStep(userId, branchId, { by, takeOver = false } = {}) {
  const branch = getBranch(userId, branchId);
  if (branch.status !== 'open') throw conflict(`branch_${branch.status}`);
  const who = cleanAgent(by, { required: true });
  const current = workingOn(branch);
  if (current && !current.quiet && !takeOver) return { taken: false, branch, current };
  run('UPDATE branches SET working_by = ?, working_since = ? WHERE id = ?', who, now(), branch.id);
  publish({ userId, projectId: branch.project_id });
  return { taken: true, branch: get('SELECT * FROM branches WHERE id = ?', branch.id), current };
}

/** Frees a branch's step without logging anything. Returns who had it, or null. */
export function freeStepOf(userId, branchId) {
  const branch = getBranch(userId, branchId);
  const current = workingOn(branch);
  if (branch.working_by || branch.working_since) {
    freeStep(branch.id);
    publish({ userId, projectId: branch.project_id });
  }
  return current;
}

/* --------------------------------- sweeps --------------------------------- */

/**
 * What a plan keeps for a while only (retention.days, the plan's
 * benefits), by the plan of the project's owner, counting from when their
 * more generous plan ended (entitlements.cutoff), and from when the project
 * became theirs (`owner_since`, HELD): one inherited from an owner whose plan
 * kept more loses nothing at once (as Notes does):
 *   · a closed project, that many days after it was closed, whole;
 *   · a branch done or abandoned that many days ago, with its steps, once no
 *     other branch comes from it: one an open branch forks from stays as long
 *     as that one does (the oldest of a chain of closed ones go last);
 *   · the checkpoints older than that which are no node. A node is what holds
 *     the graph together: a step another branch forks at and the latest step
 *     of every branch. A node goes once what makes it one has gone, so the
 *     fork point of a branch the sweep took goes with the old checkpoints.
 * What is pending never goes: every open branch keeps its latest step, so its
 * next step stays, and the main branch ends only with its project.
 * deleteEntry won't do here: it removes a branch with its last entry. Run by
 * the suite (createApp sweep).
 */
/** A project (`p`) its owner has had for longer than the plan's days: one `?`, the cutoff. */
const HELD = '(p.owner_since IS NULL OR p.owner_since < ?)';

export function sweep() {
  const removed = { projects: 0, branches: 0, entries: 0 };
  const owners = all('SELECT * FROM users WHERE id IN (SELECT DISTINCT owner_id FROM next_projects)');
  for (const owner of owners) {
    // A project or a branch closed some other way than its own write (one that forgot the date)
    // starts counting now, instead of never going or going at once.
    run("UPDATE next_projects SET closed_at = ? WHERE owner_id = ? AND status = 'closed' AND closed_at IS NULL", now(), owner.id);
    run(`UPDATE branches SET closed_at = ? WHERE status <> 'open' AND closed_at IS NULL
      AND project_id IN (SELECT id FROM next_projects WHERE owner_id = ?)`, now(), owner.id);
    const before = entitlements.cutoff(owner, 'retention.days');
    if (!before) continue;
    const touched = new Set();
    // Whoever had a project that goes hears it: afterwards its shares are gone with it.
    const audiences = new Map();
    tx(() => {
      for (const p of all(`SELECT p.id FROM next_projects p WHERE p.owner_id = ? AND p.status = 'closed' AND p.closed_at < ?
        AND ${HELD}`, owner.id, before, before)) {
        audiences.set(p.id, audienceOf(p.id));
        const gone = linked.going(p.id);
        run('DELETE FROM next_projects WHERE id = ?', p.id);
        gone();
        touched.add(p.id);
        removed.projects += 1;
      }
      // Closed branches nothing comes from, again and again: taking one may free the one it came from.
      for (;;) {
        const closed = all(`SELECT b.id, b.project_id, (SELECT COUNT(*) FROM entries e WHERE e.branch_id = b.id) AS steps
          FROM branches b JOIN next_projects p ON p.id = b.project_id
          WHERE p.owner_id = ? AND b.is_main = 0 AND b.status <> 'open' AND b.closed_at < ? AND ${HELD}
            AND NOT EXISTS (SELECT 1 FROM branches c WHERE c.id <> b.id AND (c.parent_id = b.id
              OR c.fork_entry_id IN (SELECT e.id FROM entries e WHERE e.branch_id = b.id)))`, owner.id, before, before);
        if (!closed.length) break;
        for (const b of closed) {
          const tip = suite.links ? tipOf(b.id) : null;
          run('DELETE FROM branches WHERE id = ?', b.id);
          linked.changed('branch', b.id);
          linked.changed('step', tip?.id);
          touched.add(b.project_id);
          removed.branches += 1;
          removed.entries += b.steps;
        }
      }
      const old = all(`SELECT e.id, e.project_id FROM entries e JOIN next_projects p ON p.id = e.project_id
        WHERE p.owner_id = ? AND e.date < ? AND ${HELD}
          AND NOT EXISTS (SELECT 1 FROM branches f WHERE f.fork_entry_id = e.id)
          AND EXISTS (SELECT 1 FROM entries n WHERE n.branch_id = e.branch_id
                      AND (n.date > e.date OR (n.date = e.date AND n.id > e.id)))`, owner.id, before, before);
      for (const e of old) {
        run('DELETE FROM entries WHERE id = ?', e.id);
        linked.changed('step', e.id);
        touched.add(e.project_id);
      }
      removed.entries += old.length;
      for (const id of touched) if (get('SELECT 1 FROM next_projects WHERE id = ?', id)) recomputeActivity(id);
    });
    for (const projectId of touched) publish({ userId: owner.id, projectId, audience: audiences.get(projectId) ?? null });
  }
  return removed;
}
