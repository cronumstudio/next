/**
 * Application state in the browser: which view is open and the data it shows.
 * Each view asks the server for its own; there is no local copy of the domain
 * to keep in sync, because the truth is on the server and live notices say
 * when to ask again. What each view showed last is kept on the device
 * (device.js), to draw it at once on opening and to read it without network.
 *
 * The changes made here that the server doesn't have yet (the outbox, offline.js) are drawn on
 * top of whatever a view shows, from the server or from the device (changes.js applyChanges), so
 * a step logged without signal is on its line until the server's answer brings it.
 */
import { API, Offline, ApiError, answerText, readEarly } from './api.js';
import { readStored, writeStored, removeStored } from './stored.js';
import { createDevice, viewKey } from './device.js';
import { deviceLocal } from '../suite/local.js';
import { hasWholeLine } from './lines.js';
import {
  applyChanges, isTemp, fitBoard, sinceOf, mergeSince,
} from './changes.js';

export const FILTERS = ['open', 'active', 'paused', 'closed', 'all'];
/** Entries of each project the board asks for (the server's default, too). */
export const BOARD_ENTRIES = 40;
export const RANGES = [14, 30, 90, 365];
/**
 * Entries a project's own view asks for at first (the server's most): its latest, and every one of
 * the days its summary shows (projectDays). The rest come when the person asks: sliding its line
 * back (graph.js loadAll) or «See earlier steps» under its history (loadWholeProject). It asked
 * for the whole history every time, each live notice on it too.
 */
export const PROJECT_ENTRIES = 100;
/** The days whose entries the project view asks for: the summary's period, and the board's 60 at least. */
const projectDays = () => Math.min(366, Math.max(60, state.days));
/** Whether a project has all its entries (the view, the board and the overview may have only the latest). */
export const isComplete = (p) => Array.isArray(p?.entries) && p.entries.length >= (p.entries_count ?? 0);

const storedFilter = readStored('next.filter', 'open');
const storedDays = Number(readStored('next.days', '30'));

export const state = {
  user: null,
  route: { view: 'board', id: null },
  filter: FILTERS.includes(storedFilter) ? storedFilter : 'open',
  days: RANGES.includes(storedDays) ? storedDays : 30,
  board: null,
  overview: null,
  project: null,
  // What the sidebar's search found, for the query it was asked with: { query, projects, branches, steps }.
  search: null,
  offline: false,
  // How many changes made here wait to be sent (the outbox, offline.js).
  pending: 0,
  // Whether the server has said who is signed in (until then the person is the device copy's).
  confirmed: false,
  // What this install is like (/api/auth/config): provider, sign-up, mail, shortest password.
  config: null,
  // Projects offered to the person and not answered yet (server/project-sharing.js), over the board.
  invitations: [],
  // The sidebar: the person's groups and their open projects, with where they keep each one
  // (server/groups.js): { groups, projects }, or null until it comes.
  nav: null,
};

/* --------------------------------- sidebar -------------------------------- */

/** The key the sidebar is kept under on the device, beside the views. */
export const NAV_KEY = 'nav';
/** The text the sidebar on screen came as: an answer that says the same draws nothing. */
let navText = null;
let navAsking = null;
let navAgain = false;

/**
 * The sidebar as the server has it now: asked with every reload of a view and every live notice
 * (a project renamed, paused, shared, a group made on another screen). One question at a time; one
 * asked meanwhile goes once that one is answered. Without signal it stays as it is.
 */
export function refreshNav() {
  if (navAsking) {
    navAgain = true;
    return navAsking;
  }
  navAsking = (async () => {
    do {
      navAgain = false;
      let data;
      try {
        data = await API.nav();
      } catch {
        // Offline or failing: the sidebar on screen (or the device's copy) is what there is.
        return;
      }
      const text = answerText(data) ?? JSON.stringify(data);
      if (text === navText) continue;
      navText = text;
      state.nav = data;
      if (state.confirmed) device.save(state.user, NAV_KEY, text);
      notify();
    } while (navAgain);
  })().finally(() => { navAsking = null; });
  return navAsking;
}

/** The sidebar as this person last saw it on this device, drawn before the server answers. */
export function placeNav(kept) {
  if (typeof kept !== 'string') return;
  try {
    state.nav = JSON.parse(kept);
    navText = kept;
  } catch { /* a copy that doesn't read: the server's answer will do */ }
}

let invitationsAsked = false;

