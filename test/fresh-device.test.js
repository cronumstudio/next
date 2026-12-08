/**
 * What Cronum Work's shell asks of Next while it is not on screen (main.js refreshDevice, fresh.js):
 * the copy on the device brought up to date with the reads the views make, only the views it keeps,
 * only for the person it belongs to, never without signal, and never over a view the changes
 * waiting in the outbox touch. Before that, what Next left waiting in its outbox goes (offline.js
 * sendLeft): through Next's own outbox when it is mounted, else the kit's
 * sendWhileAway, only what goes cleanly and only the signed-in account's. Run in a fake page
 * (board-dom.js) whose server the test answers, on the device store in memory (no IndexedDB there).
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

const ME = { id: 1, email: 'me@example.com', name: 'Me' };
const SOMEONE = { id: 2, email: 'someone@example.com', name: 'Someone' };

let page;
let refreshDevice;
let device;
let local;
let state;
let offline;
const requested = [];
/** The writes the server got: { route, method, body, key } (the Idempotency-Key). */
const writes = [];
/** What the server says now: changed between the copy and the call. A write's answer under `<METHOD> <route>`. */
const server = {};

const project = (id, next) => ({ id, name: `P${id}`, status: 'active', last_activity_at: '2026-10-29T10:00:00.000Z', branches: [{ id: id * 10, is_main: true, status: 'open', tip: { id: id * 100, next } }], entries: [] });
const kept = (key) => local.get('views', key);
const parsed = async (key) => {
  const value = await kept(key);
  return typeof value === 'string' ? JSON.parse(value) : value;
};

before(async () => {
  page = installBoardDom();
  ({ refreshDevice } = await import('../public/js/main.js'));
  const stateModule = await import('../public/js/state.js');
  ({ device, state } = stateModule);
  local = stateModule.nextLocal();
  offline = await import('../public/js/offline.js');
  const answer = (route, { method = 'GET', body, headers = {} } = {}) => {
    if (method !== 'GET') {
      writes.push({ route, method, body, key: headers['Idempotency-Key'] });
      return server[`${method} ${route}`] ?? { httpStatus: 404, body: { error: 'project_not_found' } };
    }
    requested.push(route);
    return server[route] ?? { httpStatus: 404, body: { error: 'project_not_found' } };
  };
  page.routes.set(/^\/api\//, answer);
});

/** The copy as it was left: the board, the overview and two projects, seen by ME, with what was true then. */
beforeEach(async () => {
  globalThis.navigator.onLine = true;
  await device.forget();
  await local.clear('outbox');
  await device.save(ME, 'overview:30', JSON.stringify({ projects: [project(1, 'Old')] }));
  await device.save(ME, 'project:2', JSON.stringify(project(2, 'Old')));
  await device.save(ME, 'project:1', JSON.stringify(project(1, 'Old')));
  await device.save(ME, 'board:open', JSON.stringify([project(1, 'Old'), project(2, 'Old')]));
  for (const route of Object.keys(server)) delete server[route];
  Object.assign(server, {
    '/api/projects?status=open&limit=40&days=60': [project(1, 'New'), project(2, 'New')],
    '/api/projects/1?limit=40&days=60': project(1, 'New'),
    '/api/projects/2?limit=40&days=60': project(2, 'New'),
    '/api/overview?days=30': { projects: [project(1, 'New')] },
  });
  requested.length = 0;
  writes.length = 0;
});

test('another person signed in: nothing is asked and nothing is written, nor wiped', async () => {
  const before = await kept('board:open');
  assert.deepEqual(await refreshDevice({ wait: 0, user: SOMEONE }), []);
  assert.deepEqual(await refreshDevice({ wait: 0, user: SOMEONE, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] }), []);
  assert.deepEqual(requested, []);
  assert.equal(await kept('board:open'), before);
  assert.deepEqual((await device.start('board:open')).user, ME, 'the copy is still ME\'s');
  // Nobody's copy (signed out): nothing either.
  await device.forget();
  assert.deepEqual(await refreshDevice({ wait: 0, user: ME }), []);
  assert.deepEqual(requested, []);
});

