/**
 * What Next shows of its things to the other modules of Cronum Work (suite-core
 * links.js): a step, a branch or a project as a card. A step is the entry that
 * proposed it: done once its branch moves past it or is done, cancelled if
 * the branch closes with it pending. Linked "done together", each side
 * completes the other: logging the step completes what is linked with it
 * (store.js), and something linked done elsewhere (a task ticked) logs the step
 * (`complete`), as the card's «Log the step» would.
 *
 * Whoever accepted a project sees what is linked with it and with its branches and steps, as its
 * owner does, and hears when that changes (`audience`); only its owner and whoever accepted
 * it to edit change those links (suite-core links.js `editable`). An
 * older kit doesn't ask, and seeing it is enough there. What the link pickers offer (`search`,
 * `places`) stays the person's own.
 *
 * On its own Next has no links and none of this is called.
 */
import { get, all } from './db.js';
import { audienceOf } from './events.js';
import {
  createProject, forkBranch, findProjectByName, tipOf, defaultBranch, roleIn, addEntry,
  SEEN, TITLE_MAX, TEXT_MAX,
} from './store.js';
import { inBatches } from './suite/db.js';
import { likeOf } from './suite/links.js';

const SEARCH_LIMIT = 20;
const BRANCH_NAME_MAX = 60;

/** The project of something, if this person may see it (its owner, or whoever accepted it); `null` user is the host. */
const projectFor = (user, projectId) => {
  const p = get('SELECT * FROM next_projects WHERE id = ?', projectId);
  if (!p) return { p: null };
  return { p, hidden: Boolean(user) && !roleIn(user.id, p) };
};

/** Whoever hears that something of a project changed: its owner and whoever accepted it. */
const audienceOfProject = (projectId) => (projectId == null ? [] : audienceOf(projectId));

/** Whether this person may change what is in a project, not only see it: its owner, or whoever accepted it to edit. */
function mayEdit(user, projectId) {
  if (!user || projectId == null) return false;
  const role = roleIn(user.id, get('SELECT id, owner_id FROM next_projects WHERE id = ?', projectId));
  return role === 'owner' || role === 'edit';
}

export const whereOf = (p, branch) => (branch.is_main ? p.name : `${p.name} › ${branch.name}`);

/**
 * Where a step stands: still pending, done (moved past, or its branch done), or cancelled.
 * `tipId` is its branch's tip, when the caller already has it.
 */
function stepState(entry, branch, p, tipId = tipOf(branch.id)?.id) {
  if (tipId !== entry.id) return 'done';
  if (branch.status === 'done') return 'done';
  if (branch.status === 'abandoned' || p.status === 'closed') return 'cancelled';
  return 'open';
}

function stepCard(entry, branch, p, tipId) {
  return {
    id: entry.id,
    title: entry.next,
    state: stepState(entry, branch, p, tipId),
    where: whereOf(p, branch),
    url: `#/p/${p.id}/s/${entry.id}`,
  };
}

/** The tip of each branch, by a subquery: what `tipOf` gives, for many branches in one statement. */
const TIP_ID = (b) => `(SELECT t.id FROM entries t WHERE t.branch_id = ${b}.id ORDER BY t.date DESC, t.id DESC LIMIT 1)`;

/**
 * Many cards of one kind at once (suite-core links.js `readMany`): what `read`
 * answers for each id, by its id as a string, in a fixed number of statements
 * per 500 ids instead of a few per id. `rows(marks, batch)` reads the things
 * asked for; `projectOf` says which project each belongs to (none: they are
 * the projects).
 */
function readMany(user, ids, { rows, projectOf = null, card, gone = () => false }) {
  const out = new Map();
  const wanted = new Map();
  for (const raw of ids) {
    const id = Number(raw);
    if (Number.isSafeInteger(id)) wanted.set(String(raw), id);
    else out.set(String(raw), 'gone');
  }
  const found = new Map(inBatches([...wanted.values()], rows).map((r) => [r.id, r]));
  const projects = projectOf ? new Map(inBatches([...found.values()].map(projectOf), (marks, batch) => all(
    `SELECT * FROM next_projects WHERE id IN (${marks})`, ...batch,
  )).map((p) => [p.id, p])) : found;
  // The projects shared with this person and accepted, asked once and only if one isn't theirs.
  let accepted = null;
  const sees = (p) => p.owner_id === user.id || (accepted ??= new Set(all(
    'SELECT project_id FROM next_project_shares WHERE user_id = ? AND accepted = 1', user.id,
  ).map((r) => r.project_id))).has(p.id);
  for (const [key, id] of wanted) {
    const row = found.get(id);
    const p = row && projects.get(projectOf ? projectOf(row) : row.id);
    if (!row || gone(row) || !p) out.set(key, 'gone');
    else if (user && !sees(p)) out.set(key, null);
    else out.set(key, card(row, p));
  }
  return out;
}

