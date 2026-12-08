/**
 * A step card on the board (dialogs.js), drawn in the board's fake page (board-dom.js) with no
 * dictionary:
 * - saved, it asks only for the project it touched, as a live notice does, not the whole board;
 * - on a project followed only, who is on the step is said, with no «Free it» to press and be
 *   refused.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount, boardForm, byActivity } from './board-data.js';

const ME = { id: 1, email: 'me@example.com' };

let page;
let stateModule;
let dialogs;
let offline;
let account;
const asked = [];

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

before(async () => {
  page = installBoardDom();
  stateModule = await import('../public/js/state.js');
  dialogs = await import('../public/js/dialogs.js');
  offline = await import('../public/js/offline.js');
  account = makeAccount({ projects: 4, steps: 10 });
  page.routes.set('/api/projects?status=open&limit=40&days=60', (route) => {
    asked.push(route);
    return byActivity(account).map((p) => boardForm(p));
  });
  page.routes.set('/api/project-groups', { groups: [], projects: [] });
  page.routes.set('/api/invitations', { invitations: [] });
  // With `since` (the board has the project: only what is new since its latest entry, state.js
  // boardProject); answered whole, as an older server would, which the page takes as it is.
  page.routes.set(/^\/api\/projects\/\d+\?limit=40&days=60(?:&since=[^&]+)?$/, (route) => {
    asked.push(route.replace(/&since=.*$/, ''));
    return boardForm(account.find((p) => p.id === Number(route.match(/\d+/)[0])));
  });
  page.routes.set(/^\/api\/entries\/\d+$/, (route, { method }) => (method === 'PATCH' ? { id: Number(route.match(/\d+/)[0]) } : undefined));
  const { state } = stateModule;
  state.user = ME;
  state.route = { view: 'board', id: null };
  state.filter = 'open';
  await stateModule.reload();
});

test('a step corrected from its card on the board asks again for its project alone', async () => {
  const project = stateModule.state.board[1];
  const branch = project.branches.find((b) => b.is_main);
  const card = dialogs.stepCard({ project, branch });
  card.querySelector('.kit-dialog__tools').querySelector('[aria-haspopup="menu"]').dispatch('click');
  card.querySelector('.kit-menu').children[0].dispatch('click');
  const input = card.querySelector('[name="next"]');
  input.value = 'Fixed title';
  offline.openOutbox();
  try {
    await offline.adopt(ME);
    asked.length = 0;
    card.querySelector('form').dispatch('submit');
    await settle();
    assert.equal(card.open, false);
    assert.deepEqual(asked, [`/api/projects/${project.id}?limit=40&days=60`], 'its project, as the board has it; not the board');
  } finally {
    offline.closeOutbox();
  }
});

test('on a project followed only, who has the step is said without a button to free it', () => {
  const project = { ...stateModule.state.board[0], role: 'view', owner: { id: 2, name: 'Ana' } };
  const branch = { ...project.branches.find((b) => b.is_main), working: { by: 'Claude Code', since: new Date().toISOString(), quiet: false } };
  const note = dialogs.stepCard({ project, branch }).querySelector('.working-note');
  assert.equal(note.hidden, false);
  assert.equal(note.querySelectorAll('button').length, 0);
  const own = { ...stateModule.state.board[0] };
  const mine = dialogs.stepCard({ project: own, branch }).querySelector('.working-note');
  assert.equal(mine.querySelectorAll('button').length, 1, 'its owner frees it');
});
