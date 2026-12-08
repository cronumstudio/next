/**
 * A project's own view asks for its latest entries, not its whole history: «See earlier steps» under its history brings the rest, and its view asks for it whole
 * from then on, until another view is opened. And a change made here doesn't make its own live
 * notice read the project once more: the view was read again after the answer.
 * Drawn in the fake page of the board's tests (board-dom.js), with projects of 300 steps.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount, logStep, boardForm, byActivity } from './board-data.js';

let page;
let main;
let state;
let stateModule;
let account;
let nextId = 20_000_000;
const controller = new AbortController();
const requested = [];

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
    page.frame();
  }
};
const notice = (projectId) => stateModule.applyLive([{ event: 'change', id: '1', data: { project_id: projectId } }]);
const change = (id, fn) => { account = account.map((p) => (p.id === id ? fn(p) : p)); };
const entriesShown = () => main.querySelectorAll('.entry').length;
const more = () => main.querySelector('.history__more');

before(async () => {
  page = installBoardDom();
  stateModule = await import('../public/js/state.js');
  ({ state } = stateModule);
  const { renderBoard } = await import('../public/js/board.js');
  const { renderProject } = await import('../public/js/project.js');
  const graph = await import('../public/js/graph.js');
  account = makeAccount({ projects: 6, steps: 300 });
  page.routes.set('/api/projects?status=open&limit=40&days=60', (route) => {
    requested.push(route);
    return byActivity(account.filter((p) => p.status !== 'closed')).map((p) => boardForm(p));
  });
  page.routes.set('/api/project-groups', { groups: [], projects: [] });
  page.routes.set(/^\/api\/projects\/\d+(\?.*)?$/, (route) => {
    requested.push(route);
    const [, id, limit] = route.match(/^\/api\/projects\/(\d+)(?:\?limit=(\d+)(?:&days=\d+)?)?$/) || [];
    const p = account.find((x) => x.id === Number(id));
    if (!p) return { httpStatus: 404, body: { error: 'project_not_found' } };
    return limit ? boardForm(p, Number(limit)) : p;
  });
  main = document.createElement('main');
  document.body.append(main);
  graph.attachGraph(document.body, { signal: controller.signal });
  stateModule.subscribe(() => {
    if (state.route.view === 'project') renderProject(main);
    else renderBoard(main);
  });
});

after(() => controller.abort());

const openProject = async (id, tab = 'summary') => {
  state.route = { view: 'project', id, tab };
  state.project = null;
  await stateModule.reload();
  await settle();
};

test('the project view asks for its latest entries, and those of the summary\'s days', async () => {
  const id = byActivity(account)[0].id;
  requested.length = 0;
  state.days = 30;
  await openProject(id);
  assert.deepEqual(requested.filter((r) => r.startsWith('/api/projects/')), [`/api/projects/${id}?limit=${stateModule.PROJECT_ENTRIES}&days=60`]);
  assert.equal(state.project.entries.length, stateModule.PROJECT_ENTRIES);
  assert.equal(stateModule.isComplete(state.project), false);
  assert.equal(entriesShown(), stateModule.PROJECT_ENTRIES);
  assert.ok(more(), '«See earlier steps» under its history');

  // A longer period in the summary asks for those days.
  requested.length = 0;
  state.days = 365;
  await stateModule.reload();
  assert.deepEqual(requested.filter((r) => r.startsWith('/api/projects/')), [`/api/projects/${id}?limit=${stateModule.PROJECT_ENTRIES}&days=365`]);
  state.days = 30;
});

test('«See earlier steps» brings its whole history; its notices ask for it whole until another view opens', async () => {
  const id = byActivity(account)[1].id;
  await openProject(id);
  requested.length = 0;
  more().dispatch('click');
  await settle();
  assert.deepEqual(requested.filter((r) => r.startsWith('/api/projects/')), [`/api/projects/${id}`]);
  assert.equal(stateModule.isComplete(state.project), true);
  assert.equal(entriesShown(), account.find((p) => p.id === id).entries.length);
  assert.equal(more(), null, 'nothing more to bring');

  requested.length = 0;
  change(id, (p) => logStep(p, { id: ++nextId }));
  await notice(id);
  assert.deepEqual(requested, [`/api/projects/${id}`], 'still whole while it is open');

  // Another view, and back: its latest entries again.
  state.route = { view: 'board', id: null };
  await stateModule.reload();
  requested.length = 0;
  await openProject(id);
  assert.deepEqual(requested.filter((r) => r.startsWith('/api/projects/')), [`/api/projects/${id}?limit=${stateModule.PROJECT_ENTRIES}&days=60`]);
});

test('a project with few steps is whole as it comes: no «See earlier steps»', async () => {
  const small = { ...boardForm(account[2], 5) };
  small.entries_count = small.entries.length;
  small.id = 777;
  account = [...account, small];
  await openProject(777);
  assert.equal(stateModule.isComplete(state.project), true);
  assert.equal(more(), null);
});

test('the projects a write touches, by its path', async () => {
  const id = byActivity(account)[0].id;
  await openProject(id, 'lines');
  const entry = state.project.entries[3];
  const branch = state.project.branches[0];
  assert.equal(stateModule.projectOfPath(`/api/projects/${id}/entries`), id);
  assert.equal(stateModule.projectOfPath(`/api/projects/${id}`), id);
  assert.equal(stateModule.projectOfPath(`/api/entries/${entry.id}`), id);
  assert.equal(stateModule.projectOfPath(`/api/branches/${branch.id}/working`), id);
  assert.equal(stateModule.projectOfPath('/api/entries/99999999'), null, 'an entry nobody has on screen');
  assert.equal(stateModule.projectOfPath('/api/projects'), null, 'a new project');
});

test('the echo of a change made here asks for nothing; a notice beyond it, or someone else\'s, does', async () => {
  const id = byActivity(account)[0].id;
  await openProject(id, 'lines');

  // One change of ours, answered: its notice is let go.
  stateModule.expectEcho(id).settle();
  requested.length = 0;
  await notice(id);
  assert.deepEqual(requested, [], 'our own echo');

  // Nothing expected now: the next one is read.
  await notice(id);
  assert.deepEqual(requested, [`/api/projects/${id}?limit=${stateModule.PROJECT_ENTRIES}&days=60`]);

  // Two notices together and only one of ours expected: someone else's is among them.
  stateModule.expectEcho(id).settle();
  requested.length = 0;
  await stateModule.applyLive([
    { event: 'change', id: '2', data: { project_id: id } },
    { event: 'change', id: '3', data: { project_id: id } },
  ]);
  assert.equal(requested.length, 1);
  // That read had ours too: it is no longer expected, and the next notice is read.
  requested.length = 0;
  await notice(id);
  assert.equal(requested.length, 1);

  // A change refused, or kept for later, expects nothing.
  stateModule.expectEcho(id).cancel();
  requested.length = 0;
  await notice(id);
  assert.equal(requested.length, 1);

  // The read after a change (dialogs.js saved) is no notice: it reads, and leaves the echo expected.
  state.route = { view: 'board', id: null };
  await stateModule.reload();
  const echo = stateModule.expectEcho(id);
  echo.settle();
  requested.length = 0;
  await stateModule.applyLive([{ event: 'change', data: { project_id: id } }], { heard: false });
  assert.equal(requested.length, 1, 'the read after the change');
  requested.length = 0;
  await notice(id);
  assert.deepEqual(requested, [], 'and then its echo, let go');
});

test('an echo that never came stops being expected', async () => {
  const id = byActivity(account)[0].id;
  await openProject(id, 'lines');
  const realNow = Date.now;
  try {
    stateModule.expectEcho(id).settle();
    Date.now = () => realNow() + 4000;
    requested.length = 0;
    await notice(id);
    assert.equal(requested.length, 1, 'read: the echo was no longer waited for');
  } finally {
    Date.now = realNow;
  }
});
