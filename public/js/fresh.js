/**
 * The device's copy kept up to date while Next is not on screen. In Cronum Work's shell Next may
 * never be mounted in the page, or be mounted in a window that is paused: either way it hears no
 * live notice, its copy (device.js) grows old, and opened later without signal it showed old steps,
 * and what was written from them collided with what had changed. The shell calls `refreshDevice`
 * for every module not on screen: once idle after starting, back in the foreground, when the
 * signal returns, and with the module's live notices while it is hidden.
 *
 * Only the copy is written: nothing is drawn and the mounted Next's state is never touched (a
 * paused one reloads by itself when it is shown again). Only what the copy keeps already is asked
 * for, and a view the changes waiting in the outbox touch is left as it is: the copy of the view
 * open when they were made carries them. Without notices, with the reads the views make (state.js
 * reloadView). With them, as the board on screen does (state.js refreshProjects): each project
 * they name asked once, with the board's latest entries, and fitted into every view kept that may
 * have it, the boards, the overview and its own. Asking every board kept and whole projects again for each notice was megabytes every few
 * seconds while an assistant logged on a big project.
 *
 * Before the copy, what Next left waiting in its outbox goes (offline.js sendLeft): on a phone only
 * the module on screen is mounted, and a step logged without signal in Next, then left for another
 * module, waited until Next was opened again on this device. Only what
 * goes through cleanly, and only the account's whom the server says is signed in; the rest waits for
 * Next, which settles it with the person in front.
 */
import { API, ApiError, answerText } from './api.js';
import { device, nextLocal, boardProject, BOARD_ENTRIES } from './state.js';
import {
  kindOf, projectOf, sameId, isTemp, byActivity, FILTER_STATUSES, fitBoard,
} from './changes.js';

export { fitBoard };
import { sendLeft } from './offline.js';

/** The most requests one call makes: the device keeps 12 views (device.js KEPT_VIEWS), and a call with notices asks for 12 projects at most. */
export const FRESH_REQUESTS = 12;

/** `board:open` → `['board', 'open']`. */
const split = (key) => {
  const at = String(key).indexOf(':');
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)];
};

const parse = (kept) => {
  if (typeof kept !== 'string') return kept ?? null;
  try { return JSON.parse(kept); } catch { return null; }
};

/**
 * Whether a change waiting in the outbox touches the view kept under `key` (`kept`, as it is kept):
 * a project made here touches the board and the overview, and a project view when it is that one;
 * any other, the project it names, by its id or by the branch or the entry it names.
 */
export function touches(key, kept, op) {
  const { kind, id } = kindOf(op) || {};
  if (!kind) return false;
  const [view, arg] = split(key);
  const data = parse(kept);
  if (view === 'project') {
    if (kind === 'create') return sameId(op.tempId, arg);
    if (['log', 'fork', 'project', 'remove'].includes(kind)) return sameId(id, arg);
    return Boolean(data && !data.notFound && projectOf([data], op));
  }
  if (kind === 'create') return true;
  const list = view === 'overview' ? data?.projects : data;
  return Array.isArray(list) && Boolean(projectOf(list, op));
}

/**
 * The views to ask for whole, of those kept (`kept`, the one seen last first): every one with no
 * notices (`events` null). With them, only the boards, and only when a notice names no project (the
 * person's own account changed: an invitation may have come or gone); the projects named are
 * fitted in instead (namedOf). Never the overview: on a busy project it is its whole month. A project made here and not sent yet is the outbox's, not the server's.
 */
export function freshKeys(kept, events = null) {
  const keys = kept.filter((key) => {
    const [view, arg] = split(key);
    return ['board', 'project', 'overview'].includes(view) && !(view === 'project' && isTemp(arg));
  });
  if (!events) return keys.slice(0, FRESH_REQUESTS);
  if (events.every((e) => Number.isInteger(e?.data?.project_id))) return [];
  return keys.filter((key) => split(key)[0] === 'board').slice(0, FRESH_REQUESTS);
}

/**
 * The projects the notices name, to ask for once each: those some view kept may have, a board or the
 * overview (where any may come in) or that project's own view; none without notices, or kept nowhere.
 * A board asked whole already (freshKeys) needs none of them.
 */
export function namedOf(kept, events = null) {
  if (!events) return [];
  const whole = freshKeys(kept, events);
  const views = kept.filter((key) => !whole.includes(key)).map(split);
  const anywhere = views.some(([view]) => view === 'board' || view === 'overview');
  const ids = [...new Set(events.map((e) => e?.data?.project_id).filter(Number.isInteger))];
  return ids.filter((id) => anywhere || views.some(([view, arg]) => view === 'project' && arg === String(id)))
    .slice(0, FRESH_REQUESTS);
}

const newer = (a, b) => (a.date === b.date ? a.id > b.id : a.date > b.date);