test('with no notices, every view kept is asked again and written, in the order they were seen', async () => {
  const recent = await local.get('meta', 'recent');
  const written = await refreshDevice({ wait: 0, user: ME });
  assert.deepEqual(written, ['board:open', 'project:1', 'project:2', 'overview:30']);
  // A project's own view as the board has it, fitted into its copy: never its whole history.
  assert.deepEqual(requested, ['/api/projects?status=open&limit=40&days=60', '/api/projects/1?limit=40&days=60', '/api/projects/2?limit=40&days=60', '/api/overview?days=30']);
  assert.equal((await parsed('board:open'))[0].branches[0].tip.next, 'New');
  assert.equal((await parsed('project:2')).branches[0].tip.next, 'New');
  assert.equal((await parsed('overview:30')).projects[0].branches[0].tip.next, 'New');
  assert.deepEqual(await local.get('meta', 'recent'), recent, 'what was seen last stays first');
});

test('notices naming a project: that project asked once, as the board has it, and fitted into the board and its view', async () => {
  server['/api/projects/1?limit=40&days=60'] = { ...project(1, 'New'), last_activity_at: '2026-10-29T09:00:00.000Z' };
  const written = await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '7', data: { project_id: 1 } }, { event: 'change', id: '8', data: { project_id: 1 } }] });
  assert.deepEqual(written, ['board:open', 'project:1', 'overview:30']);
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60'], 'no board nor overview asked whole, no whole history');
  const board = await parsed('board:open');
  assert.deepEqual(board.map((p) => [p.id, p.branches[0].tip.next]), [[2, 'Old'], [1, 'New']], 'where its activity puts it');
  assert.equal((await parsed('project:1')).branches[0].tip.next, 'New');
  assert.equal((await parsed('project:2')).branches[0].tip.next, 'Old');
  assert.equal((await parsed('overview:30')).projects[0].branches[0].tip.next, 'New');
  // A notice that names no project (the person's own account): the board alone, whole.
  requested.length = 0;
  assert.deepEqual(await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '8', data: {} }] }), ['board:open']);
  assert.deepEqual(requested, ['/api/projects?status=open&limit=40&days=60']);
  // One naming a project the copy keeps no view of: asked, in case it comes onto the board.
  requested.length = 0;
  server['/api/projects/99?limit=40&days=60'] = { ...project(99, 'Shared'), last_activity_at: '2026-10-30T10:00:00.000Z' };
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '9', data: { project_id: 99 } }] });
  assert.deepEqual(requested, ['/api/projects/99?limit=40&days=60']);
  assert.deepEqual((await parsed('board:open')).map((p) => p.id), [99, 2, 1]);
  // A link that changed names no project, and nothing kept is drawn from it: nothing is asked
  // (with a project's notice, only that project).
  requested.length = 0;
  const link = { event: 'links', id: '10', data: { ref: 'next:step:100', link: 3 } };
  assert.deepEqual(await refreshDevice({ user: ME, events: [link, link] }), []);
  assert.deepEqual(requested, []);
  await refreshDevice({ user: ME, events: [link, { event: 'change', id: '11', data: { project_id: 1 } }] });
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60']);
});

test('every board kept takes the project by its own filter; one gone leaves them and its view says so', async () => {
  await device.save(ME, 'board:all', JSON.stringify([project(1, 'Old'), project(2, 'Old')]));
  server['/api/projects/2?limit=40&days=60'] = { ...project(2, 'Done'), status: 'closed' };
  delete server['/api/projects/1?limit=40&days=60'];
  requested.length = 0;
  const written = await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 2 } }, { event: 'change', id: '2', data: { project_id: 1 } }] });
  assert.deepEqual(requested, ['/api/projects/2?limit=40&days=60', '/api/projects/1?limit=40&days=60'], 'each one once, for every board');
  assert.deepEqual(written, ['board:all', 'board:open', 'project:1', 'project:2', 'overview:30']);
  assert.deepEqual((await parsed('board:open')).map((p) => p.id), [], 'closed leaves the open board, and 1 is gone');
  assert.deepEqual((await parsed('overview:30')).projects, [], 'and the overview, which shows the open ones');
  assert.deepEqual((await parsed('board:all')).map((p) => [p.id, p.status]), [[2, 'closed']]);
  assert.deepEqual(await parsed('project:1'), { notFound: true, id: 1 });
  assert.equal((await parsed('project:2')).status, 'closed');
});

