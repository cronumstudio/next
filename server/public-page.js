/**
 * A project's public page: a link its owner turns on, which shows the project to whoever opens
 * it, without an account and read only (public/shared.html). It shows what the project is for
 * someone looking from outside: its name and look, where it stands, what comes next on each open
 * branch, and every step taken, with what was done, newest first.
 *
 * What it never shows: the detail of a next step (next_detail, where commands, paths and pending
 * decisions go), why a branch was abandoned (close_note, a note of the owner's), who has taken a
 * step (an assistant's name) and anything of the owner beyond the name they show, if they set one
 * (never their username, their email's first part). The link is a long random token (the page's
 * only key): turned off, it stops working at once; turned on again, it is a new one, so whoever had
 * the old link no longer sees it.
 *
 * The page is the catalog's `publish` (on in every plan); putting it in another website is Pro's
 * (`embed`), and then without any mark. A plan without `publish` neither turns it on nor shows it,
 * nor does an owner whose account is switched off. The mechanics are the suite's (public-page.js).
 * Any site may frame it (module.js `embeds`), so the page itself says when it is in a frame
 * (`&embed=1`, or framed at all) and asks with `?embed=1`: for an owner without `embed` the
 * answer is 403 `embed_not_allowed`, and the page shows only a link to open it on its own.
 *
 *   GET    /api/projects/:id/public    where it stands, changing nothing → { url, since, embed } (url null: off)
 *   POST   /api/projects/:id/public    turn it on (or read it, if on) → { url, since, embed }
 *   DELETE /api/projects/:id/public    turn it off                    → { ok: true }
 *   GET    /api/public/:token[?embed=1] the page's data, for anyone   → { project, branches, entries }
 */
import { get, all, run } from './db.js';
import { requireUser } from './auth.js';
import { getProject, IS_STEP, publicUrl } from './store.js';
import { entitlements } from './entitlements.js';
import { publish } from './events.js';
import { createPublicPage } from './suite/public-page.js';

/** How many of its latest entries the page brings: a long project shows its recent road. */
const PUBLIC_ENTRIES = 300;

/** The suite's mechanics, for a project: the owner's other screens hear it turned on or off. */
export const page = createPublicPage({
  db: { get, run },
  entitlements,
  table: 'next_projects',
  // Called later, never while store.js (which imports this file for hand-overs) is loading.
  publicUrl: (token) => publicUrl(token),
  changed: (project, userId) => publish({ userId, projectId: project.id }),
});

/** The project, if `userId` owns it: a 404 to whoever can't see it, a 403 to whoever shares it. */
const ownProject = (userId, projectId) => getProject(userId, projectId, 'owner');

/** Turns the page on, for its owner; on already, the same link. And whether their plan lets them embed it. */
export const openPublic = (userId, projectId) => page.open(userId, ownProject(userId, projectId));

/** Where it stands, for its owner, changing nothing: its link (null while off) and whether their plan lets them embed it. */
export const readPublic = (userId, projectId) => page.read(userId, ownProject(userId, projectId));

/** Turns it off: the link stops working. */
export function closePublic(userId, projectId) {
  page.close(userId, ownProject(userId, projectId));
}

/**
 * What the page shows of the project whose token this is; 404 for one nobody has (or turned off).
 * `embed`: asked from inside another site's frame, which only an owner with `embed` (Pro) allows.
 */
export const publicView = (token, { embed = false } = {}) => viewOf(page.serve(token, { embed }));

/** What the page shows of a project the suite found showable (page.serve). */
function viewOf({ row: p, name }) {
  const entries = all(
    `SELECT id, branch_id, date, done_title, done, next, next_summary FROM entries
     WHERE project_id = ? ORDER BY date DESC, id DESC LIMIT ?`, p.id, PUBLIC_ENTRIES,
  );
  const counts = get(`SELECT COUNT(*) AS n, SUM(CASE WHEN ${IS_STEP('')} THEN 1 ELSE 0 END) AS steps
    FROM entries WHERE project_id = ?`, p.id);
  const branches = all(
    `SELECT b.id, b.name, b.is_main, b.status, b.parent_id, b.fork_entry_id, b.created_at, b.closed_at,
       (SELECT COUNT(*) FROM entries c WHERE c.branch_id = b.id) AS entries_count,
       t.id AS tip_id, t.date AS last_at, t.done_title AS tip_done_title, t.done AS tip_done,
       t.next, t.next_summary
     FROM branches b LEFT JOIN entries t ON t.id = (
       SELECT e.id FROM entries e WHERE e.branch_id = b.id ORDER BY e.date DESC, e.id DESC LIMIT 1)
     WHERE b.project_id = ? ORDER BY b.is_main DESC, b.created_at, b.id`, p.id,
  ).map((b) => {
    // What comes next is only an open branch's; a closed one's last step is what it achieved.
    const pending = b.status === 'open' && p.status !== 'closed';
    const next = pending ? (b.next || null) : null;
    const summary = pending ? (b.next_summary || null) : null;
    return {
      id: b.id, name: b.name, is_main: Boolean(b.is_main), status: b.status, parent_id: b.parent_id,
      // Where it was opened from and how many entries it has: what the lines need to draw it
      // (public/js/graph.js), also when its first entries are older than the page brings.
      fork_entry_id: b.fork_entry_id ?? null, entries_count: Number(b.entries_count || 0),
      created_at: b.created_at, closed_at: b.closed_at, last_at: b.last_at ?? null,
      next, next_summary: summary,
      // Its last entry, as the lines' card shows it: never its detail.
      tip: b.tip_id == null ? null : {
        id: b.tip_id, branch_id: b.id, date: b.last_at,
        done_title: b.tip_done_title || '', done: b.tip_done || '', next: next || '', next_summary: summary || '',
      },
    };
  });
  return {
    project: {
      name: p.name, icon: p.icon ?? null, color: p.color ?? null, id: p.id, status: p.status,
      created_at: p.created_at, closed_at: p.closed_at ?? null, last_activity_at: p.last_activity_at,
      // The name they show, if they set one; never their username (their email's first part).
      owner: name,
      entries_count: Number(counts.n || 0), steps_count: Number(counts.steps || 0),
    },
    branches,
    entries: entries.map((e) => ({
      id: e.id, branch_id: e.branch_id, date: e.date,
      done_title: e.done_title || '', done: e.done || '', next: e.next || '', next_summary: e.next_summary || '',
    })),
  };
}

export function publicRoutes(api) {
  page.routes(api, { path: '/api/projects/:id/public', user: requireUser, own: ownProject, view: viewOf });
}