/**
 * A project's own view kept (its whole history) with the project as the board has it (`fresh`, its
 * latest BOARD_ENTRIES entries at least, and the tips of its open branches): the project and its
 * branches as they are now, its latest entries the server's, and those older than them as kept. One
 * deleted among the older ones goes at the next whole read (the view, opened).
 * Nothing kept to fit it in (a project that was gone and is back): the board's read, as it came.
 */
export function fitProject(kept, fresh) {
  const was = parse(kept);
  if (!Array.isArray(fresh?.entries) || !Array.isArray(was?.entries) || was.notFound) return fresh;
  if (fresh.entries.length >= (fresh.entries_count ?? Infinity)) return fresh;
  // The board's read gives the project's latest BOARD_ENTRIES whole: from the oldest of those on,
  // what the server gave is all there is.
  const latest = [...fresh.entries].sort((a, b) => (newer(a, b) ? -1 : 1));
  const edge = latest[Math.min(BOARD_ENTRIES, latest.length) - 1];
  const given = new Map(fresh.entries.map((e) => [e.id, e]));
  const older = was.entries.filter((e) => !given.has(e.id) && newer(edge, e));
  const entries = [...older, ...fresh.entries]
    .sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));
  return { ...fresh, entries };
}

/**
 * The overview kept with the projects `fresh` fitted in, as on a board of the open ones: each one
 * out, and back where its activity puts it if it is still open, with what it had since the overview's
 * start and its latest entries the server's (fitProject; the overview draws only those since then).
 * → the overview, or null when the copy is not one (then it is left as it is).
 */
export function fitOverview(kept, fresh) {
  const overview = parse(kept);
  if (!Array.isArray(overview?.projects)) return null;
  const was = new Map(overview.projects.map((p) => [p.id, p]));
  const projects = overview.projects.filter((p) => !fresh.has(p.id));
  for (const p of fresh.values()) {
    if (p && FILTER_STATUSES.open.includes(p.status)) projects.push(was.has(p.id) ? fitProject(was.get(p.id), p) : p);
  }
  return { ...overview, projects: projects.sort(byActivity) };
}

/**
 * A view as the server says it now, as the device keeps it (the text it came as); a project gone is
 * said so. A project's own view is asked as the board has it (its latest entries) and fitted into
 * its copy (fitProject): its whole history again, for a view nobody is looking at, was the most
 * any read brought. An older entry deleted since goes when it is opened.
 */
async function ask(key, userId) {
  const [view, arg] = split(key);
  let data;
  try {
    if (view === 'board') data = await API.projects(arg);
    else if (view === 'overview') data = await API.overview(Number(arg));
    else return JSON.stringify(fitProject(await device.read(key, userId), await API.project(arg, BOARD_ENTRIES)));
  } catch (err) {
    // Deleted, or no longer shared: opened on this device, it says it no longer exists (as reloadView keeps it).
    if (view === 'project' && err instanceof ApiError && err.status === 404) {
      return { notFound: true, id: /^\d+$/.test(arg) ? Number(arg) : arg };
    }
    throw err;
  }
  return answerText(data) ?? data;
}

/**
 * How long notices wait before their projects are asked for and fitted into the copy: those that come
 * meanwhile (Cronum Work's shell holds them while a call is running) go in the same round. Nothing of
 * Next is on screen meanwhile, so nothing waits for it; the page put away, it goes at once. While an
 * assistant logged on a big project every view kept was rewritten every two seconds, on the thread of
 * the module in front.
 */
export const NOTICE_WAIT_MS = 30_000;

/** A moment the page has nothing else to do, or a little later at most; none when it is put away. */
const idle = () => new Promise((resolve) => {
  if (globalThis.document?.visibilityState === 'hidden' || typeof globalThis.requestIdleCallback !== 'function') resolve();
  else globalThis.requestIdleCallback(() => resolve(), { timeout: 2000 });
});

/** `ms`, cut short when the page is put away or closed (the copy is what it opens with next time). */
const settle = (ms) => new Promise((resolve) => {
  const doc = globalThis.document;
  const done = () => {
    clearTimeout(timer);
    doc?.removeEventListener?.('visibilitychange', hidden);
    globalThis.removeEventListener?.('pagehide', done);
    resolve();
  };
  const hidden = () => { if (doc.visibilityState === 'hidden') done(); };
  const timer = setTimeout(done, ms);
  doc?.addEventListener?.('visibilitychange', hidden);
  globalThis.addEventListener?.('pagehide', done);
});

/**
 * Whether the view kept as `text` may have one of the projects `ids`: its JSON says `"id":<id>`
 * somewhere (an entry or a branch with that number may too; then it is read to know). A copy kept as
 * objects may have anything.
 */
export function mayHave(text, ids) {
  if (typeof text !== 'string') return text != null;
  return ids.some((id) => new RegExp(`"id":\s*${id}\s*[,}]`).test(text));
}

/** Whether changes made here wait in the outbox: then the copy may carry them, and isn't the server's. */
async function anyWaiting() {
  try {
    const s = await nextLocal();
    return s.entries ? (await s.entries('outbox')).length > 0 : false;
  } catch { return true; }
}

