/**
 * Writing without signal: every change Next makes (a step logged, edited or deleted, a branch
 * opened, done, abandoned or reopened, a project made, changed or deleted) goes through the kit's
 * outbox (suite/outbox.js), kept on the device first and sent once, in order, when it can be.
 *
 * With signal nothing changes for whoever writes: the change is sent at once and the dialog gets
 * the server's answer (`reactivated`…) or its error, as before. Without it, the change stays in the
 * outbox, is drawn on top of what the views show (state.js place, changes.js) and the dialog closes
 * saying it was kept on this device. When the signal comes back (the browser's `online`, or a light
 * question to the server now and then while the banner says offline) what waits is sent, each with
 * its id as Idempotency-Key, so a change whose answer was lost is never made twice. One the server
 * refuses then is said in a toast, naming what it was, and the view is asked for again.
 *
 * Something made offline has a provisional id (`tmp-…`), and what is done to it afterwards points
 * at it; when it is made, the real id replaces it in what waits (the kit, and changes.js for what it
 * was born with), on screen, in the device's copies and in the route.
 *
 * One outbox per mount (main.js openOutbox / closeOutbox): Cronum Work mounts and unmounts Next in
 * one document. Nothing is sent until the server has said who is signed in and the outbox is theirs
 * (`adopt`): another person's changes are never sent as someone else's. While Next is not on screen,
 * what goes cleanly is sent too (`sendLeft`, which Cronum Work's shell reaches through fresh.js).
 */
import { createOutbox, sendWhileAway, tempId } from '../suite/outbox.js';
import { watchSignal as askingForSignal } from '../suite/signal.js';
import { t } from '../suite/i18n.js';
import { API, Offline, sendWrite, errorMessage } from './api.js';
import {
  state, notify, reload, device, nextLocal, queuedChanges, setQueued, showQueued, swapShown,
  expectEcho, projectOfPath,
} from './state.js';
import {
  idOf, createdIds, swapAll, swapQueued, swapValue, forServer, describe, sameId,
} from './changes.js';
import { place } from './place.js';

/**
 * A notice for a few seconds, the kit's (suite/ui.js), fetched the first time one is said: Cronum
 * Work's shell loads this file through fresh.js for a Next that isn't on screen, and the kit's ui.js
 * brings its dialogs and drag with it. With Next on screen it is loaded
 * already, and the notice comes at once.
 */
const toast = (...args) => {
  import('../suite/ui.js').then((ui) => ui.toast(...args)).catch(() => {});
};

/** Offline, the server is asked whether it is back: first after a moment, then less often. */
const PROBE_FIRST_MS = 3000;
const PROBE_MAX_MS = 30000;

/** One sends Next's changes at a time, in any tab and while Next is away. Notes' outbox in the same document has the kit's lock. */
const LOCK = 'next-outbox';

let box = null;
/** Whether the outbox may send: the server said who is signed in, and what waits is theirs. */
let ready = false;
/** What main.js wants to hear: `onCount()` when what waits changes, `onBack()` when the server answers again. */
let hooks = {};
/** The changes a dialog is waiting on, by id: what the server answered, or why it refused. */
const waiters = new Map();
/** How many changes a dialog is sending right now: they are not "waiting" for the banner. */
let writing = 0;
/** Provisional ids the server has replaced in this mount: a change made later with one goes with the real id. */
const known = new Map();
/**
 * Offline, whether the server is back: the kit's question (signal.js), as every module asks it,
 * Next's `/version` through its client, where an error the server answered is a server that can be
 * reached; asked while Next is mounted, and again only while it is still offline.
 */
const probe = askingForSignal({
  ask: () => API.ping(),
  answered: (err) => !(err instanceof Offline),
  onBack: () => hooks.onBack?.(),
  active: () => Boolean(box),
  again: () => state.offline,
  firstMs: PROBE_FIRST_MS,
  maxMs: PROBE_MAX_MS,
});

const isOffline = () => state.offline || globalThis.navigator?.onLine === false;
const forget = (op) => setQueued(queuedChanges().filter((o) => o.id !== op.id));
const withKnown = (op) => (known.size ? swapAll(op, [...known]) : op);

/** The outbox of this mount, made when Next is mounted. */
export function openOutbox(handlers = {}) {
  closeOutbox();
  hooks = handlers;
  box = createOutbox({
    local: nextLocal(),
    send,
    onConflict: refused,
    onDropped: refused,
    onCreated: created,
    onCount: (n) => {
      state.pending = n;
      hooks.onCount?.();
    },
    idOf,
    lockName: LOCK,
  });
}

