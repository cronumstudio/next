/**
 * The public page (shared-page.js), drawn in the board's fake page (board-dom.js) with no
 * dictionary, its server answered by the test and its clock the test's:
 * - it reads the project again every minute while it is in sight, and at once when it comes back
 *   into sight, drawing again only when something changed;
 * - a server that fails a moment says it couldn't load, with a retry, and never that the page is
 *   gone, which only a 404 says; a frame its owner's plan doesn't allow is told by its error's
 *   code.
 */
import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

const TOKEN = 'A'.repeat(32);
let page;
let root;
let answer;
const asked = [];
/** What the page listens to on its document: the fake one keeps none. */
const heard = {};

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const data = (next) => ({
  project: { id: 1, name: 'Garden', icon: null, color: 'olive', status: 'active', created_at: '2026-10-01T10:00:00.000Z', last_activity_at: '2026-11-01T10:00:00.000Z', owner: null, entries_count: 1, steps_count: 1 },
  branches: [{ id: 10, name: null, is_main: true, status: 'open', parent_id: null, fork_entry_id: null, entries_count: 1, created_at: '2026-10-01T10:00:00.000Z', closed_at: null, last_at: '2026-11-01T10:00:00.000Z', next, next_summary: null, tip: { id: 100, branch_id: 10, date: '2026-11-01T10:00:00.000Z', done_title: 'Beds dug', done: '', next, next_summary: '' } }],
  entries: [{ id: 100, branch_id: 10, date: '2026-11-01T10:00:00.000Z', done_title: 'Beds dug', done: '', next, next_summary: '' }],
});
const said = () => root.textContent;

before(async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  page = installBoardDom();
  root = document.createElement('main');
  document.body.append(root);
  document.getElementById = (id) => (id === 'page' ? root : null);
  document.addEventListener = (type, fn) => { (heard[type] ??= []).push(fn); };
  document.head = document.createElement('head');
  globalThis.location.search = `?p=${TOKEN}`;
  window.self = window;
  window.top = window;
  window.scrollY = 0;
  answer = data('Plant the beans');
  page.routes.set(`/api/public/${TOKEN}`, (route) => {
    asked.push(route);
    return typeof answer === 'function' ? answer() : answer;
  });
  await import('../public/js/shared-page.js');
  await settle();
});

test('it shows the project, and a minute later reads it again, drawing only what changed', async () => {
  assert.equal(asked.length, 1);
  assert.match(said(), /Plant the beans/);
  const drawn = root.children[0];
  mock.timers.tick(60_000);
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(root.children[0], drawn, 'the same answer draws nothing');
  answer = data('Water them');
  mock.timers.tick(60_000);
  await settle();
  assert.equal(asked.length, 3);
  assert.match(said(), /Water them/);
});

test('hidden, it asks nothing; back in sight, it asks at once', async () => {
  document.visibilityState = 'hidden';
  mock.timers.tick(180_000);
  await settle();
  assert.equal(asked.length, 3);
  document.visibilityState = 'visible';
  for (const fn of heard.visibilitychange || []) fn();
  await settle();
  assert.equal(asked.length, 4);
});

test('a server failing a moment leaves the project as it was; a 404 says it is gone', async () => {
  answer = { httpStatus: 503, body: { error: 'unavailable' } };
  mock.timers.tick(60_000);
  await settle();
  assert.match(said(), /Water them/, 'still the project');
  answer = { httpStatus: 404, body: { error: 'public_not_found' } };
  mock.timers.tick(60_000);
  await settle();
  assert.match(said(), /kit\.public\.goneTitle/);
  answer = data('Back again');
  mock.timers.tick(60_000);
  await settle();
  assert.match(said(), /Back again/, 'turned on again with the same link? it shows again');
});

test('failing with no project on screen, it says it couldn’t load, never that it is gone, with a retry', async () => {
  answer = { httpStatus: 404, body: { error: 'public_not_found' } };
  mock.timers.tick(60_000);
  await settle();
  answer = { httpStatus: 429, body: { error: 'rate_limited' } };
  mock.timers.tick(60_000);
  await settle();
  assert.match(said(), /shared\.failedTitle/);
  assert.doesNotMatch(said(), /kit\.public\.goneTitle/);
  answer = data('Retried');
  const retry = root.querySelectorAll('button').find((b) => b.textContent === 'kit.retry');
  retry.dispatch('click');
  await settle();
  assert.match(said(), /Retried/);
});

test('refused only for its code: a frame its owner’s plan doesn’t allow', async () => {
  answer = { httpStatus: 403, body: { error: 'embed_not_allowed' } };
  mock.timers.tick(60_000);
  await settle();
  assert.match(said(), /kit\.public\.cantEmbed/);
});
