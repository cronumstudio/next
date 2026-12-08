/**
 * A project's head holds only the kit's «…», as every module's view does, besides the way back to
 * the overview: Edit, its group, its status (pause or resume, finish), Share (or who has it), the
 * public page ticked while it is on, and Delete apart, last, in red. Each one for whoever could use
 * it before, as its own button; the status was a row of buttons that read as a filter. Drawn in
 * the board's fake page (board-dom.js), with no dictionary: each entry reads as its key.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';

let state;
let renderProject;

before(async () => {
  installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  ({ renderProject } = await import('../public/js/project.js'));
});

/** The project's head drawn with `props` on it: what the view asked the kit's head for. */
function headOf(props) {
  const main = document.createElement('main');
  document.body.append(main);
  let asked = null;
  state.project = { ...makeAccount({ projects: 1, steps: 3 })[0], ...props };
  renderProject(main, (options) => {
    asked = options;
    return { element: document.createElement('header') };
  });
  main.remove();
  return asked;
}

/** Its «…» pressed: the menu's entries in order, a separator as '—', ✓ the one ticked, ! the red one. */
function menuOf(props) {
  const more = headOf(props).actions;
  more.dispatch('click');
  const menu = document.body.querySelector('.kit-menu');
  return menu.children.map((node) => (node.classList.contains('kit-menu__sep') ? '—'
    : node.textContent + (node.getAttribute('aria-current') ? ' ✓' : '')
      + (node.classList.contains('kit-menu__item--danger') ? ' !' : '')));
}

test('the head holds the way back to the board and the kit’s «…», and nothing else', () => {
  const head = headOf({ role: 'owner' });
  assert.equal(head.lead.tagName, 'A');
  assert.equal(head.lead.getAttribute('href'), '#/');
  assert.equal(head.actions.tagName, 'BUTTON', 'one button, not a row of them');
  assert.equal(head.actions.getAttribute('aria-haspopup'), 'menu');
  assert.equal(head.actions.getAttribute('aria-label'), 'kit.more');
});

const OWNER = ['project.editTitle', 'groups.choose', 'detail.pause', 'detail.finish', 'kit.share.action'];

test('its owner: Edit, its group, pause and finish, Share, the public page, and Delete apart, last', () => {
  assert.deepEqual(menuOf({ role: 'owner', public_url: null }), [...OWNER, 'kit.public.action', '—', 'detail.delete !']);
  // The board's copy from before sharing has no role: it was the person's own.
  assert.deepEqual(menuOf({ public_url: null }), [...OWNER, 'kit.public.action', '—', 'detail.delete !']);
});

test('the status in the «…»: a paused project resumes, a closed one reopens, and a closed one isn’t finished again', () => {
  assert.deepEqual(menuOf({ role: 'owner', status: 'paused', public_url: null }).slice(0, 4),
    ['project.editTitle', 'groups.choose', 'detail.resume', 'detail.finish']);
  assert.deepEqual(menuOf({ role: 'owner', status: 'closed', public_url: null }).slice(0, 4),
    ['project.editTitle', 'groups.choose', 'detail.reopen', 'kit.share.action']);
});

test('the public page is ticked while it is on', () => {
  assert.deepEqual(menuOf({ role: 'owner', public_url: 'https://next.example/s/abc' }),
    [...OWNER, 'kit.public.action ✓', '—', 'detail.delete !']);
});

// Its name, colour and icon are the owner's: whoever edits it doesn't get «Edit».
test('whoever edits it pauses it and sees who has it; whoever follows it, only its group and who has it (how they leave it)', () => {
  const owner = { id: 1, name: 'Ana' };
  assert.deepEqual(menuOf({ role: 'edit', owner, public_url: 'https://next.example/s/abc' }),
    ['groups.choose', 'detail.pause', 'kit.share.people']);
  assert.deepEqual(menuOf({ role: 'view', owner }), ['groups.choose', 'kit.share.people']);
});

/** Its figures under the head (count.steps · detail.lastStep, as keys), with `props` on the project. */
function metaOf(props) {
  const main = document.createElement('main');
  document.body.append(main);
  state.project = { ...makeAccount({ projects: 1, steps: 3 })[0], ...props };
  renderProject(main, () => ({ element: document.createElement('header') }));
  const text = main.querySelector('.project-view__meta')?.textContent || '';
  main.remove();
  return text;
}

test('«last step» only where a step was taken: an entry carrying only the next one is none', () => {
  assert.match(metaOf({ entries_count: 3, steps_count: 2 }), /detail\.lastStep/);
  assert.doesNotMatch(metaOf({ entries_count: 1, steps_count: 0 }), /detail\.lastStep/, 'one entry, no step');
  // The board's copy from before the server counted steps: its entries stand for them.
  assert.match(metaOf({ entries_count: 2, steps_count: undefined }), /detail\.lastStep/);
});