/** Next taken away: the outbox stops listening and nobody asks the server whether it is back. */
export function closeOutbox() {
  box?.stop();
  box = null;
  ready = false;
  hooks = {};
  probe.stop();
}

/** What waits, read from the device: drawn on top of the views, also before the server answers. */
export async function loadQueued() {
  if (!box) return;
  try {
    setQueued(await box.pending());
    await box.count();
  } catch { /* without a store, nothing waits */ }
}

/**
 * The server said who is signed in: the outbox is theirs (or someone else's changes go, device.js
 * claim), and what waits is sent.
 */
export async function adopt(user) {
  if (!box) return;
  await device.claim(user);
  await loadQueued();
  ready = true;
  sendWaiting();
}

/** Sends what waits; when something went, the open view is asked for again. → the outbox's report, or null. */
export async function sendWaiting() {
  if (!box || !ready) return null;
  const outbox = box;
  if (!(await outbox.count().catch(() => 0))) return null;
  const report = await outbox.flush().catch(() => null);
  if (outbox !== box) return report;
  await loadQueued();
  if (report?.sent) reload().catch(() => {});
  return report;
}

/**
 * What Next left waiting on this device, sent while it is not on screen in Cronum Work (fresh.js
 * refreshDevice, before the copy is brought up to date). Only the module on screen is mounted on a
 * phone: a step logged without signal, then left for another module, waited until Next was opened
 * again on this device, days at times.
 *
 * Mounted in a window put away, its own outbox sends it, with all it does with an answer (a
 * refusal's toast, the real ids on screen and in the route), once it knows who is signed in; until
 * then it sends it itself when the server answers. Not mounted, the kit's sendWhileAway, under the
 * same lock and with the same request: only what goes through cleanly, in order, a provisional id
 * swapped as `created` does it in what waits and in the device's copies. The first change that
 * doesn't get a plain yes (a refusal, a conflict, no signal, the server busy) stays with the rest,
 * for Next to settle with the person in front when it is opened. Only when what waits is `user`'s,
 * whom the server says is signed in: another account's changes stay as they are, never sent.
 * → how many went.
 */
export async function sendLeft(user) {
  if (user?.id == null) return 0;
  if (box) {
    if (!ready || !sameId(state.user?.id, user.id)) return 0;
    return (await sendWaiting())?.sent ?? 0;
  }
  if (!sameId(await device.outboxOwner(), user.id)) return 0;
  const report = await sendWhileAway({
    local: nextLocal(), owner: user.id, send: request, idOf, onCreated: createdAway, lockName: LOCK,
  });
  return report.sent;
}

/** Signing out: what waits is forgotten (asked first, main.js leave). */
export async function dropQueued() {
  setQueued([]);
  await box?.clear().catch(() => {});
}

/** Changes that wait to be sent, not counting one a dialog is sending right now. */
export const unsent = () => Math.max(0, (state.pending || 0) - writing);

/* ---------------------------------- sending ---------------------------------- */

/** A change as the server takes it: the provisional ids it replaced already swapped, the change's id its Idempotency-Key. */
function request(op) {
  const out = withKnown(op);
  return sendWrite(out.method, out.path, forServer(out.body) ?? undefined, op.id);
}

async function send(op) {
  // Before the server has said whose the session is, nothing goes: it waits as without signal.
  if (!ready) throw new Offline();
  try {
    const answer = await request(op);
    if (state.offline) {
      state.offline = false;
      notify();
    }
    const waiter = waiters.get(op.id);
    if (waiter) Object.assign(waiter, { done: true, answer });
    forget(op);
    return answer;
  } catch (err) {
    if (err instanceof Offline) markOffline();
    throw err;
  }
}

/** The server refused a change: the dialog waiting on it says why; one sent later, a toast. */
function refused({ op, error }) {
  forget(op);
  hooks.onRefused?.();
  const waiter = waiters.get(op.id);
  if (waiter) {
    waiter.error = error;
    return;
  }
  const shown = [
    ...(Array.isArray(state.board) ? state.board : []), ...(state.overview?.projects || []),
    ...(state.project && !state.project.notFound ? [state.project] : []),
  ];
  const { kind, name } = describe(op, shown);
  const what = t(`offline.what.${kind}`, { name: name || t('offline.someProject') });
  toast(t('kit.offline.droppedWhat', { what, reason: errorMessage(error) }), { error: true });
  reload().catch(() => {});
}

/**
 * A provisional id is real now, and so is what its creation was born with: swapped in what waits
 * (the kit swapped the creation's own id; what it was born with, here) and in what this page holds.
 * → the [provisional, real] pairs.
 */
