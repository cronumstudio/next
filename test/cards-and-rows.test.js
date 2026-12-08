/**
 * Next's cards and rows as every module's (suite-core docs/web-kit.md, «Same in every module»):
 * - Rule 5: a branch's step card, a finished branch's card and a step's dialog stay dialogs, with
 *   their ×, Escape and the backdrop, and their header holds the kit's «…» with what each does:
 *   correcting the step or the note (ticked while it is being corrected), and a step's Delete,
 *   last and in red, which still asks (Next has no trash). Escape with the «…» open closes it first.
 * - Rule 6: a finger across a row of Next's (an entry of the history, a finished branch, a project's
 *   head on the board, the overview's, what the search found) does nothing and keeps it (the kit's
 *   keepSwipe: `data-own-swipe`, so Cronum Work doesn't switch module); the line, what is in it and
 *   the chips slide sideways themselves and don't get it.
 * Drawn in the board's fake page (board-dom.js), with no dictionary: each text reads as its key.
 */
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';

let state;
let dialogs;
let renderProject;
let renderBoard;
let projectCard;
let renderOverview;
let renderSearch;

before(async () => {
  installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  dialogs = await import('../public/js/dialogs.js');
  ({ renderProject } = await import('../public/js/project.js'));
  ({ renderBoard, projectCard } = await import('../public/js/board.js'));
  ({ renderOverview } = await import('../public/js/overview.js'));
  ({ renderSearch } = await import('../public/js/search.js'));
});

// Every dialog a test opened goes with it: the kit's Escape is the top one's alone.
afterEach(() => {
  for (const dialog of document.body.querySelectorAll('dialog')) dialog.close();
});

/** A project of 130 steps: two branches finished on the way (done or abandoned) and one open. */
const projectWith = (props = {}) => ({ ...makeAccount({ projects: 1, steps: 130 })[0], ...props });
const mainOf = (p) => p.branches.find((b) => b.is_main);

/** The dialog's «…» in its header, or null. */
const moreOf = (dialog) => dialog.querySelector('.kit-dialog__tools')?.querySelector('[aria-haspopup="menu"]') ?? null;

/** The «…» pressed: the menu's entries in order, a separator as '—', ✓ the one ticked, ! the red one. */
function menuOf(dialog) {
  moreOf(dialog).dispatch('click');
  const menu = dialog.querySelector('.kit-menu');
  assert.ok(menu, 'the menu opens inside the dialog, which is modal');
  return menu.children.map((node) => (node.classList.contains('kit-menu__sep') ? '—'
    : node.textContent + (node.getAttribute('aria-current') ? ' ✓' : '')
      + (node.classList.contains('kit-menu__item--danger') ? ' !' : '')));
}

/** Picks the menu's entry `n` (it must be open). */
const pick = (dialog, n = 0) => dialog.querySelector('.kit-menu').children[n].dispatch('click');

/** The labels of the dialog's footer, as they are now. */
const footerOf = (dialog) => dialog.querySelector('.kit-dialog__footer').children.map((b) => b.textContent);

const settle = () => new Promise((r) => setImmediate(r));

/* ---------------------------------- rule 5 --------------------------------- */

test('a step card’s header: where it is, the kit’s «…» and its ×, no pencil of its own', () => {
  const project = projectWith();
  const dialog = dialogs.stepCard({ project, branch: mainOf(project) });
  const header = dialog.querySelector('.kit-dialog__header');
  assert.ok(header.querySelector('.step-card__where'));
  const more = moreOf(dialog);
  assert.equal(more.getAttribute('aria-label'), 'kit.more');
  assert.equal(header.querySelectorAll('[aria-pressed]').length, 0, 'nothing in the header toggles by itself');
  assert.equal(header.children.at(-1).getAttribute('aria-label'), 'kit.close', '× last');
});

test('its «…» corrects the step, ticked while it is corrected, and picked again goes back to the card', () => {
  const project = projectWith();
  const dialog = dialogs.stepCard({ project, branch: mainOf(project) });
  assert.deepEqual(menuOf(dialog), ['card.edit']);
  pick(dialog);
  assert.equal(dialog.querySelector('.kit-menu'), null, 'the menu closes as it is chosen');
  assert.ok(dialog.querySelector('.step-card__step').hidden, 'the fields show what the step carries');
  assert.deepEqual(footerOf(dialog), ['kit.cancel', 'kit.save']);
  assert.deepEqual(menuOf(dialog), ['card.edit ✓']);
  pick(dialog);
  assert.ok(!dialog.querySelector('.step-card__step').hidden);
  assert.deepEqual(footerOf(dialog), []);
  // Its ways are where they were, in the body.
  assert.equal(dialog.querySelectorAll('.step-card__way').length, 2, 'the main line: done and a sub-branch');
});

