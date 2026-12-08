/**
 * An IndexedDB that never opens (an upgrade another tab blocks, a browser's bug): Next's start
 * waited for the device's copy with nothing on screen, for good. With the kit's patience (local.js
 * LOCAL_PATIENCE_MS, state.js nextLocal) it goes on as if the device kept nothing, and draws what
 * the server says. Mounted in the board's fake page (board-dom.js), as a window of Cronum Work.
 *
 *   npm test (node --test test/hung-device.test.js for this alone)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

const ME = { id: 1, email: 'me@example.com', name: 'Me', prefs: { lang: 'en' } };
const BOARD = '/api/projects?status=open&limit=40&days=60';
const project = (id) => ({ id, name: `P${id}`, status: 'active', last_activity_at: '2026-11-10T10:00:00.000Z', branches: [{ id: id * 10, is_main: true, status: 'open', tip: { id: id * 100, next: 'Go on' } }], entries: [] });

let page;
let main;
let state;
let opens = 0;

before(async () => {
  page = installBoardDom();
  // Asked to open, it never answers: no success, no error, no `blocked`.
  globalThis.indexedDB = { open: () => { opens += 1; return {}; } };
  main = await import('../public/js/main.js');
  ({ state } = await import('../public/js/state.js'));
  page.routes.set('/api/auth/me', { user: ME });
  page.routes.set('/api/project-groups', { groups: [], projects: [{ id: 1, name: 'P1' }] });
  page.routes.set(BOARD, [project(1)]);
  page.routes.set('/api/invitations', { invitations: [] });
  page.routes.set(/^\//, { httpStatus: 404, body: { error: 'not_found' } });
});

after(() => { delete globalThis.indexedDB; });

test('a device that never opens: the board the server gives is drawn after the kit’s patience, not waited for good', async () => {
  const root = page.document.createElement('div');
  page.document.body.append(root);
  const ctx = {
    route: () => '#/', navigate() {}, onRoute() {}, active: () => true, retitle() {},
    services: { user: () => ME, theme: { set() {} }, language: { current: () => 'en', onChange() {} } },
    signal: new AbortController().signal,
  };
  const at = Date.now();
  const mounted = main.mount(root, ctx);
  while (state.board == null && Date.now() - at < 10000) await new Promise((resolve) => { setTimeout(resolve, 20); });
  const took = Date.now() - at;
  assert.deepEqual(state.board?.map((p) => p.id), [1], 'the server’s board');
  assert.equal(state.user?.id, ME.id, 'and its session started');
  assert.ok(took < 6000, `in a few seconds (${took} ms)`);
  assert.equal(opens, 1, 'one open asked, the one still waited for behind the page');
  mounted.unmount();
});
