/**
 * Next put away in Cronum Work (its window paused) asks for nothing when the page comes back into
 * sight: nobody sees it. It asks once it is shown again (resume), what it skipped. Not put away, it asks as always. Mounted in the board's fake page (board-dom.js).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

const ME = { id: 1, email: 'me@example.com', name: 'Me', prefs: {} };
const BOARD = '/api/projects?status=open&limit=40&days=60';
const project = (id) => ({ id, name: `P${id}`, status: 'active', last_activity_at: '2026-11-10T10:00:00.000Z', branches: [{ id: id * 10, is_main: true, status: 'open', tip: { id: id * 100, next: 'Go on' } }], entries: [] });

let page;
let main;
let mounted;
const asked = [];
const heard = {};

before(async () => {
  page = installBoardDom();
  main = await import('../public/js/main.js');
  page.routes.set('/api/auth/me', { user: ME });
  page.routes.set(BOARD, (route) => { asked.push(route); return [project(1)]; });
  page.routes.set('/api/project-groups', { groups: [], projects: [] });
  page.routes.set(/^\//, { httpStatus: 404, body: { error: 'not_found' } });
  // The page's own listeners, to tell it it is in sight again.
  const listen = page.document.addEventListener;
  page.document.addEventListener = (type, fn, options) => {
    (heard[type] ??= []).push(fn);
    return listen.call(page.document, type, fn, options);
  };
});

after(() => mounted?.unmount());

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const backInSight = () => { page.document.visibilityState = 'visible'; for (const fn of heard.visibilitychange || []) fn(); };

test('put away, the page back in sight asks for nothing; shown again, it asks once', async () => {
  const root = page.document.createElement('div');
  page.document.body.append(root);
  mounted = main.mount(root, {
    route: () => '#/', navigate() {}, onRoute() {}, active: () => true, retitle() {},
    services: { user: () => ME, theme: { set() {} }, language: { current: () => 'en', onChange() {} } },
    signal: new AbortController().signal,
  });
  await settle();
  assert.ok(asked.length >= 1, 'the board was asked at the start');
  assert.ok(heard.visibilitychange?.length, 'it listens for the page coming back');

  asked.length = 0;
  backInSight();
  await settle();
  assert.deepEqual(asked, [BOARD], 'on screen: asked, as always');

  asked.length = 0;
  mounted.pause();
  backInSight();
  backInSight();
  await settle();
  assert.deepEqual(asked, [], 'put away: nothing');
  mounted.resume();
  await settle();
  assert.deepEqual(asked, [BOARD], 'shown again: once');

  asked.length = 0;
  mounted.pause();
  mounted.resume();
  await settle();
  assert.deepEqual(asked, [], 'put away and shown with nothing skipped: nothing');
});
