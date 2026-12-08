/**
 * Without signal, a view this device never kept: a project on the
 * board opens with what the board has of it (its latest steps), and what isn't anywhere on the
 * device says so instead of «Loading…» for good: a project, a range of the overview, a first
 * search. Drawn in the board's fake page (board-dom.js), with no dictionary.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount, boardForm, byActivity } from './board-data.js';

let page;
let stateModule;
let state;
let views;
let account;
let online = true;

before(async () => {
  page = installBoardDom();
  stateModule = await import('../public/js/state.js');
  ({ state } = stateModule);
  views = {
    project: (await import('../public/js/project.js')).renderProject,
    overview: (await import('../public/js/overview.js')).renderOverview,
    search: (await import('../public/js/search.js')).renderSearch,
  };
  account = makeAccount({ projects: 3, steps: 8 });
  // The server, until the signal goes: then every request fails as a network does.
  const answer = (value) => () => {
    if (!online) throw new TypeError('Failed to fetch');
    return value;
  };
  page.routes.set('/api/projects?status=open&limit=40&days=60', answer(byActivity(account).map((p) => boardForm(p))));
  page.routes.set('/api/project-groups', answer({ groups: [], projects: [] }));
  page.routes.set('/api/invitations', answer({ invitations: [] }));
  page.routes.set(/^\/api\//, answer({ httpStatus: 404, body: { error: 'not_found' } }));
  state.user = { id: 1, name: 'Ana' };
  state.route = { view: 'board', id: null };
  state.filter = 'open';
  await stateModule.reload();
  online = false;
});

const drawn = (view) => {
  const main = document.createElement('main');
  views[view](main);
  return main;
};

test('a project of the board never opened here: its view, with the board’s steps of it', async () => {
  const p = account[1];
  state.route = { view: 'project', id: p.id, tab: 'lines' };
  state.project = null;
  await stateModule.reload();
  assert.equal(state.offline, true);
  assert.equal(state.project?.id, p.id);
  assert.equal(state.project.name, p.name);
  assert.ok(state.project.entries.length > 0);
  assert.equal(drawn('project').querySelector('.loading'), null);
});

test('one that is nowhere on the device, a range not kept and a first search say so', async () => {
  state.route = { view: 'project', id: 999, tab: 'lines' };
  state.project = null;
  await stateModule.reload();
  assert.equal(state.project, null);
  const project = drawn('project');
  assert.equal(project.querySelector('.loading'), null);
  assert.equal(project.querySelector('.kit-blank')?.textContent, 'offline.notKept');

  state.route = { view: 'overview', id: null };
  state.overview = null;
  await stateModule.reload();
  assert.equal(drawn('overview').querySelector('.kit-blank')?.textContent, 'offline.notKept');

  state.route = { view: 'search', id: null, query: 'anything' };
  state.search = null;
  await stateModule.reload();
  assert.equal(drawn('search').querySelector('.kit-blank')?.textContent, 'offline.notKept');
});