/** The invitations, as the server says them now (sharing.js draws them); drawn again only when they changed. */
export async function refreshInvitations() {
  invitationsAsked = true;
  let answer;
  try {
    answer = await API.invitations();
  } catch {
    return;
  }
  const next = Array.isArray(answer?.invitations) ? answer.invitations : [];
  if (JSON.stringify(next) === JSON.stringify(state.invitations)) return;
  state.invitations = next;
  notify();
}

const listeners = new Set();
/** `fn` is called on every change, until what this returns is called (Next taken away: main.js). */
export const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const notify = () => { for (const fn of listeners) fn(); };

/**
 * The views seen last, and whose they were (device.js): what start-up draws
 * before the server answers, and what is shown without network. A phone PWA
 * that opens blank because there is no coverage is useless for checking where
 * you were.
 */
export const device = createDevice(() => nextLocal());

/**
 * The kit's device store, `next-local`, opened on first use: the copy of the views (device.js) and
 * the outbox (offline.js) live in it. In memory where the browser has no IndexedDB. An IndexedDB
 * that doesn't open in the kit's patience (it can hang) is as if there were none, and the start
 * goes on without the copy instead of waiting for good.
 */
let local = null;
export const nextLocal = () => (local ??= deviceLocal('next', ['views']));

/** The changes made here that the server hasn't taken yet, oldest first: offline.js keeps the list. */
let queued = [];
export const queuedChanges = () => queued;
export const setQueued = (ops) => { queued = Array.isArray(ops) ? ops : []; };

/** The key of the open view on the device. */
export const currentKey = () => viewKey(state.route, state);

/**
 * What is on screen of each view, as the text it came in (from the server, or the device's copy):
 * an answer that says the same is not drawn again. A board of 23 projects took a fifth of a
 * second to draw again for nothing, right after it was drawn from the copy.
 */
const shownText = new Map();

/**
 * Puts what a view showed in its place in the state; `text`, what it came as. The changes still
 * waiting go on top; then it no longer says what the text says, and an answer with that same text
 * is drawn again.
 */
export function place(view, given, { key = null, text = null } = {}) {
  const data = applyChanges(view, given, queued, { filter: state.filter, id: state.route.id });
  if (data !== given) text = null;
  if (view === 'overview') state.overview = data;
  else if (view === 'project') state.project = data;
  else state.board = data;
  if (key) {
    if (text) shownText.set(key, { text, data });
    else shownText.delete(key);
  }
}

/**
 * A view kept on the device, as it is drawn: the copy is kept as the text the server sent
 * (cheaper to keep and to read than the objects, and it says whether an answer is new).
 * A copy kept as objects (the first version of this branch) is drawn too.
 */
export function placeKept(view, key, kept) {
  if (typeof kept === 'string') {
    try { place(view, JSON.parse(kept), { key, text: kept }); return; } catch { kept = null; }
  }
  place(view, kept ?? null, { key });
}

/** Forgets what this device keeps of whoever was signed in. */
export function forgetDevice(options) {
  state.nav = null;
  navText = null;
  // The heights its lines were drawn with (graph.js) go too: they are only sizes, but of their projects.
  removeStored('next.lines');
  return device.forget(options);
}

const slotOf = (view) => (view === 'overview' ? state.overview : view === 'project' ? state.project : state.board);

/**
 * A change kept on the device (offline.js): what is on screen with it, and the copy of the open
 * view with it too, so it is there after a restart without signal.
 */
export function showQueued() {
  for (const view of ['board', 'project', 'overview']) {
    const data = slotOf(view);
    if (data != null) place(view, data);
  }
  const shown = state.route.view === 'search' ? null : slotOf(state.route.view);
  if (shown != null && state.user) device.save(state.user, currentKey(), JSON.stringify(shown));
  notify();
}

/** A provisional id the server replaced (offline.js): what is on screen carries the real one. */
export function swapShown(swap) {
  if (state.board) state.board = swap(state.board);
  if (state.overview) state.overview = swap(state.overview);
  if (state.project) state.project = swap(state.project);
}

/** Whether a view is the board: neither the overview, nor a project, nor a search. */
const onBoard = (view) => view !== 'overview' && view !== 'project' && view !== 'search';

/** What a view (not a search, nor a project made here) reads from the server, as reload() asks it. */
function readView(view, id) {
  if (view === 'overview') return API.overview(state.days);
  // Whole only once the person asked for its earlier steps, and while it stays open.
  if (view === 'project') return wholeProject === id ? API.project(id) : API.project(id, PROJECT_ENTRIES, projectDays());
  return API.projects(state.filter);
}