const projectCard = (p) => ({ id: p.id, title: p.name, state: p.status === 'closed' ? 'done' : 'open', url: `#/p/${p.id}` });

const branchState = (branch) => (branch.status === 'done' ? 'done' : branch.status === 'abandoned' ? 'cancelled' : 'open');

/** The start of what was done, for a step that has no title of its own: its first line, cut short. */
export const doneExcerpt = (done) => {
  const text = String(done || '').replace(/\s+/g, ' ').trim();
  return text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
};

/**
 * What Next's own search finds (its sidebar's, GET /api/projects/search), among this person's
 * projects and those they accepted, as the board has them: the projects by name; the branches by their
 * own name; and the steps by what was done (its title, or its text where it has none) or by the
 * next step they proposed, latest first. Each comes as a card: its title, where it is, its state
 * and the address that opens it in Next (the step's card while it is pending, the entry after).
 */
export function searchNext(user, text) {
  const query = String(text || '').trim().slice(0, 200);
  if (!query) return { query, projects: [], branches: [], steps: [] };
  const like = likeOf(query);
  const lower = query.toLowerCase();
  const branches = all(
    `SELECT b.*, p.name AS project_name FROM branches b JOIN next_projects p ON p.id = b.project_id
     WHERE ${SEEN} AND NOT b.is_main AND b.name LIKE ? ESCAPE '\\'
     ORDER BY b.status = 'open' DESC, p.last_activity_at DESC, b.id LIMIT ?`, user.id, user.id, like, SEARCH_LIMIT,
  ).map((b) => ({ id: b.id, title: b.name, where: b.project_name, state: branchState(b), url: `#/p/${b.project_id}/b/${b.id}` }));
  const steps = all(
    `SELECT e.id, e.next, e.done_title, substr(e.done, 1, 400) AS done, e.branch_id, b.is_main, b.name,
       b.status, ${TIP_ID('b')} AS tip_id, p.id AS p_id, p.name AS p_name, p.status AS p_status
     FROM entries e JOIN branches b ON b.id = e.branch_id JOIN next_projects p ON p.id = e.project_id
     WHERE ${SEEN} AND (e.next LIKE ? ESCAPE '\\' OR e.done_title LIKE ? ESCAPE '\\'
       OR (trim(coalesce(e.done_title, '')) = '' AND e.done LIKE ? ESCAPE '\\'))
     ORDER BY p.status = 'closed', e.date DESC, e.id DESC LIMIT ?`, user.id, user.id, like, like, like, SEARCH_LIMIT,
  ).map((e) => {
    const p = { id: e.p_id, name: e.p_name, status: e.p_status };
    const branch = { id: e.branch_id, is_main: e.is_main, name: e.name, status: e.status };
    return {
      ...stepCard(e, branch, p, e.tip_id),
      // What it was found by: the step it proposed, or what was done.
      title: e.next?.toLowerCase().includes(lower) ? e.next : (e.done_title?.trim() || doneExcerpt(e.done) || e.next),
    };
  });
  // Not the links' project search (cards.project.search), which keeps to the person's own.
  const projects = all(
    `SELECT p.* FROM next_projects p WHERE ${SEEN} AND p.name LIKE ? ESCAPE '\\'
     ORDER BY p.status = 'closed', p.last_activity_at DESC LIMIT ?`, user.id, user.id, like, SEARCH_LIMIT,
  ).map(projectCard);
  return { query, projects, branches, steps };
}

