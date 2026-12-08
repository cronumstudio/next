/**
 * Writing without signal (public/js/offline.js, changes.js): what a change made on the device does
 * to the views before the server has it, and the queue that sends it later, on the kit's outbox in
 * memory: a provisional id becomes the real one in what waits (also what a creation was born with),
 * a change whose answer was lost is made once, and another person's changes are never sent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  kindOf, applyChanges, applyToProject, newProject, createdIds, idOf, swapQueued, forServer,
  mainBranchOf, firstEntryOf, swapValue, describe,
} from '../public/js/changes.js';
import { createDevice } from '../public/js/device.js';
import { createOutbox, tempId } from '../server/suite/web/outbox.js';
import { memoryLocal } from '../server/suite/web/local.js';
import { Offline, ApiError } from '../server/suite/web/api.js';

const T0 = Date.parse('2026-10-28T10:00:00Z');
let seq = 0;
const op = (method, path, body = null, extra = {}) => ({ id: `op-${++seq}`, method, path, body, ts: T0 + seq * 1000, ...extra });

/** A project as the server serializes it (store.js hydrate): main branch 10 with tip 100, side branch 11 with tip 101. */
function project({ status = 'active' } = {}) {
  const e100 = { id: 100, project_id: 1, branch_id: 10, date: '2026-10-20T10:00:00.000Z', done_title: 'Started', done: '', next: 'Write the spec', next_summary: '', next_detail: '', created_at: '2026-10-20T10:00:00.000Z' };
  const e101 = { id: 101, project_id: 1, branch_id: 11, date: '2026-10-21T10:00:00.000Z', done_title: '', done: '', next: 'Try the other way', next_summary: '', next_detail: '', created_at: '2026-10-21T10:00:00.000Z' };
  return {
    id: 1, name: 'Alpha', color: null, icon: null, status, created_at: '2026-10-01T10:00:00.000Z',
    last_activity_at: e101.date, entries_count: 2, steps_count: 1,
    branches: [
      { id: 10, name: null, is_main: true, status: 'open', parent_id: null, fork_entry_id: null, close_note: null, created_at: '2026-10-01T10:00:00.000Z', closed_at: null, entries_count: 1, last_at: e100.date, tip: { ...e100 }, working: { by: 'Claude', since: '2026-10-20T10:00:00.000Z', quiet: true } },
      { id: 11, name: 'Side', is_main: false, status: 'open', parent_id: 10, fork_entry_id: 100, close_note: null, created_at: e101.date, closed_at: null, entries_count: 1, last_at: e101.date, tip: { ...e101 }, working: null },
    ],
    entries: [e100, e101],
  };
}
const other = () => ({ ...project(), id: 2, name: 'Beta', last_activity_at: '2026-10-25T10:00:00.000Z', branches: [], entries: [] });

test('Each write is known by its route', () => {
  assert.deepEqual(kindOf(op('POST', '/api/projects')), { kind: 'create', id: null });
  assert.deepEqual(kindOf(op('POST', '/api/projects/7/entries')), { kind: 'log', id: '7' });
  assert.deepEqual(kindOf(op('POST', '/api/projects/tmp-a/branches')), { kind: 'fork', id: 'tmp-a' });
  assert.deepEqual(kindOf(op('PATCH', '/api/entries/5')), { kind: 'edit', id: '5' });
  assert.deepEqual(kindOf(op('DELETE', '/api/branches/3/working')), { kind: 'free', id: '3' });
  assert.equal(kindOf(op('POST', '/api/branches/3/merge')), null, 'branches are no longer merged');
  assert.equal(kindOf(op('GET', '/api/projects')), null);
});