test("a project's own view keeps its older history; its latest entries are the server's", async () => {
  const entry = (id, day, done) => ({ id, branch_id: 10, date: `2026-${day}T10:00:00.000Z`, done_title: done, done, next: 'Go on' });
  // Kept: its whole history, 50 entries, the last of them edited since and one of the latest deleted.
  const all = Array.from({ length: 50 }, (_, i) => entry(i + 1, `09-${String(1 + Math.floor(i / 2)).padStart(2, '0')}`, `Step ${i + 1}`));
  await device.save(ME, 'project:1', JSON.stringify({ ...project(1, 'Old'), entries: all, entries_count: 50 }));
  // Now: 51 entries; the board's read gives the latest 40 (11 to 51, without 30, deleted) and the tip.
  const latest = [...all.slice(10).filter((e) => e.id !== 30), entry(51, '10-01', 'Step 51')];
  latest[latest.length - 2] = { ...latest[latest.length - 2], done: 'Edited' };
  server['/api/projects/1?limit=40&days=60'] = { ...project(1, 'New'), entries: latest, entries_count: 50 };
  requested.length = 0;
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  const kept = await parsed('project:1');
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60']);
  assert.equal(kept.branches[0].tip.next, 'New');
  assert.deepEqual(kept.entries.map((e) => e.id), [...Array.from({ length: 50 }, (_, i) => i + 1).filter((id) => id !== 30), 51]);
  assert.equal(kept.entries.find((e) => e.id === 50).done, 'Edited');
  assert.equal(kept.entries_count, 50);
});

test('the overview keeps what it had since its start; a project that comes in takes its place', async () => {
  const entry = (id, day) => ({ id, branch_id: 10, date: `2026-10-${day}T10:00:00.000Z`, done_title: `Step ${id}`, next: 'Go on' });
  // Kept: the month's 45 entries of project 1, from the 5th on.
  const month = Array.from({ length: 45 }, (_, i) => entry(i + 1, String(5 + Math.floor(i / 2)).padStart(2, '0')));
  await device.save(ME, 'overview:30', JSON.stringify({ since: '2026-10-05T00:00:00.000Z', days: 30, projects: [{ ...project(1, 'Old'), entries: month, entries_count: 45 }] }));
  // Now: one more; the board's read gives the latest 40 (7 to 46).
  server['/api/projects/1?limit=40&days=60'] = { ...project(1, 'New'), entries: [...month.slice(6), entry(46, '28')], entries_count: 46 };
  server['/api/projects/3?limit=40&days=60'] = { ...project(3, 'Shared'), last_activity_at: '2026-10-30T10:00:00.000Z' };
  requested.length = 0;
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }, { event: 'change', id: '2', data: { project_id: 3 } }] });
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60', '/api/projects/3?limit=40&days=60']);
  const overview = await parsed('overview:30');
  assert.equal(overview.since, '2026-10-05T00:00:00.000Z', 'its start stays');
  assert.deepEqual(overview.projects.map((p) => p.id), [3, 1]);
  assert.deepEqual(overview.projects[1].entries.map((e) => e.id), Array.from({ length: 46 }, (_, i) => i + 1));
  assert.equal(overview.projects[1].branches[0].tip.next, 'New');
});

test('without signal nothing is asked nor written', async () => {
  globalThis.navigator.onLine = false;
  assert.deepEqual(await refreshDevice({ wait: 0, user: ME }), []);
  assert.deepEqual(requested, []);
  assert.equal((await parsed('board:open'))[0].branches[0].tip.next, 'Old');
});

test('a view the changes waiting in the outbox touch stays as it is; a project gone is kept as gone', async () => {
  await local.put('outbox', 'op-1', { id: 'op-1', method: 'POST', path: '/api/projects/2/entries', body: { branch_id: 20, done_title: 'Done here', next: 'Mine' }, ts: Date.now(), tempId: 'tmp-e' });
  delete server['/api/projects/1?limit=40&days=60'];
  const written = await refreshDevice({ wait: 0, user: ME });
  assert.deepEqual(written, ['project:1', 'overview:30'], 'the board and project 2 carry the step logged here');
  assert.equal((await parsed('board:open'))[0].branches[0].tip.next, 'Old');
  assert.equal((await parsed('project:2')).branches[0].tip.next, 'Old');
  assert.deepEqual(await parsed('project:1'), { notFound: true, id: 1 });
});

test('a project made here and not sent yet is not asked for', async () => {
  await device.save(ME, 'project:tmp-abc', JSON.stringify(project('tmp-abc', 'Mine')));
  requested.length = 0;
  const written = await refreshDevice({ wait: 0, user: ME });
  assert.ok(!written.includes('project:tmp-abc'));
  assert.ok(!requested.some((route) => route.includes('tmp-')));
});

/* ------------------------- what Next left waiting -------------------------- */