/**
 * What the start reads first for `route` (the sidebar, the view, and on the board its
 * invitations), asked with the question of who is signed in instead of after it (main.js join): the reload of the start takes their answers (api.js readEarly).
 */
export function readFirst({ view, id }) {
  readEarly(() => {
    API.nav();
    if (view === 'search' || (view === 'project' && isTemp(id))) return;
    if (onBoard(view) && !invitationsAsked) API.invitations();
    readView(view, id);
  });
}

let sequence = 0;
/** The turn of the reload being asked for, if one is (0: none). */
let reloading = 0;
/** The project whose whole history its view shows, asked for by the person (loadWholeProject). */
let wholeProject = null;

/**
 * The open project with all its entries: its history's «See earlier steps», and a step of it asked
 * for in the address that its latest entries don't have (main.js openFromRoute). From then on its
 * view asks for it whole, as it did before, until another view is opened.
 */
export async function loadWholeProject() {
  const { view, id } = state.route;
  const p = state.project;
  if (view !== 'project' || !p || p.notFound || p.id !== id || isComplete(p)) return p;
  wholeProject = id;
  await reload();
  return state.project;
}

/** Reloads the data of the open view, and the sidebar beside it. */
export async function reload() {
  refreshNav();
  const turn = ++sequence;
  reloading = turn;
  try {
    await reloadView(turn);
  } finally {
    if (reloading === turn) reloading = 0;
  }
}

async function reloadView(turn) {
  const { view, id } = state.route;
  // Another view opened: the project asked for whole goes back to its latest entries next time.
  if (view !== 'project' || wholeProject !== id) wholeProject = null;
  if (view === 'search') return reloadSearch(turn);
  const key = currentKey();
  // A project made on this device that the server doesn't have yet: what the outbox says of it.
  if (view === 'project' && isTemp(id)) {
    place(view, null, { key });
    if (!state.project) place(view, { notFound: true, id }, { key });
    notify();
    return;
  }
  try {
    // The invitations waiting for an answer, at the board's top: asked the first time, and again
    // when a notice names no project (applyLive), which is how a new one is told.
    if (onBoard(view) && !invitationsAsked) refreshInvitations();
    const data = await readView(view, id);
    // If the view changed in the meantime, this response no longer paints anything.
    if (turn !== sequence) return;
    const text = answerText(data);
    const wasOffline = state.offline;
    state.offline = false;
    // The same as what is on screen (most often: the board drawn from the device's copy a moment
    // ago): nothing to draw again, nor to keep.
    const shown = shownText.get(key);
    if (text && shown?.text === text && shown.data === slotOf(view)) {
      if (wasOffline) notify();
      return;
    }
    place(view, data, { key, text });
    if (state.confirmed) device.save(state.user, key, text ?? data);
  } catch (err) {
    if (turn !== sequence) return;
    // A deleted project (maybe from another screen) is not an error to show in
    // a toast: the project view says it no longer exists.
    if (view === 'project' && err instanceof ApiError && err.status === 404) {
      place(view, { notFound: true, id }, { key });
      // Opened again on this device, it doesn't come back from its copy first.
      if (state.confirmed) device.save(state.user, key, state.project);
      notify();
      return;
    }
    if (!(err instanceof Offline)) throw err;
    state.offline = true;
    // Nothing of this view on screen: what was seen of it last, if it was this person's. A project
    // never opened on this device: as a board kept has it, with its latest steps. With none of that, the view says it isn't on this device (offlineBlank).
    if (slotOf(view) == null) {
      const kept = await device.read(key, state.user?.id);
      if (turn !== sequence) return;
      if (kept != null) placeKept(view, key, kept);
      else if (view === 'project') {
        const fromBoard = await keptOnABoard(id);
        if (fromBoard && turn === sequence) place(view, fromBoard, { key });
      }
    }
  }
  notify();
}

/** A project as a board on screen, or one kept on this device, has it (its latest entries): offline, for its view. */
async function keptOnABoard(id) {
  const find = (board) => (Array.isArray(board) ? board.find((p) => String(p.id) === String(id)) : null) ?? null;
  const shown = find(state.board);
  if (shown) return shown;
  for (const filter of FILTERS) {
    const kept = await device.read(`board:${filter}`, state.user?.id);
    let board = kept;
    if (typeof kept === 'string') {
      try { board = JSON.parse(kept); } catch { board = null; }
    }
    const found = find(board);
    if (found) return found;
  }
  return null;
}

