/**
 * What the start asks the server, and when (main.js start and join):
 * with someone likely signed in (the copy's person, or the shell's), the open view's first reads
 * (the sidebar, the board, its invitations) go with the question of who it is, not after its
 * answer, and the reload of the start takes their answers instead of asking again. The install's
 * settings (/api/auth/config) are asked only when something needs them: the sign-in screen, likely
 * when nobody is known here, or Settings. Mounted in the board's fake page (board-dom.js), with the
 * server's `me` held back.
 */
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installBoardDom } from './board-dom.js';

const ME = { id: 1, email: 'me@example.com', name: 'Me', prefs: { lang: 'en' } };
const BOARD = '/api/projects?status=open&limit=40&days=60';

let page;
let main;
let state;
let device;
let mounted = null;
/** The server's answer to who is signed in, held back until the test lets it go. */
let answerMe = null;
/** Every GET asked, in order. */
let asked = [];

const project = (id) => ({ id, name: `P${id}`, status: 'active', last_activity_at: '2026-11-10T10:00:00.000Z', branches: [{ id: id * 10, is_main: true, status: 'open', tip: { id: id * 100, next: 'Go on' } }], entries: [] });

before(async () => {
  page = installBoardDom();
  main = await import('../public/js/main.js');
  ({ state, device } = await import('../public/js/state.js'));
  const record = (answer) => (route, { method }) => {
    if (method === 'GET') asked.push(route);
    return typeof answer === 'function' ? answer() : answer;
  };
  page.routes.set('/api/auth/me', record(() => new Promise((resolve) => { answerMe = resolve; })));
  page.routes.set('/api/auth/config', record({ provider: 'local', app: { languages: ['en'] } }));
  page.routes.set('/api/project-groups', record({ groups: [], projects: [{ id: 1, name: 'P1' }, { id: 2, name: 'P2' }] }));
  page.routes.set(BOARD, record([project(1), project(2)]));
  page.routes.set('/api/invitations', record({ invitations: [] }));
  page.routes.set(/^\//, record({ httpStatus: 404, body: { error: 'not_found' } }));
});

beforeEach(async () => {
  asked = [];
  await device.forget({ outbox: true });
});

afterEach(async () => {
  mounted?.unmount();
  mounted = null;
  answerMe?.({ user: null });
  answerMe = null;
  await settle();
  state.user = null;
  state.board = null;
  state.nav = null;
  state.config = null;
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

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const count = (route) => asked.filter((r) => r === route).length;

test('someone likely signed in: the board, the sidebar and the invitations are asked with `me`, once, and no install settings', async () => {
  let first = true;
  for (const [copy, shell] of [[true, ME], [false, ME], [true, null]]) {
    asked = [];
    if (copy) await device.save(ME, 'board:open', JSON.stringify([project(1)]));
    else await device.forget({ outbox: true });
    const { root, ctx } = windowFor(shell);
    mounted = main.mount(root, ctx);
    await settle();
    const what = `copy ${copy}, shell ${shell?.id ?? 'says nothing'}`;
    assert.ok(answerMe, `the server is being asked who is signed in (${what})`);
    for (const route of ['/api/project-groups', BOARD]) {
      assert.equal(count(route), 1, `${route} asked before \`me\` answers (${what})`);
    }
    // The invitations are asked the first time only (state.js invitationsAsked), here too.
    const invitations = count('/api/invitations');
    if (first) assert.equal(invitations, 1, 'the invitations asked before `me` answers');
    answerMe({ user: ME });
    answerMe = null;
    await settle();
    assert.deepEqual(state.user?.id, ME.id);
    assert.deepEqual(state.board?.map((p) => p.id), [1, 2], `the server's board, from the answer read ahead (${what})`);
    for (const route of ['/api/auth/me', '/api/project-groups', BOARD]) {
      assert.equal(count(route), 1, `${route} asked once (${what}): ${asked.join(', ')}`);
    }
    assert.equal(count('/api/invitations'), invitations, `the invitations not asked again (${what})`);
    first = false;
    assert.equal(count('/api/auth/config'), 0, `no install settings at start (${what})`);
    mounted.unmount();
    mounted = null;
    await settle();
  }
});

test('nobody known here (no copy, no shell): only `me`, with the install settings the sign-in screen needs', async () => {
  const { root, ctx } = windowFor(null);
  mounted = main.mount(root, ctx);
  await settle();
  assert.ok(answerMe, 'the server is being asked who is signed in');
  assert.deepEqual(asked.filter((r) => r.startsWith('/api/') && r !== '/api/auth/me'), ['/api/auth/config'], asked.join(', '));
});

test('Settings ask the install settings the first time they open, with their code', () => {
  const code = readFileSync(new URL('../public/js/main.js', import.meta.url), 'utf8');
  const opener = code.slice(code.indexOf('async function settings('), code.indexOf('async function leave('));
  assert.match(opener, /await Promise\.all\(\[import\('\.\/settings\.js'\), installConfig\(\)\]\)/);
});
