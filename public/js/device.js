/**
 * What Next keeps on this device of the last views it showed, and whose they
 * were: on opening, the frame and the view come from here at once, before
 * any answer from the server, and are drawn again in place when it answers.
 * Going from another module of Cronum Work to Next showed the frame first and
 * the projects a moment later, two jumps; with the copy the first paint is
 * already the whole page. Without network, it is what can still be read.
 *
 * In the kit's device store (suite/local.js, IndexedDB `next-local`): a board
 * of every open project with its latest steps doesn't fit well in
 * localStorage, which in Cronum Work all the modules share.
 *
 * Every copy belongs to the person who saw it (`meta.user`, the account as the
 * server last gave it): a view is only given back to that same person, a copy
 * saved for someone else wipes the previous one's first, and signing out (or a
 * session the server no longer knows) forgets it all.
 *
 * The changes made without signal (the kit's outbox, in the same store) belong to someone too
 * (`meta.outbox-owner`): another person's are never sent as someone else's. A copy saved for a
 * different person, or a session that starts for one (`claim`), lets another person's changes go
 * first, and all they left with them. A session gone forgets the views but keeps whose the outbox
 * is, so the same person signing in again still sends what they left; signing out forgets it too
 * (`forget({ outbox: true })`). Those rules are the kit's, the same in every module that draws from
 * its copy (local.js createDeviceCopy, reached through the store: `deviceCopy`).
 *
 * What a view is kept as is the caller's: state.js keeps the text the server sent, which is
 * cheaper to keep and to read back than the objects, and says whether the next answer is new.
 *
 * It imports nothing: main.js hands it the kit's store, a test an in-memory one.
 */

/** Whose the changes waiting in the outbox are. */
const OUTBOX_OWNER = 'outbox-owner';

/** The kit's rules of whose the copy is, on Next's records: the account in `meta.user`, the views in `views`. */
const whose = (s) => s.deviceCopy({ stores: ['views'], outbox: OUTBOX_OWNER });

/** The provisional ids the server replaced lately, [provisional, real]: a route may still name one. */
const SWAPPED = 'swapped';
const SWAPPED_KEPT = 20;

/** How many views are kept: the board, the overview and the projects opened last. */
export const KEPT_VIEWS = 12;

/** The name a view is kept under: what it shows, with the filter or the period it shows it with. */
export function viewKey(route, { filter = 'open', days = 30 } = {}) {
  if (route?.view === 'project') return `project:${route.id}`;
  if (route?.view === 'overview') return `overview:${days}`;
  return `board:${filter}`;
}

/**
 * @param {Function} open  → the kit's store (state.js nextLocal, a test's memoryLocal), opened on
 *                         first use; one that throws (a private window without IndexedDB) leaves no copy
 */