async function swapCreated({ op, tempId: from, id, answer }) {
  const pairs = [[from, id], ...createdIds(op, answer)];
  for (const [tmp, real] of pairs) known.set(tmp, real);
  await swapQueued(nextLocal(), pairs.slice(1)).catch(() => {});
  setQueued(queuedChanges().filter((o) => o.id !== op.id).map((o) => swapAll(o, pairs.map(([a, b]) => [a, String(b)]))));
  swapShown((data) => pairs.reduce((value, [tmp, real]) => swapValue(value, tmp, real), data));
  return pairs;
}

/** …and in the device's copies, each in its turn (device.js). */
const swapCopies = (pairs) => Promise.all(pairs.map(([tmp, real]) => device.swap(tmp, real)));

/** Sent while Next is away: what waits and the copies, before the next change goes and the copies are read again. */
const createdAway = async (made) => swapCopies(await swapCreated(made));

/** A provisional id is real now: swapped in what waits, on screen, in the copies and in the route. */
async function created(made) {
  const { tempId: from, id } = made;
  swapCopies(await swapCreated(made));
  if (state.route.view === 'project' && sameId(state.route.id, from)) {
    state.route = { ...state.route, id };
    place.replace(`#/p/${id}`);
  }
  notify();
}

/** No signal: said once, and the server is asked now and then whether it is back. */
function markOffline() {
  if (!state.offline) {
    state.offline = true;
    notify();
  }
  watchSignal();
}

/** Offline, the server is asked whether it is back, after a while, then less often. */
export function watchSignal() {
  probe.lost();
}

/* ---------------------------------- writing ---------------------------------- */

/**
 * A change: kept on the device, then sent. → `{ answer }`, what the server answered, or
 * `{ queued: true }` when it was kept for later (no signal): it is on screen already. A refusal
 * throws the server's error, and nothing of it stays.
 */
async function write(change) {
  if (!box) throw new Offline();
  const outbox = box;
  const sending = ready && !isOffline();
  if (sending) writing += 1;
  let op;
  try {
    op = await outbox.add(withKnown(change));
  } catch (err) {
    if (sending) writing -= 1;
    throw err;
  }
  setQueued([...queuedChanges(), op]);
  if (sending) {
    const waiter = { done: false, answer: undefined, error: null };
    waiters.set(op.id, waiter);
    // Its live notice will come back here too: the view is read again after the answer, so that
    // echo is let go (state.js ownEchoes).
    const echo = expectEcho(projectOfPath(change.path));
    try {
      // Another round already under way (or another tab's) may not reach it: a few rounds of its own.
      for (let round = 0; round < 3 && !waiter.done && !waiter.error; round++) {
        const report = await outbox.flush().catch(() => null);
        if (report) break;
      }
    } finally {
      waiters.delete(op.id);
      writing -= 1;
      if (waiter.done) echo.settle();
      else echo.cancel();
    }
    if (waiter.error) throw waiter.error;
    if (waiter.done) {
      hooks.onCount?.();
      return { answer: waiter.answer };
    }
  } else if (isOffline()) {
    watchSignal();
  }
  showQueued();
  hooks.onCount?.();
  return { queued: true };
}

const post = (path, body, creates = false) => write({ method: 'POST', path, body, ...(creates ? { tempId: tempId() } : {}) });
const patch = (path, body) => write({ method: 'PATCH', path, body });
const remove = (path) => write({ method: 'DELETE', path });

/** Next's writes, each through the outbox (the same routes as before, server/api.js). */
export const writes = {
  createProject: (data) => post('/api/projects', data, true),
  updateProject: (id, changes) => patch(`/api/projects/${id}`, changes),
  deleteProject: (id) => remove(`/api/projects/${id}`),
  // `close_project: true`, the project's last step; `close_branch: true`, its branch's (done).
  logStep: (projectId, data) => post(`/api/projects/${projectId}/entries`, data, true),
  updateEntry: (id, changes) => patch(`/api/entries/${id}`, changes),
  deleteEntry: (id) => remove(`/api/entries/${id}`),
  forkBranch: (projectId, data) => post(`/api/projects/${projectId}/branches`, data, true),
  // `{ status: 'open' | 'done' | 'abandoned', note }`, or `note` alone to correct a closed one's.
  updateBranch: (id, changes) => patch(`/api/branches/${id}`, changes),
  freeStep: (id) => remove(`/api/branches/${id}/working`),
};

/**
 * A write as a dialog makes it: the server's answer, or null when it was kept on the device for
 * later, which a toast says.
 */
export async function sent(writing) {
  const { answer, queued } = await writing;
  if (queued) {
    toast(t('kit.offline.queued'));
    return null;
  }
  return answer ?? {};
}
