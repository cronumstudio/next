/**
 * Offline, Next asks whether the server is back through the kit's one question (suite-core
 * web/signal.js): after 3 s, then twice as long while still offline,
 * an HTTP error is an answer and Next is told (onBack); closed, nothing more is asked.
 */
import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

let state;
let offline;
before(async () => {
  installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  offline = await import('../public/js/offline.js');
});

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('offline: /version after 3 s, then 6 s; a 503 is a server that answers, and Next hears it is back', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; offline.closeOutbox(); state.offline = false; });
  const asked = [];
  let up = false;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    if (!up) throw new TypeError('Failed to fetch');
    return new Response('{"error":"unavailable"}', { status: 503, headers: { 'content-type': 'application/json' } });
  };
  let backs = 0;
  offline.openOutbox({ onBack: () => { backs += 1; } });
  state.offline = true;
  offline.watchSignal();
  mock.timers.tick(2999);
  await settle();
  assert.equal(asked.filter((u) => u.endsWith('/version')).length, 0);
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.filter((u) => u.endsWith('/version')).length, 1);
  up = true;
  mock.timers.tick(6000);
  await settle();
  assert.equal(asked.filter((u) => u.endsWith('/version')).length, 2);
  assert.equal(backs, 1);
});

test('no longer offline, a question without an answer is not asked again; closed, nothing is', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; offline.closeOutbox(); state.offline = false; });
  let asked = 0;
  globalThis.fetch = async () => { asked += 1; throw new TypeError('Failed to fetch'); };
  offline.openOutbox({});
  state.offline = false;
  offline.watchSignal();
  mock.timers.tick(3000);
  await settle();
  assert.equal(asked, 1);
  mock.timers.tick(60000);
  await settle();
  assert.equal(asked, 1, 'not offline any more: not asked again');
  state.offline = true;
  offline.watchSignal();
  offline.closeOutbox();
  mock.timers.tick(60000);
  await settle();
  assert.equal(asked, 1, 'closed: nothing asked');
});
