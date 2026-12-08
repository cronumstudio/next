/**
 * A synthetic account for measuring the board: `projects` projects with `steps` steps each, a few
 * branches opened and closed along the way (done, every third abandoned) and one left open, as
 * the server sends them (the
 * shapes of hydrate() in server/store.js): whole for a project's view, trimmed to the latest
 * `limit` entries (and the tips of open branches) for the board.
 */
const DAY = 86400000;
const NOW = Date.parse('2026-10-25T12:00:00Z');
/** The time of the next step logged "now": a minute after the one before, later than every step made. */
let clock = NOW;

export function makeAccount({ projects = 40, steps = 300, branchEvery = 60 } = {}) {
  let entryId = 0;
  let branchId = 0;
  const all = [];
  for (let p = 1; p <= projects; p++) {
    const start = NOW - (steps + p) * DAY / 4;
    const main = { id: ++branchId, name: null, is_main: true, status: 'open', parent_id: null, fork_entry_id: null, close_note: null, created_at: new Date(start).toISOString(), closed_at: null };
    const branches = [main];
    const entries = [];
    let open = null;
    for (let s = 0; s < steps; s++) {
      const date = new Date(start + s * DAY / 4 + p * 1000).toISOString();
      const id = ++entryId;
      let branch = main;
      let closing = false;
      if (open && s % branchEvery === branchEvery / 2) {
        // The branch opened before ends with this step, which says what it achieved and asks for
        // nothing more; every third one was abandoned instead.
        branch = open;
        closing = true;
        open.status = open.id % 3 ? 'done' : 'abandoned';
        open.closed_at = date;
        open = null;
      } else if (open && s % 3 === 1) branch = open;
      entries.push({
        id, project_id: p, branch_id: branch.id, date,
        done_title: `Step ${s} of project ${p}`, done: `What was done in step ${s}, with a sentence or two of detail.`,
        next: closing ? '' : `Go on with ${s + 1}`, next_summary: closing ? '' : `The summary of step ${s + 1}.`, next_detail: '',
        created_at: date,
      });
      if (!open && s % branchEvery === 0 && s + 5 < steps) {
        open = { id: ++branchId, name: `Branch ${branchId}`, is_main: false, status: 'open', parent_id: main.id, fork_entry_id: id, close_note: null, created_at: date, closed_at: null };
        branches.push(open);
      }
    }
    all.push({ id: p, name: `Project ${p}`, color: null, icon: null, status: 'active', created_at: new Date(start).toISOString(), branches, entries });
  }
  return all.map(finish);
}

/** Counts, tips and last activity, as hydrate() adds them. */
function finish(project) {
  const entries = [...project.entries].sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));
  const isStep = (e) => Boolean(e.done?.trim() || e.done_title?.trim());
  return {
    ...project,
    last_activity_at: entries.at(-1)?.date ?? project.created_at,
    entries_count: entries.length,
    steps_count: entries.filter(isStep).length,
    branches: project.branches.map((b) => {
      const own = entries.filter((e) => e.branch_id === b.id);
      const tip = own.at(-1) || null;
      return { ...b, entries_count: own.length, last_at: tip?.date ?? null, tip, working: null };
    }),
    entries,
  };
}

/** A step logged on the main line of `project` (whole), as the server would have it after. */
export function logStep(project, { id, date = new Date(clock += 60000).toISOString() } = {}) {
  const main = project.branches.find((b) => b.is_main);
  const entry = {
    id, project_id: project.id, branch_id: main.id, date,
    done_title: 'Logged live', done: 'A step logged by another assistant.', next: 'Go on live',
    next_summary: '', next_detail: '', created_at: date,
  };
  return finish({ ...project, entries: [...project.entries, entry] });
}

/** The project as the board gets it: the latest `limit` entries, and the tips of open branches. */
export function boardForm(project, limit = 40) {
  const latest = [...project.entries].sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1)).slice(0, limit);
  const present = new Set(latest.map((e) => e.id));
  for (const b of project.branches) if (b.status === 'open' && b.tip && !present.has(b.tip.id)) latest.push(b.tip);
  return {
    ...project,
    entries: latest.sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1)),
  };
}

/** The board's order: latest activity first. */
export const byActivity = (list) => [...list].sort((a, b) => (a.last_activity_at === b.last_activity_at ? b.id - a.id
  : a.last_activity_at < b.last_activity_at ? 1 : -1));

/**
 * The board's form of `project` asked with `since` (server/store.js projectDetail): only the entries
 * written since (a minute before), and the ids of all the board's form has.
 */
export function sinceForm(project, limit, since) {
  const board = boardForm(project, limit);
  const from = new Date(Date.parse(since) - 60_000).toISOString();
  return {
    ...board,
    entries: board.entries.filter((e) => e.created_at >= from || (e.updated_at ?? '') >= from),
    entry_ids: board.entries.map((e) => e.id),
  };
}
