/**
 * Who start-up draws for in Cronum Work (main.js start): Next draws the
 * frame and the open view from the device's copy before the server answers, and the shell already
 * knows who is signed in (`ctx.services.user()`). When it is someone else than the copy's person (the
 * session of whoever was here last ended while Next wasn't open, then another person signed in),
 * nothing of the copy is drawn, not even for the moment the server takes, nor the changes that
 * person left waiting, and the device forgets the copy. Mounted in the board's fake page
 * (board-dom.js), with the server's `me` held back so only what start-up draws first is seen.
 */
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

const ME = { id: 1, email: 'me@example.com', name: 'Me', prefs: {} };
const SOMEONE = { id: 2, email: 'someone@example.com', name: 'Someone', prefs: {} };

let page;
let main;
let state;
let device;
let local;
let mounted = null;
/** The server's answer to who is signed in, held back until the test lets it go. */
let answerMe = null;

before(async () => {
  page = installBoardDom();
  main = await import('../public/js/main.js');
  const stateModule = await import('../public/js/state.js');
  ({ state, device } = stateModule);
  local = stateModule.nextLocal();
  page.routes.set('/api/auth/me', () => new Promise((resolve) => { answerMe = resolve; }));
  page.routes.set(/^\//, { httpStatus: 404, body: { error: 'not_found' } });
});

const project = (id) => ({ id, name: `P${id}`, status: 'active', last_activity_at: '2026-11-10T10:00:00.000Z', branches: [{ id: id * 10, is_main: true, status: 'open', tip: { id: id * 100, next: 'Go on' } }], entries: [] });

/** ME's copy of the board, and a change ME left waiting. */
beforeEach(async () => {
  await device.forget({ outbox: true });
  await device.save(ME, 'board:open', JSON.stringify([project(1)]));
  await device.save(ME, 'nav', JSON.stringify({ groups: [], projects: [{ id: 1, name: 'P1' }] }));
  await local.put('outbox', 'k0001', { id: 'op-1', method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' }, ts: Date.now() });
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  answerMe?.({ user: null });
  answerMe = null;
  state.user = null;
  state.board = null;
  state.nav = null;
});

/** A window of Cronum Work's shell, whose shell says `user` is signed in. */
function windowFor(user) {
  const root = page.document.createElement('div');
  page.document.body.append(root);
  const ctx = {
    route: () => '#/', navigate() {}, onRoute() {}, active: () => true, retitle() {},
    services: { user: () => user, theme: { set() {} }, language: { current: () => 'en', onChange() {} } },
    signal: new AbortController().signal,
  };
  return { root, ctx };
}

/** What Next drew in its window, but the dot's bubble it hangs there as it mounts (graph.js). */
const drawn = (root) => root.children.filter((node) => !node.classList.contains('bubble'));

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

test('the shell says someone else is signed in: nothing of the copy is drawn, and the device forgets it', async () => {
  const { root, ctx } = windowFor(SOMEONE);
  mounted = main.mount(root, ctx);
  await settle();
  assert.ok(answerMe, 'the server is being asked who is signed in');
  assert.deepEqual(drawn(root), [], 'no frame, no board');
  assert.equal(state.user, null);
  assert.equal(state.board, null);
  assert.equal(state.nav, null, 'nor the sidebar');
  const { queuedChanges } = await import('../public/js/state.js');
  assert.deepEqual(queuedChanges(), [], 'nor the changes ME left, drawn on top');
  assert.equal(await device.start('board:open'), null, 'the copy is forgotten');
  assert.equal(await local.count('outbox'), 1, 'what waits stays until the new session claims it (adopt)');
});

test('the same person, or a shell that doesn’t say: the copy is drawn while the server is asked', async () => {
  for (const user of [ME, null]) {
    await device.save(ME, 'board:open', JSON.stringify([project(1)]));
    const { root, ctx } = windowFor(user);
    mounted = main.mount(root, ctx);
    await settle();
    assert.deepEqual(state.user, ME, `drawn for ME (shell says ${user?.id ?? 'nothing'})`);
    assert.deepEqual(state.board?.map((p) => p.id), [1]);
    assert.ok(drawn(root).length > 0, 'the frame is there');
    mounted.unmount();
    mounted = null;
    answerMe?.({ user: null });
    answerMe = null;
    await settle();
    state.user = null;
    state.board = null;
  }
});