/** A branch name from a step's title: short, and not one an open branch of the project has. */
function branchNameFor(projectId, title) {
  const base = String(title).replace(/\s+/g, ' ').trim().slice(0, BRANCH_NAME_MAX).trim() || 'Step';
  const taken = new Set(all("SELECT name FROM branches WHERE project_id = ? AND status = 'open' AND name IS NOT NULL", projectId)
    .map((b) => b.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base.slice(0, BRANCH_NAME_MAX - 5)} (${n})`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export const cards = {
  step: {
    read(user, id) {
      const entry = get('SELECT * FROM entries WHERE id = ?', Number(id));
      if (!entry?.next) return 'gone';
      const { p, hidden } = projectFor(user, entry.project_id);
      if (!p) return 'gone';
      if (hidden) return null;
      return stepCard(entry, get('SELECT * FROM branches WHERE id = ?', entry.branch_id), p);
    },
    /** The steps of many entries at once, as `read` gives each. */
    readMany(user, ids) {
      return readMany(user, ids, {
        rows: (marks, batch) => all(
          `SELECT e.id, e.next, e.project_id, e.branch_id, b.is_main, b.name AS branch_name,
             b.status AS branch_status, ${TIP_ID('b')} AS tip_id
           FROM entries e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.id IN (${marks})`, ...batch,
        ),
        projectOf: (e) => e.project_id,
        // A branch that isn't there can't be (its entries go with it): as gone as the step.
        gone: (e) => !e.next || e.branch_status == null,
        card: (e, p) => stepCard(e, { id: e.branch_id, is_main: e.is_main, name: e.branch_name, status: e.branch_status }, p, e.tip_id),
      });
    },
    /**
     * The steps pending now: each open branch's, of the projects that aren't
     * closed. One statement, with each branch's tip and project: it is what
     * the other modules' link pickers call as the person types, and it was two
     * statements per open branch.
     */
    search(user, text) {
      const query = String(text || '').trim().toLowerCase();
      const rows = all(
        `SELECT b.id, b.is_main, b.name, b.status, e.id AS tip_id, e.next AS tip_next,
           p.id AS p_id, p.name AS p_name, p.status AS p_status
         FROM branches b JOIN next_projects p ON p.id = b.project_id
         JOIN entries e ON e.id = ${TIP_ID('b')}
         WHERE p.owner_id = ? AND p.status <> 'closed' AND b.status = 'open'
         ORDER BY p.last_activity_at DESC, b.is_main DESC, b.id`, user.id,
      );
      const found = [];
      for (const row of rows) {
        if (!row.tip_next) continue;
        if (query && !`${row.tip_next} ${row.p_name} ${row.name || ''}`.toLowerCase().includes(query)) continue;
        const p = { id: row.p_id, name: row.p_name, status: row.p_status };
        found.push(stepCard({ id: row.tip_id, next: row.tip_next }, row, p, row.tip_id));
        if (found.length >= SEARCH_LIMIT) break;
      }
      return found;
    },
    /**
     * "Add to Next": a step of its own, beside what the project is doing, as a branch whose
     * next step it is; without a project, a new one with it as its first step. A title longer than
     * a step's (a task's may have 500 characters) is cut to TITLE_MAX, not refused, and the whole
     * of it is the step's detail.
     */
    create(user, { title, place } = {}) {
      const whole = String(title || '').replace(/\s+/g, ' ').trim();
      const next = whole.length > TITLE_MAX ? `${whole.slice(0, TITLE_MAX - 1).trimEnd()}…` : whole;
      const nextDetail = next === whole ? '' : whole.slice(0, TEXT_MAX);
      if (place) {
        // From the main line: with several branches open there is no default one to fork from.
        const main = get('SELECT id FROM branches WHERE project_id = ? AND is_main = 1', Number(place));
        const { entry } = forkBranch(user.id, Number(place), {
          fromBranchId: main?.id ?? null, name: branchNameFor(Number(place), next), next, nextDetail,
        });
        return entry.id;
      }
      let name = next.slice(0, BRANCH_NAME_MAX).trim();
      for (let n = 2; findProjectByName(user.id, name); n += 1) name = `${next.slice(0, BRANCH_NAME_MAX - 5).trim()} (${n})`;
      const project = createProject(user.id, { name, next, nextDetail });
      return tipOf(defaultBranch(project.id).id).id;
    },
    /**
     * Something linked with the step "done together" was done elsewhere (a task ticked): the step
     * is logged, as the card's «Log the step» logs it, with the step's title as what was done and
     * the branch's next step left to write. Only a step still pending is: one
     * moved past, done or cancelled stays as it is, and so does anything undone elsewhere
     * (unticking a task doesn't unlog a step). It is addEntry's own path, with this person's
     * rights (whoever only follows the project can't: suite-core links.js leaves it as it was) and
     * its live notice. Logging the step tells its links in turn, and the side that started it is
     * already being completed, so nothing goes round (links.js `propagating`). `null` user: the host.
     */
    complete(user, id, isDone) {
      if (!isDone) return;
      const entry = get('SELECT * FROM entries WHERE id = ?', Number(id));
      if (!entry?.next) return;
      const branch = get('SELECT * FROM branches WHERE id = ?', entry.branch_id);
      const p = branch && get('SELECT * FROM next_projects WHERE id = ?', entry.project_id);
      if (!p || stepState(entry, branch, p) !== 'open') return;
      addEntry(user?.id ?? p.owner_id, p.id, { branchId: branch.id, doneTitle: entry.next });
    },
    places(user) {
      return all("SELECT id, name FROM next_projects WHERE owner_id = ? AND status <> 'closed' ORDER BY last_activity_at DESC, id",
        user.id).map((p) => ({ id: p.id, name: p.name }));
    },
    editable(user, id) {
      return mayEdit(user, get('SELECT project_id FROM entries WHERE id = ?', Number(id))?.project_id);
    },
    audience(id) {
      return audienceOfProject(get('SELECT project_id FROM entries WHERE id = ?', Number(id))?.project_id);
    },
  },
  branch: {
    read(user, id) {
      const branch = get('SELECT * FROM branches WHERE id = ?', Number(id));
      if (!branch) return 'gone';
      const { p, hidden } = projectFor(user, branch.project_id);
      if (!p) return 'gone';
      if (hidden) return null;
      return { id: branch.id, title: whereOf(p, branch), state: branchState(branch), url: `#/p/${p.id}/b/${branch.id}` };
    },
    readMany(user, ids) {
      return readMany(user, ids, {
        rows: (marks, batch) => all(`SELECT * FROM branches WHERE id IN (${marks})`, ...batch),
        projectOf: (b) => b.project_id,
        card: (branch, p) => ({
          id: branch.id, title: whereOf(p, branch), state: branchState(branch), url: `#/p/${p.id}/b/${branch.id}`,
        }),
      });
    },
    search(user, text) {
      return all(
        `SELECT b.*, p.name AS project_name FROM branches b JOIN next_projects p ON p.id = b.project_id
         WHERE p.owner_id = ? AND (b.name LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
         ORDER BY b.status = 'open' DESC, p.last_activity_at DESC, b.id LIMIT ?`,
        user.id, likeOf(String(text || '').trim()), likeOf(String(text || '').trim()), SEARCH_LIMIT,
      ).map((b) => ({
        id: b.id, title: b.is_main ? b.project_name : `${b.project_name} › ${b.name}`, state: branchState(b),
        url: `#/p/${b.project_id}/b/${b.id}`,
      }));
    },
    editable(user, id) {
      return mayEdit(user, get('SELECT project_id FROM branches WHERE id = ?', Number(id))?.project_id);
    },
    audience(id) {
      return audienceOfProject(get('SELECT project_id FROM branches WHERE id = ?', Number(id))?.project_id);
    },
  },
  project: {
    read(user, id) {
      const { p, hidden } = projectFor(user, Number(id));
      if (!p) return 'gone';
      if (hidden) return null;
      return projectCard(p);
    },
    readMany(user, ids) {
      return readMany(user, ids, {
        rows: (marks, batch) => all(`SELECT * FROM next_projects WHERE id IN (${marks})`, ...batch),
        card: (row, p) => projectCard(p),
      });
    },
    search(user, text) {
      return all(`SELECT * FROM next_projects WHERE owner_id = ? AND name LIKE ? ESCAPE '\\'
                  ORDER BY status = 'closed', last_activity_at DESC LIMIT ?`, user.id, likeOf(String(text || '').trim()), SEARCH_LIMIT)
        .map(projectCard);
    },
    editable(user, id) {
      return mayEdit(user, Number(id));
    },
    audience(id) {
      return get('SELECT id FROM next_projects WHERE id = ?', Number(id)) ? audienceOfProject(Number(id)) : [];
    },
  },
};