/**
 * What the search finds for the query in the route. It is asked anew every time and not kept on
 * the device: without network the view shows what it found before, or says it is not on this
 * device (offlineBlank).
 */
async function reloadSearch(turn) {
  const { query } = state.route;
  try {
    const found = await API.searchProjects(query);
    if (turn !== sequence) return;
    state.search = { ...found, query };
    state.offline = false;
  } catch (err) {
    if (turn !== sequence) return;
    if (!(err instanceof Offline)) throw err;
    state.offline = true;
  }
  notify();
}

/* ----------------------------- live notices ----------------------------- */

/*
 * Our own echoes. The live channel tells every tab of a project that it changed, this one too:
 * each change sent from here comes back as a notice of its project a moment later. This tab reads
 * the view again after the answer (dialogs.js saved), so the echo asked for the same project a
 * second time, whole in its own view. As in Projects (store.js
 * ownEcho): a change sent from here expects one notice of its project, and the first that comes is
 * let go. A notice doesn't say which tab sent it, so it is a count, not a filter; and it is safe
 * because the server publishes before it answers (server/store.js): the read after the answer is
 * newer than every notice up to ours. Notices of that project beyond the count are read as always.
 */
const echoes = [];
/** How long after the answer an echo is still waited for: the channel groups notices 300 ms. */
const ECHO_AFTER_ANSWER_MS = 3000;
/** And at most, however long the answer takes. */
const ECHO_AT_MOST_MS = 60000;

/**
 * The project a write touches, by its path: one named in it, or the one on screen whose entry or
 * branch it is (`/api/entries/12`, `/api/branches/7`). Null when none is known (a new project).
 */
export function projectOfPath(path) {
  const m = /^\/api\/(projects|entries|branches)\/(\d+)(?:[/?]|$)/.exec(String(path ?? ''));
  if (!m) return null;
  const n = Number(m[2]);
  if (m[1] === 'projects') return n;
  const shown = [state.project, ...(Array.isArray(state.board) ? state.board : []), ...(state.overview?.projects || [])];
  const found = shown.find((p) => p && !p.notFound && (p[m[1]] || []).some((x) => x?.id === n));
  return found ? found.id : null;
}

/**
 * A change about to be sent from here (offline.js write): its echo is expected. `settle()` once it
 * was answered (the echo comes shortly, or not at all), `cancel()` when it was refused or kept for
 * later: nothing was published, or it will be published when nobody is waiting for it.
 */
export function expectEcho(projectId) {
  if (!Number.isInteger(projectId)) return { settle() {}, cancel() {} };
  const echo = { projectId, until: Date.now() + ECHO_AT_MOST_MS };
  echoes.push(echo);
  return {
    settle() { echo.until = Math.min(echo.until, Date.now() + ECHO_AFTER_ANSWER_MS); },
    cancel() { const at = echoes.indexOf(echo); if (at >= 0) echoes.splice(at, 1); },
  };
}

/**
 * Whether the `n` notices of a project that came together are all echoes of changes made here: then
 * they are let go. Fewer expected than came: someone else's is among them, and the project is read;
 * ours among them are taken all the same, as that read has them too.
 */
export function ownEchoes(projectId, n = 1) {
  const now = Date.now();
  for (let i = echoes.length - 1; i >= 0; i--) if (echoes[i].until < now) echoes.splice(i, 1);
  const mine = echoes.filter((echo) => echo.projectId === projectId).slice(0, n);
  for (const echo of mine) echoes.splice(echoes.indexOf(echo), 1);
  return mine.length === n;
}

/**
 * What live notices changed (main.js), each one naming the project it touched (server/events.js).
 * The board asks only for those projects and puts them in their place, so only their cards are
 * drawn again (board.js); the project view, only when it is that project; the overview, which
 * shows them all, all of it. A notice that names no project reloads the whole view, as before.
 * `heard`: false for the read after a change made here (dialogs.js saved), which is no notice and
 * so is nobody's echo.
 */
