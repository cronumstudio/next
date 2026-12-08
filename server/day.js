/**
 * What Next gives Cronum Work's daily summary (suite-core, a module's `day`: the host's Today page
 * and its morning and evening notices).
 *
 * - No `agenda`: a step has no date of its own (no due day, no deadline): what is pending in Next
 *   is the board, not a day's list. Without one, Next isn't in the morning's notice nor offered
 *   among its modules in Settings › Daily summary.
 * - `done`: the steps someone logged on a day, latest first, each opening where it is on its
 *   project's line. A step is an entry with something done (IS_STEP): the entry a branch opens
 *   with, carrying only its pending step, is none. Its day is its `date`, the day the line draws it
 *   on (it is when it was logged, unless someone gave it another day).
 *
 * Whose a step is: the account it was logged from (`entries.logged_by`, migration 12), whatever
 * assistant wrote it for them through the MCP. On a project shared to edit, what the others log is
 * theirs, not the owner's. An entry from before that column has nobody, and counts as its
 * project's owner's. Only projects the person still sees (SEEN), as Next's own pages.
 *
 * The day is the person's: the host calls this inside `inZoneOf(user, …)`, and an entry is on the
 * day when its date (an instant in UTC) falls between the first instant of that day in their zone
 * and the first of the next one.
 *
 * On its own Next has no daily summary and none of this is called.
 */
import { all } from './db.js';
import { SEEN, IS_STEP } from './store.js';
import { whereOf, doneExcerpt } from './cards.js';
import { currentZone, daySpan } from './suite/time.js';

/** The most steps a day gives: its latest (the host shows a day, not an archive). */
export const DAY_MAX = 200;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const day = {
  /** The steps `user` logged on `day` (YYYY-MM-DD, their zone), latest first. */
  done(user, { day: date } = {}) {
    if (!user?.id || !DAY.test(String(date ?? ''))) return [];
    const { from, to } = daySpan(currentZone(), date);
    // From the projects they see, by idx_entries_project (project_id, date): a day of each.
    const rows = all(
      `SELECT e.id, e.date, e.done_title, substr(e.done, 1, 400) AS done, e.project_id,
         b.is_main, b.name AS branch_name, p.name AS project_name
       FROM entries e JOIN branches b ON b.id = e.branch_id JOIN next_projects p ON p.id = e.project_id
       WHERE e.project_id IN (SELECT p.id FROM next_projects p WHERE ${SEEN})
         AND e.date >= ? AND e.date < ? AND ${IS_STEP('e.')}
         AND (e.logged_by = ? OR (e.logged_by IS NULL AND p.owner_id = ?))
       ORDER BY e.date DESC, e.id DESC LIMIT ?`,
      user.id, user.id, from, to, user.id, user.id, DAY_MAX,
    );
    return rows.map((e) => ({
      type: 'step',
      id: e.id,
      title: e.done_title?.trim() || doneExcerpt(e.done),
      at: new Date(e.date).toISOString(),
      where: whereOf({ name: e.project_name }, { is_main: e.is_main, name: e.branch_name }),
      url: `#/p/${e.project_id}/s/${e.id}`,
      kind: 'logged',
    }));
  },
};