export function createDevice(open, { max = KEPT_VIEWS } = {}) {
  let store = null;
  const local = () => {
    store ??= Promise.resolve().then(open);
    return store;
  };
  // One write after another, in the order they were asked: a copy saved while it was being
  // forgotten must not come back after it.
  let queue = Promise.resolve();
  const later = (work) => {
    const run = queue.then(async () => work(await local()));
    queue = run.catch(() => {});
    return run.catch(() => null);
  };
  let closed = false;

  /** The account the copy belongs to, or null: also when the device doesn't answer in time. */
  async function user() {
    try {
      await queue;
      return await whose(await local()).account();
    } catch { return null; }
  }

  /** A view kept for `userId`, or null. */
  async function read(key, userId) {
    if (userId == null) return null;
    try {
      const owner = await user();
      if (owner?.id !== userId) return null;
      return (await (await local()).get('views', key)) ?? null;
    } catch { return null; }
  }

  /** What start-up draws from: the person of last time and their copy of the view asked for (or null), or nothing. */
  async function start(key) {
    const owner = await user();
    if (!owner) return null;
    return { user: owner, data: await read(key, owner.id) };
  }

  /** Keeps a view for `person` (the account as the server gave it); someone else's copy goes first. */
  function save(person, key, data) {
    if (closed || person?.id == null || data == null) return Promise.resolve(null);
    return later(async (s) => {
      if (closed) return;
      const owner = await s.get('meta', 'user');
      await whose(s).claim(person);
      await s.put('meta', 'user', person);
      await s.put('views', key, data);
      const recent = [key, ...((owner?.id === person.id && await s.get('meta', 'recent')) || []).filter((k) => k !== key)];
      for (const old of recent.slice(max)) await s.delete('views', old);
      await s.put('meta', 'recent', recent.slice(0, max));
    });
  }

  /** The views kept for `userId`, the one seen last first; null when the copy is someone else's, or nobody's. */
  async function kept(userId) {
    if (userId == null) return null;
    try {
      await queue;
      const s = await local();
      if ((await s.get('meta', 'user'))?.id !== userId) return null;
      return (await s.get('meta', 'recent')) || [];
    } catch { return null; }
  }

  /**
   * A newer copy of a view `person` keeps, brought while Next is not on screen (fresh.js): written
   * only if the copy is still theirs and still keeps that view, and the order the views were seen
   * in stays. Never wipes anything. `unless(kept, waiting)`: the copy as it is kept and the changes
   * waiting in the outbox, asked when some wait; true leaves the copy as it is (it may carry them).
   * → whether it was written.
   */
  function refresh(person, key, data, { unless = null } = {}) {
    if (closed || person?.id == null || data == null) return Promise.resolve(false);
    return later(async (s) => {
      if (closed || (await s.get('meta', 'user'))?.id !== person.id) return false;
      if (!((await s.get('meta', 'recent')) || []).includes(key)) return false;
      const waiting = s.entries ? (await s.entries('outbox')).map(([, op]) => op) : [];
      if (waiting.length && unless?.(await s.get('views', key), waiting)) return false;
      await s.put('views', key, data);
      return true;
    }).then(Boolean);
  }

  /**
   * A session started for `person` (the server said who it is): before anything in the outbox is
   * sent, it is theirs, or it goes. Done even when the device answers late, before anything after it.
   */
  function claim(person) {
    if (closed || person?.id == null) return Promise.resolve(null);
    return later(async (s) => whose(s).claim(person));
  }

  /**
   * Whose the changes waiting in the outbox are (kept before the outbox had an owner, the copy's
   * person's), or null: nobody's that is known. Nothing waiting is sent for anyone else.
   */
  async function outboxOwner() {
    try {
      await queue;
      return await whose(await local()).outboxOwner();
    } catch { return null; }
  }

  /**
   * A provisional id the server replaced with its own (offline.js): swapped in every copy kept, and
   * a project kept under it is kept under the real one. The pair is remembered a while: Next sent
   * while it was not on screen (fresh.js) and the route Cronum Work kept for its window still names
   * the provisional project, which start-up takes to the real one (`realId`).
   */
  function swap(from, to) {
    if (closed) return Promise.resolve(null);
    const quoted = JSON.stringify(from);
    const real = JSON.stringify(to);
    const rename = (key) => (key === `project:${from}` ? `project:${to}` : key);
    return later(async (s) => {
      const recent = (await s.get('meta', 'recent')) || [];
      for (const key of recent) {
        const kept = await s.get('views', key);
        if (kept == null) continue;
        const was = typeof kept === 'string' ? kept : JSON.stringify(kept);
        const now = was.split(quoted).join(real);
        if (now === was && rename(key) === key) continue;
        if (rename(key) !== key) await s.delete('views', key);
        await s.put('views', rename(key), now);
      }
      await s.put('meta', 'recent', recent.map(rename));
      const swapped = ((await s.get('meta', SWAPPED)) || []).filter(([tmp]) => tmp !== from);
      await s.put('meta', SWAPPED, [[from, to], ...swapped].slice(0, SWAPPED_KEPT));
    });
  }

  /** The real id the server gave a provisional one lately (swap), or null. */
  async function realId(from) {
    try {
      await queue;
      const pair = ((await (await local()).get('meta', SWAPPED)) || []).find(([tmp]) => tmp === from);
      return pair ? pair[1] : null;
    } catch { return null; }
  }

  /** The account changed (Settings, another tab): kept with the copy, if the copy is theirs. */
  function remember(person) {
    if (closed || person?.id == null) return Promise.resolve(null);
    return later(async (s) => {
      const owner = await s.get('meta', 'user');
      if (owner?.id === person.id) await s.put('meta', 'user', person);
    });
  }

  /**
   * Forgets everything: whose it was and what was seen. `{ close: true }` on signing out (or a
   * session gone): nothing is kept again in this page, not even a view that was still on its way.
   * The changes waiting stay, with whose they are, unless `{ outbox: true }` (signing out).
   */
  function forget({ close = false, outbox = false } = {}) {
    if (close) closed = true;
    return later(async (s) => whose(s).forget({ outbox }));
  }

  return { user, read, start, save, kept, refresh, remember, claim, outboxOwner, swap, realId, forget };
}