test('with no step written, its «…» writes one; on a project followed only, there is no «…»', () => {
  const project = projectWith();
  const branch = mainOf(project);
  const empty = { ...branch, tip: { ...branch.tip, next: '', next_summary: '' } };
  assert.deepEqual(menuOf(dialogs.stepCard({ project, branch: empty })), ['card.write']);
  const followed = projectWith({ role: 'view', owner: { id: 2, name: 'Ana' } });
  assert.equal(moreOf(dialogs.stepCard({ project: followed, branch: mainOf(followed) })), null);
});

test('a finished branch’s card: its «…» corrects its note, ticked meanwhile, and its footer stays as it was', () => {
  const project = projectWith();
  const finished = project.branches.find((b) => !b.is_main && b.status !== 'open');
  const dialog = dialogs.branchCard({ project, branch: finished });
  assert.deepEqual(footerOf(dialog), ['actions.reopen', 'chip.follow']);
  assert.deepEqual(menuOf(dialog), ['chip.editNote']);
  pick(dialog);
  assert.deepEqual(footerOf(dialog), ['kit.cancel', 'kit.save']);
  assert.deepEqual(menuOf(dialog), ['chip.editNote ✓']);
  pick(dialog);
  assert.deepEqual(footerOf(dialog), ['actions.reopen', 'chip.follow']);
  const followed = projectWith({ role: 'view', owner: { id: 2, name: 'Ana' } });
  assert.equal(moreOf(dialogs.branchCard({ project: followed, branch: followed.branches.find((b) => b.status !== 'open') })), null);
});

test('a step’s dialog: Delete is in its «…» alone, last and in red, and it still asks', async () => {
  const project = projectWith();
  const entry = project.entries.at(-3);
  const dialog = dialogs.entryDialog(project, entry);
  assert.equal(dialog.querySelector('.kit-dialog__extra'), null, 'nothing between the fields and the footer');
  assert.equal(dialog.querySelectorAll('.kit-link--danger').length, 0, 'no Delete link of its own');
  assert.deepEqual(footerOf(dialog), ['kit.cancel', 'kit.save']);
  assert.deepEqual(menuOf(dialog), ['editEntry.delete !']);
  pick(dialog);
  // Next has no trash: the kit's question, over the dialog, with its red Delete.
  const asked = document.body.querySelectorAll('dialog').at(-1);
  assert.notEqual(asked, dialog);
  assert.deepEqual(footerOf(asked), ['kit.cancel', 'kit.delete']);
  asked.querySelector('.kit-dialog__footer').children[0].dispatch('click');
  await settle();
  assert.ok(!asked.open, 'Cancel answers no');
  assert.ok(dialog.open, 'and the step’s dialog stays');
  // Whoever edits it deletes only a step they logged, but sees Delete on every one: on
  // someone else's, or one with no author, it asks nothing and says whom to ask.
  const edited = projectWith({ role: 'edit', owner: { id: 2, name: 'Ana' } });
  const others = dialogs.entryDialog(edited, edited.entries.at(-3));
  assert.deepEqual(menuOf(others), ['editEntry.delete !']);
  const dialogsBefore = document.body.querySelectorAll('dialog').length;
  pick(others);
  await settle();
  assert.equal(document.body.querySelectorAll('dialog').length, dialogsBefore, 'no question: it isn’t theirs to delete');
  assert.equal(document.body.querySelector('#kit-toasts')?.lastChild?.textContent, 'errors.not_yours');
  const before = state.user;
  state.user = { id: 7, name: 'Bea' };
  try {
    const main = mainOf(edited);
    const hers = { ...edited.entries.find((e) => e.branch_id === main.id), logged_by: 7 };
    assert.deepEqual(menuOf(dialogs.entryDialog(edited, hers)), ['editEntry.delete !']);
    assert.deepEqual(menuOf(dialogs.entryDialog(edited, { ...hers, logged_by: 2 })), ['editEntry.delete !']);
    const followed = projectWith({ role: 'view', owner: { id: 2, name: 'Ana' } });
    assert.equal(moreOf(dialogs.entryDialog(followed, { ...followed.entries.at(-3), logged_by: 7 })), null);
  } finally {
    state.user = before;
  }
});