/**
 * Brings the copy on this device up to date while Next is not on screen (Cronum Work's shell calls
 * it for a module that is not, mounted and paused or never mounted). `user`: who is signed in (the
 * host's `/api/auth/me`); a copy that is someone else's, or nobody's, is left as it is. `events`: the
 * live notices since the last call (`[{ event, id, data }]`, connectLive's), or null for everything
 * the copy keeps. First, what Next left waiting goes (sendLeft); when something did, every view kept
 * is asked again, as with no notices: its own notices may come later, or never reach this page. At
 * most FRESH_REQUESTS reads, one after another; nothing without signal. Errors (no network halfway, a
 * session gone) are thrown, for the shell to catch.
 *
 * With notices, after `wait` (NOTICE_WAIT_MS) and once the page is idle, each project named is asked
 * for only what is new since the board kept has of it (state.js boardProject), and only the views kept
 * that have it, or where it comes in now, are read and written again; a view it leaves as it was is
 * not written.
 * → the keys of the views written.
 */
export async function refreshDevice({ user, events = null, wait = NOTICE_WAIT_MS } = {}) {
  if (globalThis.navigator?.onLine === false || user?.id == null) return [];
  // What Next left waiting goes first, also when there is nothing to ask: the shell calls with no
  // notices (`events: []`) on starting and when the signal is back, so that what was done offline
  // goes up without Next on screen. What can't go now waits in the outbox for Next, as before.
  const sent = await sendLeft(user).catch(() => 0);
  // A link that changed (the live channel's `links`: a task linked with a step ticked, a link made)
  // names no project, and nothing the copy keeps is drawn from it: alone, nothing to ask. It was
  // taken for the account's own notice, and every board kept was asked whole, as Tasks and Projects already leave it.
  if (events) {
    events = events.filter((e) => e?.event !== 'links');
    if (!events.length && !sent) return [];
  }
  // With something sent, every view kept is asked again: its own notices may come later, or never.
  if (sent) events = null;
  if (events && wait > 0) {
    await settle(wait);
    if (globalThis.navigator?.onLine === false) return [];
  }
  const kept = await device.kept(user.id);
  if (!kept?.length) return [];
  const written = [];
  const write = async (key, data) => {
    const unless = (copy, waiting) => waiting.some((op) => touches(key, copy, op));
    if (await device.refresh(user, key, data, { unless })) written.push(key);
  };
  const whole = freshKeys(kept, events);
  for (const key of whole) await write(key, await ask(key, user.id));
  const ids = namedOf(kept, events);
  if (!ids.length) return written;

  // The views to fit them into, as kept (text), and read (objects) only where one of them may be.
  const texts = new Map();
  for (const key of kept) {
    const [view, arg] = split(key);
    const fits = view === 'project' ? ids.includes(Number(arg)) : ['board', 'overview'].includes(view) && !whole.includes(key);
    if (fits) texts.set(key, await device.read(key, user.id));
  }
  const parsed = new Map();
  const read = (key) => {
    if (!parsed.has(key)) parsed.set(key, parse(texts.get(key)));
    return parsed.get(key);
  };
  // What a board kept has of a project: what only the new is asked against.
  const boards = [...texts.keys()].filter((key) => split(key)[0] === 'board');
  const hadOf = (id) => {
    for (const key of boards) {
      if (!mayHave(texts.get(key), [id])) continue;
      const board = read(key);
      const p = Array.isArray(board) ? board.find((q) => q?.id === id) : null;
      if (p) return p;
    }
    return null;
  };
  const waiting = await anyWaiting();
  const fresh = new Map();
  for (const id of ids) {
    try {
      fresh.set(id, await boardProject(id, hadOf(id), waiting));
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
      fresh.set(id, null);
    }
  }
  await idle();
  const comes = (statuses) => [...fresh.values()].some((p) => p && statuses.includes(p.status));
  for (const [key, text] of texts) {
    const [view, arg] = split(key);
    let data = null;
    if (view === 'board') {
      if (!mayHave(text, ids) && !comes(FILTER_STATUSES[arg] || FILTER_STATUSES.open)) continue;
      const board = fitBoard(read(key), arg, fresh);
      if (board) data = JSON.stringify(board);
    } else if (view === 'overview') {
      if (!mayHave(text, ids) && !comes(FILTER_STATUSES.open)) continue;
      const overview = fitOverview(read(key), fresh);
      if (overview) data = JSON.stringify(overview);
    } else {
      const p = fresh.get(Number(arg));
      data = JSON.stringify(p ? fitProject(read(key), p) : { notFound: true, id: Number(arg) });
    }
    // Let go of it before the next one: a copy of a dozen views is tens of megabytes.
    texts.delete(key);
    parsed.delete(key);
    if (data != null && data !== text) await write(key, data);
  }
  return written;
}
