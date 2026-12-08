/**
 * Where Next shows what its things are linked with in Cronum Work (the kit's Linked row): the
 * project's head, a step's card (also on a project followed only), a secondary branch's and a
 * finished branch's card, and the dialog of a step already taken. Drawn in the board's fake page
 * (board-dom.js), which is no host: each row is there, hidden, as it is until the host answers;
 * one row per project however often its view is drawn again.
 */
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';

let state;
let dialogs;
let renderProject;

before(async () => {
  installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  dialogs = await import('../public/js/dialogs.js');
  ({ renderProject } = await import('../public/js/project.js'));
});

afterEach(() => {
  for (const dialog of document.body.querySelectorAll('dialog')) dialog.close();
});

const projectWith = (props = {}) => ({ ...makeAccount({ projects: 1, steps: 130 })[0], ...props });
const rows = (node) => node.querySelectorAll('.kit-linked');

test('the project’s head has its row, the same one each time the view is drawn again', () => {
  for (const props of [{}, { role: 'view', owner: { id: 2, name: 'Ana' } }]) {
    state.project = projectWith(props);
    state.route = { view: 'project', id: state.project.id, tab: 'lines' };
    const main = document.createElement('main');
    renderProject(main);
    const [row] = rows(main.querySelector('.project-view'));
    assert.ok(row, 'a row under the head');
    // Whoever only follows it can't link: the row is there only when it has something.
    assert.equal(row.hasAttribute('data-only-with'), props.role === 'view');
    renderProject(main);
    assert.equal(rows(main)[0], row, 'drawn again, the same row: its links aren’t asked again');
  }
});

test('a step’s card has its row, on a project followed only too; a secondary branch adds its own', () => {
  const project = projectWith();
  const main = project.branches.find((b) => b.is_main);
  assert.equal(rows(dialogs.stepCard({ project, branch: main })).length, 1);
  const side = project.branches.find((b) => !b.is_main && b.status === 'open');
  const both = rows(dialogs.stepCard({ project, branch: side }));
  assert.equal(both.length, 2, 'the step’s and the branch’s');
  // Under the step's, the branch's says it is the branch's and has no «+ Link» of its own (styles.css).
  assert.equal(both[0].classList.contains('is-secondary'), false);
  assert.equal(both[1].classList.contains('is-secondary'), true);
  assert.notEqual(both[1].querySelector('.kit-linked__label').textContent, both[0].querySelector('.kit-linked__label').textContent);
  assert.equal(both[0].hasAttribute('data-only-with'), false, 'whoever edits it has the step’s row, to link');
  const followed = projectWith({ role: 'view', owner: { id: 2, name: 'Ana' } });
  const [step] = rows(dialogs.stepCard({ project: followed, branch: followed.branches.find((b) => b.is_main) }));
  assert.ok(step);
  // Following it only, nothing can be linked: an empty row was a label alone over the branch's.
  assert.equal(step.hasAttribute('data-only-with'), true, 'the step’s row only when it has something');
  const followedSide = followed.branches.find((b) => !b.is_main && b.status === 'open');
  assert.equal(rows(dialogs.stepCard({ project: followed, branch: followedSide }))[0].hasAttribute('data-only-with'), true);
});

test('a finished branch’s card and a step already taken keep what they were linked with', () => {
  const project = projectWith();
  const finished = project.branches.find((b) => !b.is_main && b.status !== 'open');
  assert.equal(rows(dialogs.branchCard({ project, branch: finished })).length, 1);
  const taken = project.entries.find((e) => e.next && e.id !== project.branches.find((b) => b.is_main).tip?.id);
  assert.equal(rows(dialogs.entryDialog(project, taken)).length, 1);
  const without = { ...taken, next: '' };
  assert.equal(rows(dialogs.entryDialog(project, without)).length, 0, 'an entry that proposed nothing has no step to link');
});