test('Escape with the «…» open closes the menu, not the card; the next one closes the card', () => {
  const project = projectWith();
  const dialog = dialogs.stepCard({ project, branch: mainOf(project) });
  menuOf(dialog);
  // The browser asks the modal dialog with `cancel`; the kit's dialog lets its menu go first.
  let prevented = false;
  dialog.dispatch('cancel', { preventDefault() { prevented = true; } });
  assert.ok(prevented, 'the card stays');
  assert.equal(dialog.querySelector('.kit-menu'), null, 'the menu went');
  prevented = false;
  dialog.dispatch('cancel', { preventDefault() { prevented = true; } });
  assert.ok(!prevented, 'with no menu open, Escape is the card’s');
});

/* ---------------------------------- rule 6 --------------------------------- */

/** Whether `node` keeps a finger that goes across it, as the kit's keepSwipe leaves it. */
const keeps = (node) => node.hasAttribute('data-own-swipe') && node.classList.contains('kit-swipe');

/** Nothing in `node`, nor itself, keeps the finger: what slides sideways keeps sliding. */
const slides = (node) => !keeps(node) && !node.querySelectorAll('[data-own-swipe]').length;

test('in a project’s view the history’s entries and the finished branches keep the finger, the line doesn’t', () => {
  for (const props of [{}, { role: 'view', owner: { id: 2, name: 'Ana' } }]) {
    state.project = projectWith(props);
    // The history is under the summary's tab; the line and the finished branches, the lines'.
    state.route = { view: 'project', id: state.project.id, tab: 'summary' };
    const summary = document.createElement('main');
    renderProject(summary);
    const entries = summary.querySelectorAll('.entry');
    assert.ok(entries.length > 100);
    assert.ok(entries.every(keeps), 'every entry, corrected or only read');
    state.route = { view: 'project', id: state.project.id, tab: 'lines' };
    const main = document.createElement('main');
    renderProject(main);
    const finished = main.querySelectorAll('.closed-branch');
    assert.equal(finished.length, 2);
    assert.ok(finished.every(keeps));
    const line = main.querySelector('.graph');
    assert.ok(line && slides(line), 'the line and its cards and chips slide sideways');
    // Nothing that holds the line keeps the finger either: its pan-y would take the line's sideways.
    for (let at = line.parentNode; at && at !== main; at = at.parentNode) assert.ok(!keeps(at));
  }
});

test('on the board a project’s head keeps the finger; its card, its line and the filters don’t', () => {
  const p = projectWith();
  const card = projectCard(p);
  assert.ok(keeps(card.querySelector('.project__header')));
  assert.equal(card.querySelector('.project__header').getAttribute('data-ref'), `next:project:${p.id}`, 'still a place to drop things on');
  assert.ok(!keeps(card), 'not the card, which holds the line');
  assert.ok(slides(card.querySelector('.graph')));
  state.board = [p];
  const main = document.createElement('main');
  renderBoard(main);
  assert.ok(slides(main.querySelector('.filters')), 'the filters slide sideways');
  assert.ok(keeps(main.querySelector('.project__header')));
});

test('the overview’s rows keep the finger: the branches stuck and the latest steps; its range chips don’t', () => {
  const p = projectWith();
  state.overview = { days: state.days, since: '2000-01-01T00:00:00.000Z', projects: [p] };
  const main = document.createElement('main');
  renderOverview(main);
  const stuck = main.querySelectorAll('.stuck');
  assert.ok(stuck.length >= 1, 'its open branches have gone days without a step');
  assert.ok(stuck.every(keeps));
  const latest = main.querySelectorAll('.entry');
  assert.ok(latest.length > 100);
  assert.ok(latest.every(keeps));
  assert.ok(slides(main.querySelector('.filters')));
});

test('what the search found keeps the finger', () => {
  const found = (title) => ({ title, url: '#/p/1', state: 'open', where: 'Project 1' });
  state.search = { query: 'go', projects: [found('Project 1')], branches: [found('Branch 2')], steps: [found('Go on with 3')] };
  const main = document.createElement('main');
  renderSearch(main);
  const rows = main.querySelectorAll('.found');
  assert.equal(rows.length, 3);
  assert.ok(rows.every(keeps));
});