export function applyLive(events, { heard = true } = {}) {
  const ids = new Set();
  const counts = new Map();
  // A notice about a project the person is invited to (taken back, deleted, changed): its card on
  // the board is asked for again, so one that is gone leaves without being pressed.
  const invited = new Set((state.invitations || []).map((i) => i.project?.id));
  if (events.some((e) => invited.has(e?.data?.project_id))) refreshInvitations();
  for (const e of events) {
    const id = e?.data?.project_id;
    if (!Number.isInteger(id)) {
      // Something of the person's own changed: maybe an invitation came, or went.
      refreshInvitations();
      return reload();
    }
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // The echo of a change made here, already read again after its answer, asks for nothing.
  for (const [id, n] of counts) if (!heard || !ownEchoes(id, n)) ids.add(id);
  if (!ids.size) return Promise.resolve();
  const { view, id } = state.route;
  if (view === 'project') return ids.has(id) ? reload() : Promise.resolve();
  // A whole board on its way may say less than these notices: it is asked again, whole, as before.
  if (view !== 'board' || !Array.isArray(state.board) || reloading) return reload();
  for (const pid of ids) waitingIds.add(pid);
  // One round at a time: notices that come while one is asked for go together in the next.
  refreshing ??= (async () => {
    try {
      while (waitingIds.size) {
        const batch = [...waitingIds];
        waitingIds.clear();
        await refreshProjects(batch);
      }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

const waitingIds = new Set();
let refreshing = null;

/**
 * A project as the board has it (its latest BOARD_ENTRIES entries and those of its latest days), asked
 * for after a notice. With what `had` (the board's copy of it, null if it has none) only what was
 * written or edited since its latest entry comes, and the rest is kept (changes.js mergeSince); asked
 * whole when it has none, when the server names one it lacks, or with changes waiting here (`waiting`:
 * they are drawn on top, so the copy may not say what the server does). Also fresh.js's.
 */
export async function boardProject(id, had, waiting = false) {
  const since = waiting ? null : sinceOf(had);
  if (since) {
    const merged = mergeSince(had, await API.project(id, BOARD_ENTRIES, 60, since));
    if (merged) return merged;
  }
  return API.project(id, BOARD_ENTRIES);
}

/**
 * The board with the projects `ids` asked again: as the board has them (its latest entries) or, if
 * the person slid a line back into its whole history, whole, so the line keeps it. A project gone,
 * or no longer in the filter, leaves; a new one comes in where its activity puts it.
 */
async function refreshProjects(ids) {
  const turn = sequence;
  const key = currentKey();
  let answers;
  try {
    answers = await Promise.all(ids.map(async (id) => {
      try {
        if (hasWholeLine(id)) return [id, await API.project(id)];
        return [id, await boardProject(id, state.board.find((p) => p.id === id), queued.length > 0)];
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return [id, null];
        throw err;
      }
    }));
  } catch {
    // Without network, or anything else: as any reload of the board says it.
    if (turn === sequence) return reload();
    return undefined;
  }
  // The view, or its filter, changed meanwhile, or the whole board came again: that one counts.
  if (turn !== sequence || state.route.view !== 'board' || !Array.isArray(state.board) || currentKey() !== key) return undefined;
  const board = fitBoard(state.board, state.filter, new Map(answers));
  const text = JSON.stringify(board);
  state.offline = false;
  place('board', board, { key, text });
  if (state.confirmed) device.save(state.user, key, text);
  notify();
  return undefined;
}

export function setFilter(filter) {
  state.filter = filter;
  writeStored('next.filter', filter);
  state.board = null;
  notify();
  return reload();
}

export function setRange(days) {
  state.days = days;
  writeStored('next.days', String(days));
  return reload();
}

/**
 * Every project with its branches, without entries: for the quick log. Without signal, those this
 * device has seen (what is on screen and the boards it kept), with the changes waiting: logging on
 * one of them then doesn't make a new project of the same name.
 */
export async function allProjects() {
  if (!state.offline) {
    try {
      // With a project made here and not sent yet, that one too.
      return applyChanges('board', await API.projects('all', 0), queued, { filter: 'all' });
    } catch (err) {
      if (!(err instanceof Offline)) throw err;
    }
  }
  const seen = new Map();
  const add = (list) => {
    for (const p of list || []) if (p?.id != null && !seen.has(String(p.id))) seen.set(String(p.id), p);
  };
  add(Array.isArray(state.board) ? state.board : null);
  add(state.overview?.projects);
  if (state.project && !state.project.notFound) add([state.project]);
  for (const filter of FILTERS) {
    const kept = await device.read(viewKey({ view: 'board' }, { filter }), state.user?.id);
    if (kept == null) continue;
    try {
      add(applyChanges('board', typeof kept === 'string' ? JSON.parse(kept) : kept, queued, { filter }));
    } catch { /* a copy that doesn't read: left out */ }
  }
  return [...seen.values()];
}
