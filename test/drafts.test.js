/**
 * What is being written in Next's dialogs, kept in the tab (drafts.js):
 * on a phone a tap over the sheet to hide the keyboard closed it with everything typed in it. Whatever
 * closes a step's card, the log dialog or a step's correction by itself (that tap, Escape, the window
 * taken away), what was written comes back when the same one opens again, for the same person, project,
 * branch and step; it goes once sent, or thrown away on purpose (Cancel, the ×, another way chosen).
 * Drawn in the board's fake page (board-dom.js), with no dictionary: each text reads as its key.
 */
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';

const ME = { id: 1, email: 'me@example.com' };
const SOMEONE = { id: 2, email: 'someone@example.com' };

let page;
let state;
let dialogs;
let offline;
let drafts;

before(async () => {
  page = installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  dialogs = await import('../public/js/dialogs.js');
  offline = await import('../public/js/offline.js');
  drafts = await import('../public/js/drafts.js');
});

beforeEach(() => {
  state.user = ME;
  drafts.dropDrafts();
});

afterEach(() => {
  for (const dialog of document.body.querySelectorAll('dialog')) dialog.close();
});

const projectWith = (props = {}) => ({ ...makeAccount({ projects: 1, steps: 20 })[0], ...props });
const mainOf = (p) => p.branches.find((b) => b.is_main);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/** Typing in a field: its focus first (the kit sees what it held), its value, and the input event the browser sends up to the dialog. */
function type(dialog, name, value) {
  const input = dialog.querySelector(`[name="${name}"]`);
  assert.ok(input, `the dialog has a field ${name}`);
  dialog.dispatch('focusin', { target: input });
  input.value = value;
  dialog.dispatch('input', { target: input });
}
const valueOf = (dialog, name) => dialog.querySelector(`[name="${name}"]`)?.value;
/** The dialog's × in its header (the kit's). */
const closeButton = (dialog) => dialog.querySelector('.kit-dialog__header').children.find((n) => n.classList.contains('kit-icon-btn'));
/** A footer button by its label (its key, with no dictionary). */
const footerButton = (dialog, label) => dialog.querySelector('.kit-dialog__footer').children.find((b) => b.textContent === label);
const keys = () => Array.from({ length: page.sessionStorage.length }, (_, i) => page.sessionStorage.key(i));

/** A step's card, Step done chosen, going on with a next step, and something written in it. */
function writeOnCard(project, branch) {
  const card = dialogs.stepCard({ project, branch });
  card.querySelector('.step-card__way.is-done').dispatch('click');
  card.querySelector('.step-card__option.is-next').dispatch('click');
  type(card, 'done', 'Half of it, the rest tomorrow');
  type(card, 'next', 'Write the tests');
  return card;
}

test('a step’s card closed by itself keeps what was written, and gives it back as it opens again', () => {
  const project = projectWith();
  const branch = mainOf(project);
  // The backdrop on an older kit, Escape, the window taken away: the dialog just closes.
  writeOnCard(project, branch).close();
  assert.deepEqual(keys(), [`next.draft.1.card.${project.id}.${branch.id}.${branch.tip.id}`], 'keyed by person, project, branch and step');
  const card = dialogs.stepCard({ project, branch });
  assert.equal(card.querySelector('.step-card__option.is-next').getAttribute('aria-pressed'), 'true', 'in the way it was written in');
  assert.equal(valueOf(card, 'next'), 'Write the tests');
  assert.equal(valueOf(card, 'done'), 'Half of it, the rest tomorrow');
  assert.equal(valueOf(card, 'done_title'), branch.tip.next, 'what the dot says, as it was');
  assert.equal(card.querySelector('.step-card__dot'), null, 'a note written is in sight, not folded away');
});

test('Escape asks first (the kit): «Keep writing» keeps the draft, «Discard» lets it go', async () => {
  const project = projectWith();
  const branch = mainOf(project);
  const card = writeOnCard(project, branch);
  const question = () => document.body.querySelectorAll('dialog').find((d) => d !== card && d.open);
  card.dispatch('cancel');
  await settle();
  footerButton(question(), 'kit.dialog.keepWriting').dispatch('click');
  await settle();
  assert.equal(card.open, true);
  assert.equal(keys().length, 1);
  card.dispatch('cancel');
  await settle();
  question().querySelector('.kit-btn--danger').dispatch('click');
  await settle();
  assert.equal(card.open, false);
  assert.deepEqual(keys(), [], 'thrown away on purpose: nothing to give back');
});

test('its × or another way throws it away', () => {
  const project = projectWith();
  const branch = mainOf(project);
  let card = writeOnCard(project, branch);
  closeButton(card).dispatch('click');
  assert.equal(card.open, false);
  assert.deepEqual(keys(), []);
  card = dialogs.stepCard({ project, branch });
  assert.equal(valueOf(card, 'next'), undefined, 'it opens as always');
  card.close();
  // Step done written, then Sub-branch chosen: what Step done had is no longer on screen, nor kept.
  card = writeOnCard(project, branch);
  card.querySelector('.step-card__way.is-fork').dispatch('click');
  assert.deepEqual(keys(), []);
  type(card, 'name', 'Plan B');
  card.close();
  card = dialogs.stepCard({ project, branch });
  assert.equal(card.querySelector('.step-card__way.is-fork').getAttribute('aria-pressed'), 'true');
  assert.equal(valueOf(card, 'name'), 'Plan B');
});