/** A change Next keeps in its outbox (offline.js writes), under a key that sorts as it was made. */
let made = 0;
const leave = (op) => local.put('outbox', `k${String(made++).padStart(4, '0')}`, { ts: Date.now(), body: null, ...op });
const waiting = async () => (await local.entries('outbox')).map(([, op]) => op.id);

/* -------------------- only what is new, only where it is -------------------- */

const dated = (id, n, extra = {}) => ({ id, branch_id: 10, date: `2026-10-${String(n).padStart(2, '0')}T10:00:00.000Z`, done_title: `Step ${id}`, done: 'Done.', next: 'Go on', created_at: `2026-10-${String(n).padStart(2, '0')}T10:00:00.000Z`, ...extra });

test('a project the board kept has is asked only for what is new since its latest entry, and put together with the rest', async () => {
  const had = [dated(101, 1), dated(102, 2), dated(103, 3)];
  await device.save(ME, 'board:open', JSON.stringify([{ ...project(1, 'Old'), entries: had }, project(2, 'Old')]));
  const since = encodeURIComponent(had[2].created_at);
  // The server's answer with since: the new step alone, and the ids of all (102 deleted).
  server[`/api/projects/1?limit=40&days=60&since=${since}`] = { ...project(1, 'New'), last_activity_at: '2026-10-30T10:00:00.000Z', entries: [dated(104, 4)], entry_ids: [101, 103, 104] };
  requested.length = 0;
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  assert.deepEqual(requested, [`/api/projects/1?limit=40&days=60&since=${since}`], 'nothing asked whole');
  const board = await parsed('board:open');
  assert.deepEqual(board[0].entries.map((e) => e.id), [101, 103, 104]);
  assert.equal(board[0].branches[0].tip.next, 'New');
  assert.ok(!('entry_ids' in board[0]), 'kept as a whole answer is');
  assert.equal((await parsed('project:1')).branches[0].tip.next, 'New');
});

test('one the server names and the copy lacks: asked again whole; with changes waiting, whole from the start', async () => {
  const had = [dated(101, 1)];
  await device.save(ME, 'board:open', JSON.stringify([{ ...project(1, 'Old'), entries: had }, project(2, 'Old')]));
  const since = encodeURIComponent(had[0].created_at);
  server[`/api/projects/1?limit=40&days=60&since=${since}`] = { ...project(1, 'New'), entries: [], entry_ids: [99, 101] };
  server['/api/projects/1?limit=40&days=60'] = { ...project(1, 'New'), entries: [dated(99, 1), ...had] };
  requested.length = 0;
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  assert.deepEqual(requested, [`/api/projects/1?limit=40&days=60&since=${since}`, '/api/projects/1?limit=40&days=60']);
  assert.deepEqual((await parsed('board:open')).find((p) => p.id === 1).entries.map((e) => e.id), [99, 101]);

  await leave({ id: 'op-9', method: 'PATCH', path: '/api/projects/7', body: { name: 'Elsewhere' } });
  server['PATCH /api/projects/7'] = { httpStatus: 409, body: { error: 'conflict' } };
  requested.length = 0;
  await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60'], 'what is kept may carry what waits: not a base');
});

test('a view that has not the project, nor takes it now, is neither read again nor written', async () => {
  await device.save(ME, 'board:closed', JSON.stringify([{ ...project(5, 'Old'), status: 'closed' }]));
  await device.save(ME, 'board:open', JSON.stringify([project(1, 'Old'), project(2, 'Old')]));
  server['/api/projects/1?limit=40&days=60'] = project(1, 'New');
  const before = await kept('board:closed');
  const written = await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  assert.ok(!written.includes('board:closed'));
  assert.equal(await kept('board:closed'), before);
  assert.ok(written.includes('board:open'));
  // Nothing changed for it: an answer that says what the copy says writes nothing.
  assert.deepEqual(await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '2', data: { project_id: 1 } }] }), []);
});

test('notices wait a while before they are asked for, and go at once when the page is put away', async () => {
  server['/api/projects/1?limit=40&days=60'] = project(1, 'New');
  requested.length = 0;
  const heard = {};
  const listen = document.addEventListener;
  document.addEventListener = (type, fn) => { heard[type] = fn; };
  let done = false;
  const going = refreshDevice({ wait: 60_000, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] }).then((w) => { done = true; return w; });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(done, false);
  assert.deepEqual(requested, [], 'nothing asked yet');
  document.visibilityState = 'hidden';
  heard.visibilitychange();
  const written = await going;
  document.visibilityState = 'visible';
  document.addEventListener = listen;
  assert.deepEqual(requested, ['/api/projects/1?limit=40&days=60']);
  assert.ok(written.includes('board:open'));
});