test('A step logged offline moves its branch, counts, reactivates a paused project, and only once', () => {
  const board = [other(), project({ status: 'paused' })];
  const log = op('POST', '/api/projects/1/entries', { branch_id: 10, done_title: 'Spec written', next: '  Build   it ' }, { tempId: 'tmp-x' });
  const once = applyChanges('board', board, [log], { filter: 'open' });
  assert.notEqual(once, board, 'a new copy: what is on screen is not changed under it');
  assert.equal(board[1].entries.length, 2);
  const p = once.find((x) => x.id === 1);
  assert.equal(once[0].id, 1, 'latest activity first');
  assert.equal(p.status, 'active');
  assert.equal(p.entries.length, 3);
  assert.equal(p.entries_count, 3);
  assert.equal(p.steps_count, 2);
  const main = p.branches[0];
  assert.equal(main.tip.id, 'tmp-x');
  assert.equal(main.tip.next, 'Build it');
  assert.equal(main.tip.pending, true);
  assert.equal(main.working, null, 'a new step frees the old one');
  assert.equal(p.last_activity_at, new Date(log.ts).toISOString());
  const twice = applyChanges('board', once, [log], { filter: 'open' });
  assert.equal(twice, once, 'applied again (a copy that has it already): nothing changes');
});

test('The last step closes the project, and the board of open ones lets it go', () => {
  const finish = op('POST', '/api/projects/1/entries', { branch_id: 10, done_title: 'Shipped', close_project: true }, { tempId: 'tmp-f' });
  assert.deepEqual(applyChanges('board', [project()], [finish], { filter: 'open' }), []);
  const [closed] = applyChanges('board', [project()], [finish], { filter: 'all' });
  assert.equal(closed.status, 'closed');
  const status = op('PATCH', '/api/projects/1', { status: 'paused', name: ' Alpha 2 ' });
  const [paused] = applyChanges('board', [project()], [status], { filter: 'all' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.name, 'Alpha 2');
});

test('A branch opened offline comes out of the source’s tip, with its first entry', () => {
  const fork = op('POST', '/api/projects/1/branches', { from_branch_id: 10, name: 'Plan B', next: 'Ask around' }, { tempId: 'tmp-b' });
  const p = applyChanges('project', project(), [fork], { id: 1 });
  const branch = p.branches.find((b) => b.id === 'tmp-b');
  assert.equal(branch.parent_id, 10);
  assert.equal(branch.fork_entry_id, 100);
  assert.equal(branch.status, 'open');
  assert.equal(branch.tip.id, firstEntryOf('tmp-b'));
  assert.equal(branch.tip.next, 'Ask around');
  assert.equal(p.steps_count, 1, 'an entry with nothing done is not a step');
});

test('A branch’s last step leaves it done, a chip at once; the main branch is never closed this way', () => {
  const close = op('POST', '/api/projects/1/entries', { branch_id: 11, done_title: 'It works', next: 'ignored', close_branch: true }, { tempId: 'tmp-c' });
  const p = applyChanges('project', project(), [close], { id: 1 });
  const side = p.branches.find((b) => b.id === 11);
  assert.equal(side.status, 'done');
  assert.equal(side.close_note, null);
  assert.equal(side.closed_at, new Date(close.ts).toISOString());
  assert.equal(side.tip.id, 'tmp-c');
  assert.equal(side.tip.done_title, 'It works');
  assert.equal(side.tip.next, '', 'the step that closes a branch has nothing next');
  assert.equal(p.steps_count, 2);
  const after = op('POST', '/api/projects/1/entries', { branch_id: 11, done_title: 'More' }, { tempId: 'tmp-d' });
  assert.equal(applyChanges('project', p, [after], { id: 1 }), p, 'a done branch takes no more steps');
  const main = op('POST', '/api/projects/1/entries', { branch_id: 10, done_title: 'x', close_branch: true }, { tempId: 'tmp-e' });
  assert.equal(applyToProject(project(), main), false);
});

test('A branch abandoned with why, its note corrected, reopened without it; a sub-branch from a finished one', () => {
  const abandon = op('PATCH', '/api/branches/11', { status: 'abandoned', note: '  Dead end ' });
  const left = applyChanges('project', project(), [abandon], { id: 1 });
  const side = left.branches.find((b) => b.id === 11);
  assert.equal(side.status, 'abandoned');
  assert.equal(side.close_note, 'Dead end');
  assert.equal(side.closed_at, new Date(abandon.ts).toISOString());
  const noted = applyChanges('project', left, [op('PATCH', '/api/branches/11', { note: 'Supplier closed' })], { id: 1 });
  assert.equal(noted.branches[1].status, 'abandoned');
  assert.equal(noted.branches[1].close_note, 'Supplier closed');
  const reopened = applyChanges('project', noted, [op('PATCH', '/api/branches/11', { status: 'open' })], { id: 1 });
  assert.equal(reopened.branches[1].status, 'open');
  assert.equal(reopened.branches[1].close_note, null);
  assert.equal(reopened.branches[1].closed_at, null);
  assert.equal(applyChanges('project', project(), [op('PATCH', '/api/branches/10', { status: 'abandoned' })], { id: 1 }).branches[0].status, 'open',
    'the main branch is never abandoned');
  const fork = op('POST', '/api/projects/1/branches', { from_branch_id: 11, name: 'Plan C', next: 'Start over' }, { tempId: 'tmp-g' });
  const forked = applyChanges('project', left, [fork], { id: 1 });
  assert.equal(forked.branches.find((b) => b.id === 'tmp-g').fork_entry_id, 101);
  assert.equal(forked.branches.find((b) => b.id === 11).status, 'abandoned', 'it stays finished');
});

test('Deleting the only entry of a secondary branch removes the branch; editing a step changes it and its tip', () => {
  const gone = applyChanges('project', project(), [op('DELETE', '/api/entries/101')], { id: 1 });
  assert.deepEqual(gone.branches.map((b) => b.id), [10]);
  assert.equal(gone.entries_count, 1);
  const edited = applyChanges('project', project(), [op('PATCH', '/api/entries/100', { next: 'Write it all', date: '2026-10-22' })], { id: 1 });
  assert.equal(edited.entries[0].next, 'Write it all');
  assert.equal(edited.branches[0].tip.next, 'Write it all');
  assert.equal(edited.branches[0].tip.date, '2026-10-22T12:00:00.000Z');
  const closed = applyChanges('project', project(), [op('PATCH', '/api/branches/11', { status: 'done' })], { id: 1 });
  assert.equal(closed.branches[1].status, 'done');
  const reopened = applyChanges('project', closed, [op('PATCH', '/api/branches/11', { status: 'open' })], { id: 1 });
  assert.equal(reopened.branches[1].status, 'open');
  const removed = applyChanges('project', project(), [op('DELETE', '/api/projects/1')], { id: 1 });
  assert.deepEqual(removed, { notFound: true, id: 1 });
});

test('A project made offline is on the board and opens by its provisional id, with what was done to it after', () => {
  const id = tempId();
  const create = op('POST', '/api/projects', { name: 'Gamma', done_title: 'Idea', next: 'Sketch it' }, { tempId: id });
  const log = op('POST', `/api/projects/${id}/entries`, { branch_id: mainBranchOf(id), done_title: 'Sketched', next: 'Show it' }, { tempId: tempId() });
  const board = applyChanges('board', [project()], [create, log], { filter: 'open' });
  assert.equal(board[0].id, id, 'the newest first');
  assert.equal(board[0].pending, true);
  assert.equal(board[0].branches[0].id, mainBranchOf(id));
  assert.equal(board[0].branches[0].tip.next, 'Show it');
  assert.equal(board[0].entries[0].id, firstEntryOf(id));
  const view = applyChanges('project', null, [create, log], { id });
  assert.equal(view.name, 'Gamma');
  assert.equal(view.entries.length, 2);
  assert.equal(applyChanges('project', null, [create], { id: 'tmp-else' }), null, 'another provisional id: nothing');
  assert.equal(newProject(op('POST', '/api/projects', { name: 'Empty' }, { tempId: 'tmp-e' })).entries.length, 0);
  assert.deepEqual(describe(create), { kind: 'create', name: 'Gamma' });
  assert.deepEqual(describe(log, board), { kind: 'log', name: 'Gamma' });
  // The server's id swapped in what is shown: the numbers the server would have sent.
  const real = swapValue(swapValue(board, id, 55), mainBranchOf(id), 550);
  assert.equal(real[0].id, 55);
  assert.equal(real[0].branches[0].id, 550);
  assert.equal(real[0].branches[0].tip.branch_id, 550);
});

test('The overview takes the changes of its open projects', () => {
  const overview = { since: 'x', days: 30, projects: [project()] };
  const log = op('POST', '/api/projects/1/entries', { branch_id: 11, done_title: 'Tried' }, { tempId: 'tmp-o' });
  const out = applyChanges('overview', overview, [log]);
  assert.equal(out.projects[0].branches[1].tip.id, 'tmp-o');
  assert.equal(out.since, 'x');
  assert.equal(applyChanges('overview', overview, []), overview);
  assert.equal(applyToProject(project(), op('PATCH', '/api/branches/99', { status: 'abandoned' })), false);
});

test('What the server answers names what it made; ids swapped in as text go back as numbers', () => {
  assert.equal(idOf({ id: 5, branches: [] }), 5);
  assert.equal(idOf({ entry: { id: 6 }, reactivated: false }), 6);
  assert.equal(idOf({ branch_id: 7, entry: { id: 70 } }), 7);
  const create = op('POST', '/api/projects', { name: 'G' }, { tempId: 'tmp-g' });
  assert.deepEqual(createdIds(create, { id: 5, branches: [{ id: 50, is_main: true }], entries: [{ id: 500 }] }),
    [['tmp-g-b', 50], ['tmp-g-e', 500]]);
  const fork = op('POST', '/api/projects/5/branches', { name: 'B' }, { tempId: 'tmp-f' });
  assert.deepEqual(createdIds(fork, { branch_id: 7, entry: { id: 70 } }), [['tmp-f-e', 70]]);
  assert.deepEqual(forServer({ branch_id: '12', from_branch_id: 'tmp-x', name: '12', done: 'x' }),
    { branch_id: 12, from_branch_id: 'tmp-x', name: '12', done: 'x' });
  assert.equal(forServer(null), null);
});

/**
 * A server in memory with the suite's idempotency (an answer kept under its key) and Next's rules
 * about ids: what it gets, and what it made.
 */
function fakeServer() {
  let next = 1;
  const kept = new Map();
  const made = { projects: [], entries: [] };
  const received = [];
  const answer = ({ method, path, body }) => {
    if (method === 'POST' && path === '/api/projects') {
      if (made.projects.some((p) => p.name === body.name)) throw new ApiError(409, 'project_exists');
      const p = { id: next++, name: body.name, branch: next++ };
      made.projects.push(p);
      const entry = { id: next++, project_id: p.id, branch_id: p.branch };
      made.entries.push(entry);
      return { id: p.id, branches: [{ id: p.branch, is_main: true }], entries: [entry] };
    }
    const log = path.match(/^\/api\/projects\/([^/]+)\/entries$/);
    if (method === 'POST' && log) {
      const p = made.projects.find((x) => String(x.id) === log[1]);
      if (!p || !Number.isInteger(body.branch_id) || body.branch_id !== p.branch) throw new ApiError(400, 'field_invalid');
      const entry = { id: next++, project_id: p.id, branch_id: body.branch_id };
      made.entries.push(entry);
      return { entry, reactivated: false };
    }
    const edit = path.match(/^\/api\/entries\/(\d+)$/);
    if (method === 'PATCH' && edit) return { id: Number(edit[1]) };
    throw new ApiError(404, 'not_found');
  };
  return {
    made,
    received,
    /** `lose`: the next answer is lost on the way back (the change was made). */
    lose: false,
    down: false,
    send(op) {
      if (this.down) return Promise.reject(new Offline());
      const request = { method: op.method, path: op.path, body: forServer(op.body) };
      received.push(request);
      let result;
      if (kept.has(op.id)) result = kept.get(op.id);
      else {
        try { result = answer(request); } catch (err) { return Promise.reject(err); }
        kept.set(op.id, result);
      }
      if (this.lose) {
        this.lose = false;
        return Promise.reject(new Offline());
      }
      return Promise.resolve(result);
    },
  };
}

test('Queued offline: a project, a step on it and an edit of that step go once the signal is back, with the real ids', async () => {
  const local = memoryLocal();
  const server = fakeServer();
  const dropped = [];
  const outbox = createOutbox({
    local, send: (o) => server.send(o), idOf, locks: null,
    onDropped: (event) => dropped.push(event),
    onCreated: async ({ op: made, answer }) => { await swapQueued(local, createdIds(made, answer)); },
  });
  server.down = true;
  const project = tempId();
  const step = tempId();
  await outbox.add({ method: 'POST', path: '/api/projects', body: { name: 'Gamma', next: 'Sketch it' }, tempId: project });
  await outbox.add({ method: 'POST', path: `/api/projects/${project}/entries`, body: { branch_id: mainBranchOf(project), done_title: 'Sketched' }, tempId: step });
  await outbox.add({ method: 'PATCH', path: `/api/entries/${step}`, body: { next: 'Show it' } });
  await outbox.add({ method: 'PATCH', path: `/api/entries/${firstEntryOf(project)}`, body: { next: 'Sketch it well' } });
  assert.equal((await outbox.flush()).left, 4, 'without signal everything waits');
  server.down = false;
  const report = await outbox.flush();
  outbox.stop();
  assert.equal(report.sent, 4);
  assert.deepEqual(dropped, []);
  const [, logged, editStep, editFirst] = server.received;
  const made = server.made.projects[0];
  assert.equal(logged.path, `/api/projects/${made.id}/entries`);
  assert.equal(logged.body.branch_id, made.branch, 'the main branch it was born with, as a number');
  assert.equal(editStep.path, `/api/entries/${server.made.entries[1].id}`);
  assert.equal(editFirst.path, `/api/entries/${server.made.entries[0].id}`, 'the first entry it was born with');
  assert.equal(await outbox.count(), 0);
});

test('A change whose answer was lost is sent again with the same key, and made once', async () => {
  const local = memoryLocal();
  const server = fakeServer();
  const outbox = createOutbox({ local, send: (o) => server.send(o), idOf, locks: null });
  server.made.projects.push({ id: 1, name: 'Alpha', branch: 10 });
  await outbox.add({ method: 'POST', path: '/api/projects/1/entries', body: { branch_id: '10', done_title: 'Once' }, tempId: tempId() });
  server.lose = true;
  assert.equal((await outbox.flush()).left, 1, 'no answer: it waits');
  assert.equal((await outbox.flush()).sent, 1);
  outbox.stop();
  assert.equal(server.received.length, 2, 'sent twice');
  assert.equal(server.made.entries.length, 1, '…and made once');
});

test('Another person’s changes are never sent: a copy saved for someone else empties the outbox', async () => {
  const store = memoryLocal();
  const device = createDevice(() => store);
  const ana = { id: 1, display_name: 'Ana' };
  const bob = { id: 2, display_name: 'Bob' };
  const outbox = createOutbox({ local: store, send: () => Promise.reject(new Offline()), locks: null });
  await device.save(ana, 'board:open', '[]');
  await outbox.add({ method: 'PATCH', path: '/api/projects/1', body: { status: 'paused' } });
  await device.save(ana, 'project:1', '{}');
  assert.equal(await outbox.count(), 1, 'the same person keeps what waits');
  // A session gone forgets the views, not whose the changes are: the same person signing in sends them.
  await device.forget();
  await device.claim(ana);
  assert.equal(await outbox.count(), 1);
  await device.forget();
  await device.claim(bob);
  assert.equal(await outbox.count(), 0, 'someone else signing in: they go');
  await outbox.add({ method: 'PATCH', path: '/api/projects/9', body: { status: 'paused' } });
  await device.save(ana, 'board:open', '[]');
  assert.equal(await outbox.count(), 0, 'a copy saved for someone else: they go');
  await outbox.add({ method: 'PATCH', path: '/api/projects/9', body: { status: 'paused' } });
  await device.forget({ outbox: true });
  assert.equal(await outbox.count(), 0, 'signing out forgets them');
  outbox.stop();
});

test('A provisional id swapped in the device’s copies, a project kept under it renamed', async () => {
  const store = memoryLocal();
  const device = createDevice(() => store);
  const ana = { id: 1 };
  await device.save(ana, 'board:open', JSON.stringify([{ id: 'tmp-p', branches: [{ id: 'tmp-p-b' }] }]));
  await device.save(ana, 'project:tmp-p', JSON.stringify({ id: 'tmp-p' }));
  await device.swap('tmp-p', 55);
  assert.deepEqual(JSON.parse(await device.read('board:open', 1)), [{ id: 55, branches: [{ id: 'tmp-p-b' }] }]);
  assert.equal(await device.read('project:tmp-p', 1), null);
  assert.deepEqual(JSON.parse(await device.read('project:55', 1)), { id: 55 });
});
