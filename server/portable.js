/**
 * What Next's data is, for copies of an account or of the whole install
 * (suite/portability.js): Settings → "Your data", the admin's copy of
 * everything at /admin, and `node scripts/data.js`.
 *
 * Projects, their branches and their entries, in the order rows are created.
 * Branches and entries point at each other —a branch forks at an entry of
 * another branch— so the references that point at the same table or at a
 * later one are set by the suite once every row exists. branches.merged_into_id and
 * entries.merged_branch_id, unused since migration 9, went in migration 18: a copy made before still
 * carries them, empty, and comes in without them (`dropped`). What people read on
 * the board —dates, the latest next step of each branch, the order— is data
 * and travels as it is.
 *
 * A project's public page never travels (the suite leaves its link out of every copy): its link is
 * its only key, so a copy brought back would turn on again a page its owner turned off, and adding
 * one's own copy would clash with the link still on here. Turned on again, it is a new one.
 *
 * Who a project is shared with (next_project_shares) travels in the whole install's copy, where
 * both people come along; someone's own copy leaves out every share, theirs and other people's,
 * counted. The offers waiting under an address (next_address_offers) come in only with the whole
 * install's copy too: in someone's own they would be offers nobody counted (the share brake), and
 * they are dropped once in (`after`), as Tasks does.
 */
import {
  NAME_MAX, TEXT_MAX, AGENT_MAX, PROJECT_STATUSES, BRANCH_STATUSES, PROJECT_COLORS, activeProjectsOf,
  handOverSharedProjects,
  passingOn,
} from './store.js';
import { NEXT_PREFS } from './api.js';
import { run } from './db.js';

const oneOf = (values) => new RegExp(`^(?:${values.join('|')})$`);
const PERMISSION = oneOf(['view', 'edit']);

/**
 * What the app accepts (store.js), so a copy can't bring more: a copy is a
 * file anyone can write. Longer text is cut; a status or colour that isn't
 * one of the app's is left out, and the column's default takes its place. The
 * texts of an entry get the longest limit, TEXT_MAX: titles written before
 * their own limit came in are kept whole.
 */
const ENTRY_TEXT = Object.fromEntries(['done', 'done_title', 'next', 'next_summary', 'next_detail'].map((c) => [c, TEXT_MAX]));

export const NEXT_DATA = {
  tables: {
    next_projects: {
      refs: { owner_id: 'users' },
      limits: { name: NAME_MAX, icon: 16, status: oneOf(PROJECT_STATUSES), color: oneOf(PROJECT_COLORS) },
    },
    branches: {
      refs: { project_id: 'next_projects', parent_id: 'branches', fork_entry_id: 'entries' },
      limits: { name: NAME_MAX, status: oneOf(BRANCH_STATUSES), working_by: AGENT_MAX, close_note: TEXT_MAX },
      dropped: ['merged_into_id'],
    },
    // Who logged an entry (migration 12): someone outside the copy is emptied, and the entry counts as its project's owner's.
    entries: {
      refs: { project_id: 'next_projects', branch_id: 'branches', logged_by: 'users' },
      limits: ENTRY_TEXT,
      dropped: ['merged_branch_id'],
    },
    // The sidebar's groups and where the person keeps each project (migration 13): theirs alone.
    next_groups: {
      refs: { user_id: 'users' },
      limits: { name: NAME_MAX, color: oneOf(PROJECT_COLORS) },
    },
    next_project_places: {
      refs: { user_id: 'users', project_id: 'next_projects', group_id: 'next_groups' },
    },
    // Who has each project (migration 10): a share needs its project and its person both in the copy.
    next_project_shares: {
      refs: { project_id: 'next_projects', user_id: 'users', invited_by: 'users' },
      limits: { permission: PERMISSION },
    },
    // A project offered by email, waiting under the address it went to (migration 10).
    next_address_offers: {
      refs: { project_id: 'next_projects', invited_by: 'users' },
      limits: { email: 200, permission: PERMISSION },
    },
  },
  /**
   * Someone's own import can't take them past the active projects their plan allows (the suite
   * checks it with the rows already in, before anything is committed).
   */
  planLimit: { feature: 'projects.max', count: activeProjectsOf },
  /** Someone's own copy brings no offers by address (see the top of the file). */
  after({ rows, mode }) {
    if (mode !== 'account') return;
    const offers = rows('next_address_offers');
    if (offers.length) run('DELETE FROM next_address_offers WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(offers));
  },
  users: {
    // Next has no keys of its own in the one users.prefs (api.js): a copy changes none of an
    // account's, and an account it makes starts from the copy's.
    prefs: NEXT_PREFS,
  },
  /** Before someone erases or replaces their data (Settings → Your data): their shared projects pass to the people using them. */
  handOver: handOverSharedProjects,
  /** What that would pass on, by name, for the question before "replace". */
  shared: passingOn,
};