test('not mounted: what Next left waiting goes first, in order, as Next sends it; then every view kept is asked again', async () => {
  await leave({ id: 'op-1', method: 'POST', path: '/api/projects/2/entries', body: { branch_id: 20, done_title: 'Done here', next: 'Mine' }, tempId: 'tmp-e1' });
  await leave({ id: 'op-2', method: 'PATCH', path: '/api/branches/10', body: { status: 'open' } });
  server['POST /api/projects/2/entries'] = { entry: { id: 201 }, reactivated: false };
  server['PATCH /api/branches/10'] = { id: 10 };
  // A notice naming project 1 alone: with something sent, every view kept is asked again anyway.
  const written = await refreshDevice({ wait: 0, user: ME, events: [{ event: 'change', id: '1', data: { project_id: 1 } }] });
  assert.deepEqual(writes.map((w) => [w.method, w.route, w.key]), [['POST', '/api/projects/2/entries', 'op-1'], ['PATCH', '/api/branches/10', 'op-2']]);
  assert.deepEqual(writes[0].body, { branch_id: 20, done_title: 'Done here', next: 'Mine' });
  assert.deepEqual(await waiting(), [], 'nothing left waiting');
  assert.deepEqual(written, ['board:open', 'project:1', 'project:2', 'overview:30']);
  assert.equal((await parsed('project:2')).branches[0].tip.next, 'New', 'the view the step touched is the server’s now');
});

test('a project made offline and a step on it: the real ids in what follows, in the copies and for the route', async () => {
  const fresh = { ...project('tmp-p', 'Go on'), branches: [{ id: 'tmp-p-b', is_main: true, status: 'open', tip: { id: 'tmp-p-e', next: 'Go on' } }] };
  await device.save(ME, 'project:tmp-p', JSON.stringify(fresh));
  await leave({ id: 'op-1', method: 'POST', path: '/api/projects', body: { name: 'Fresh', done_title: 'Start', next: 'Go on' }, tempId: 'tmp-p' });
  await leave({ id: 'op-2', method: 'POST', path: '/api/projects/tmp-p/entries', body: { branch_id: 'tmp-p-b', done_title: 'More', next: 'Then' }, tempId: 'tmp-e2' });
  server['POST /api/projects'] = { ...project(77, 'Go on'), branches: [{ id: 770, is_main: true, status: 'open' }], entries: [{ id: 7700 }] };
  server['POST /api/projects/77/entries'] = { entry: { id: 7701 } };
  server['/api/projects/77?limit=40&days=60'] = project(77, 'Then');
  await refreshDevice({ wait: 0, user: ME });
  assert.deepEqual(writes.map((w) => w.route), ['/api/projects', '/api/projects/77/entries']);
  assert.equal(writes[1].body.branch_id, 770, 'what it was born with, swapped, and sent as a number');
  assert.deepEqual(await waiting(), []);
  const recent = await local.get('meta', 'recent');
  assert.ok(recent.includes('project:77') && !recent.includes('project:tmp-p'), 'its copy is kept under the real id');
  assert.equal((await parsed('project:77')).branches[0].tip.next, 'Then', '…and asked again');
  assert.equal(await device.realId('tmp-p'), 77, 'a route that still names it goes to the real one (main.js start)');
});