test('another step, another branch or another person: each its own, none given to the other', () => {
  const project = projectWith();
  const branch = mainOf(project);
  writeOnCard(project, branch).close();
  // A step logged since (from another screen, an assistant): the card is of another step.
  const moved = { ...branch, tip: { ...branch.tip, id: branch.tip.id + 1000, next: 'Something else' } };
  let card = dialogs.stepCard({ project: { ...project, branches: project.branches.map((b) => (b.id === branch.id ? moved : b)) }, branch: moved });
  assert.equal(valueOf(card, 'next'), undefined);
  card.close();
  state.user = SOMEONE;
  card = dialogs.stepCard({ project, branch });
  assert.equal(valueOf(card, 'next'), undefined, 'nobody else gets it, in a tab shared by two accounts');
  card.close();
  // Nobody known yet: nothing is kept.
  state.user = null;
  writeOnCard(project, branch).close();
  assert.equal(keys().length, 1, 'only ME’s');
});

test('a correction of the pending step that fails to send stays; once it goes, it goes', async () => {
  const project = projectWith();
  const branch = mainOf(project);
  let card = dialogs.stepCard({ project, branch });
  card.querySelector('.kit-dialog__tools').querySelector('[aria-haspopup="menu"]').dispatch('click');
  card.querySelector('.kit-menu').children[0].dispatch('click');
  type(card, 'next', 'Fixed title');
  // No outbox here (Next not mounted): the write can't go, the card says why and stays open.
  card.querySelector('form').dispatch('submit');
  await settle();
  assert.equal(card.open, true);
  assert.equal(keys().length, 1);
  card.close();
  card = dialogs.stepCard({ project, branch });
  assert.equal(valueOf(card, 'next'), 'Fixed title', 'the correction comes back, in the «…»’s way');
  // Now it goes: the outbox open and the session known, the server takes it.
  page.routes.set(`/api/entries/${branch.tip.id}`, { id: branch.tip.id });
  offline.openOutbox();
  try {
    await offline.adopt(ME);
    card.querySelector('form').dispatch('submit');
    await settle();
    assert.equal(card.open, false);
    assert.deepEqual(keys(), [], 'sent: nothing to give back');
  } finally {
    offline.closeOutbox();
    page.routes.delete(`/api/entries/${branch.tip.id}`);
  }
});

test('the log dialog keeps the project, the branch and the fields; Cancel throws them away', async () => {
  let dialog = dialogs.logStepDialog();
  type(dialog, 'project', 'Brand new');
  type(dialog, 'done_title', 'Sketched it');
  type(dialog, 'next', 'Show it');
  dialog.close();
  assert.deepEqual(keys(), ['next.draft.1.log']);
  dialog = dialogs.logStepDialog();
  assert.equal(valueOf(dialog, 'project'), 'Brand new');
  assert.equal(valueOf(dialog, 'done_title'), 'Sketched it');
  assert.equal(valueOf(dialog, 'next'), 'Show it');
  // New project, from the sidebar's foot, is a dialog of its own.
  const fresh = dialogs.logStepDialog({ fresh: true });
  assert.ok(!valueOf(fresh, 'project'), 'nothing of the other');
  fresh.close();
  footerButton(dialog, 'kit.cancel').dispatch('click');
  await settle();
  assert.equal(dialog.open, false);
  assert.deepEqual(keys(), []);
});

test('a step’s correction keeps what was changed; Cancel throws it away', async () => {
  const project = projectWith();
  const entry = project.entries.at(-3);
  let dialog = dialogs.entryDialog(project, entry);
  type(dialog, 'done', 'Said better');
  dialog.close();
  dialog = dialogs.entryDialog(project, entry);
  assert.equal(valueOf(dialog, 'done'), 'Said better');
  assert.equal(valueOf(dialog, 'done_title'), entry.done_title, 'the rest as the step has it');
  const other = dialogs.entryDialog(project, project.entries.at(-4));
  assert.equal(valueOf(other, 'done'), project.entries.at(-4).done, 'another step: its own text');
  other.close();
  footerButton(dialog, 'kit.cancel').dispatch('click');
  await settle();
  assert.deepEqual(keys(), []);
});

test('signing out forgets every draft of Next’s, and nothing else in the tab', () => {
  const project = projectWith();
  writeOnCard(project, mainOf(project)).close();
  page.sessionStorage.setItem('suite.deletion', 'kept');
  drafts.dropDrafts();
  assert.deepEqual(keys(), ['suite.deletion']);
  page.sessionStorage.removeItem('suite.deletion');
});