for (const [status, error] of [[422, 'field_too_long'], [409, 'conflict']]) {
  test(`not mounted: a ${status} stops it there; that change, the rest and the views they touch wait for Next`, async () => {
    await leave({ id: 'op-1', method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' } });
    await leave({ id: 'op-2', method: 'POST', path: '/api/projects/2/entries', body: { branch_id: 20, done_title: 'Done here', next: 'Mine' }, tempId: 'tmp-e1' });
    await leave({ id: 'op-3', method: 'PATCH', path: '/api/projects/2', body: { name: 'Renamed' } });
    server['PATCH /api/projects/1'] = { id: 1 };
    server['POST /api/projects/2/entries'] = { httpStatus: status, body: { error } };
    const written = await refreshDevice({ wait: 0, user: ME });
    assert.deepEqual(writes.map((w) => w.key), ['op-1', 'op-2'], 'the third is never tried');
    assert.deepEqual(await waiting(), ['op-2', 'op-3'], 'nothing dropped: Next settles it with the person in front');
    assert.deepEqual(written, ['project:1', 'overview:30'], 'the board and project 2 carry what waits; the overview has only project 1');
    assert.equal((await parsed('project:2')).branches[0].tip.next, 'Old');
  });
}

test('another account’s changes are never sent, nor dropped', async () => {
  await leave({ id: 'op-1', method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' } });
  server['PATCH /api/projects/1'] = { id: 1 };
  // The copy and what waits are ME's; the server says SOMEONE is signed in.
  assert.deepEqual(await refreshDevice({ wait: 0, user: SOMEONE }), []);
  assert.deepEqual(await waiting(), ['op-1']);
  // What waits is SOMEONE's now (their session claimed it), the copy still ME's: ME sends nothing of it.
  await device.claim(SOMEONE);
  await leave({ id: 'op-2', method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' } });
  await refreshDevice({ wait: 0, user: ME });
  assert.deepEqual(writes, []);
  assert.deepEqual(await waiting(), ['op-2']);
});

test('asked with no notices (a start, the signal back): what waits goes, and only with something sent is the copy asked again', async () => {
  // Nothing waiting: nothing sent, nothing asked.
  assert.deepEqual(await refreshDevice({ wait: 0, user: ME, events: [] }), []);
  assert.deepEqual(writes, []);
  assert.deepEqual(requested, []);
  // A change made offline while Next was on screen, the app opened again on another module.
  await leave({ id: 'op-1', method: 'PATCH', path: '/api/branches/10', body: { status: 'open' } });
  server['PATCH /api/branches/10'] = { id: 10 };
  const written = await refreshDevice({ wait: 0, user: ME, events: [] });
  assert.deepEqual(writes.map((w) => [w.method, w.route, w.key]), [['PATCH', '/api/branches/10', 'op-1']]);
  assert.deepEqual(await waiting(), [], 'nothing left waiting');
  assert.deepEqual(written, ['board:open', 'project:1', 'project:2', 'overview:30']);
});

test('without signal nothing waiting goes', async () => {
  globalThis.navigator.onLine = false;
  await leave({ id: 'op-1', method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' } });
  await refreshDevice({ wait: 0, user: ME });
  assert.deepEqual(writes, []);
  assert.deepEqual(await waiting(), ['op-1']);
});

test('mounted in a window put away: its own outbox sends, with what it does with an answer, once it knows who is in', async () => {
  let counted = 0;
  offline.openOutbox({ onCount: () => { counted += 1; } });
  try {
    state.route = { view: 'project', id: 'tmp-q' };
    await leave({ id: 'op-1', method: 'POST', path: '/api/projects', body: { name: 'Mine', next: 'Start' }, tempId: 'tmp-q' });
    server['POST /api/projects'] = { ...project(88, 'Start'), entries: [] };
    server['/api/projects/88'] = project(88, 'Start');
    // Before the server has said who is signed in to Next, it waits for Next.
    await refreshDevice({ wait: 0, user: ME });
    assert.deepEqual(writes, []);
    assert.deepEqual(await waiting(), ['op-1']);
    // Next's session starts (main.js startSession): adopt sends what waits, with Next's handlers.
    state.user = ME;
    await offline.adopt(ME);
    for (let i = 0; i < 50 && (await waiting()).length; i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(writes.map((w) => w.key), ['op-1']);
    assert.equal(state.route.id, 88, 'the open route follows the real id (offline.js created)');
    // Put away, the shell's call sends through that same outbox.
    writes.length = 0;
    counted = 0;
    await leave({ id: 'op-2', method: 'PATCH', path: '/api/projects/88', body: { status: 'paused' } });
    server['PATCH /api/projects/88'] = { id: 88 };
    await refreshDevice({ wait: 0, user: ME });
    assert.deepEqual(writes.map((w) => w.key), ['op-2']);
    assert.deepEqual(await waiting(), []);
    assert.ok(counted > 0, 'the banner hears what waits');
    assert.equal(state.pending, 0);
    // Someone else signed in, by the shell's word: Next's outbox sends nothing of ME's.
    writes.length = 0;
    await leave({ id: 'op-3', method: 'PATCH', path: '/api/projects/88', body: { status: 'active' } });
    await refreshDevice({ wait: 0, user: SOMEONE });
    assert.deepEqual(writes, []);
    assert.deepEqual(await waiting(), ['op-3']);
  } finally {
    offline.closeOutbox();
    state.user = null;
    state.route = { view: 'board', id: null };
  }
});
