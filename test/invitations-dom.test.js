/**
 * The invitations first in the sidebar (sharing.js, sidebar.js), the kit's cards (suite
 * invitation.js) as in every module, drawn in the board's fake page (board-dom.js) with no
 * dictionary:
 * - declined, the card goes at once, though the board itself didn't change;
 * - its colour is the project's, from the theme (--hue-<name>), not a CSS colour name;
 * - gone meanwhile (taken back, its project deleted), it leaves the sidebar when pressed (the
 *   server's 404) or when a notice names its project, and isn't left there to be pressed again;
 * - without signal its buttons are greyed out, with a line saying why;
 * - while one waits, ☰ carries a mark (shell.setMark), for the closed drawer of a phone.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount, boardForm, byActivity } from './board-data.js';

let page;
let main;
let waiting;
let stateModule;
const invitation = { project: { id: 900, name: 'Offered', color: 'slate' }, owner: { id: 7, name: 'Bea' }, permission: 'edit' };
const gone = { project: { id: 901, name: 'Gone', color: 'slate' }, owner: { id: 7, name: 'Bea' }, permission: 'view' };
const told = { project: { id: 902, name: 'Told', color: 'slate' }, owner: { id: 7, name: 'Bea' }, permission: 'view' };
const asked = [];
const named = (name) => shown().filter((card) => card.querySelector('strong')?.textContent === name);
/** What the sidebar told ☰ each time it was drawn: how many invitations wait. */
const marks = [];

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
    page.frame();
  }
};
const shown = () => main.querySelectorAll('.kit-invite');

before(async () => {
  page = installBoardDom();
  stateModule = await import('../public/js/state.js');
  const { state } = stateModule;
  const { renderNav } = await import('../public/js/sidebar.js');
  const account = makeAccount({ projects: 3, steps: 5 });
  page.routes.set('/api/projects?status=open&limit=40&days=60', () => byActivity(account).map((p) => boardForm(p)));
  page.routes.set('/api/project-groups', { groups: [], projects: [] });
  page.routes.set('/api/invitations', () => ({ invitations: waiting }));
  page.routes.set(/^\/api\/projects\/900\/shares\/\d+$/, (route, { method }) => {
    asked.push(`${method} ${route}`);
    waiting = waiting.filter((i) => i.project.id !== 900);
    return { ok: true };
  });
  // Taken back or deleted meanwhile: the server has no invitation to take up.
  page.routes.set('/api/projects/901/accept', (route, { method }) => {
    asked.push(`${method} ${route}`);
    return { httpStatus: 404, body: { error: 'no_pending_invitation' } };
  });
  main = document.createElement('main');
  document.body.append(main);
  waiting = [invitation];
  state.user = { id: 1, name: 'Ana' };
  state.route = { view: 'board', id: null };
  state.filter = 'open';
  // The kit's frame as the sidebar uses it: its nav, and the mark on ☰.
  const shell = { nav: main, setMark: (n) => marks.push(n) };
  stateModule.subscribe(() => renderNav(shell, {}));
  await stateModule.reload();
  await stateModule.refreshInvitations();
  await settle();
});

test('an invitation’s card takes the project’s colour from the theme, and ☰ says one waits', () => {
  assert.equal(shown().length, 1);
  assert.match(shown()[0].getAttribute('style') || '', /--invite-color: var\(--hue-slate\)/);
  assert.equal(marks.at(-1), 1);
});

test('declined, it leaves the board at once, and stays gone when the board comes again', async () => {
  const decline = shown()[0].querySelectorAll('button').find((b) => b.textContent === 'kit.invite.decline');
  decline.dispatch('click');
  await settle();
  assert.deepEqual(asked, ['DELETE /api/projects/900/shares/1']);
  assert.equal(shown().length, 0);
  await stateModule.reload();
  await stateModule.refreshInvitations();
  await settle();
  assert.equal(shown().length, 0);
});

test('gone meanwhile, accepting it takes its card away at once, saying so', async () => {
  waiting = [gone];
  await stateModule.refreshInvitations();
  await settle();
  assert.equal(named('Gone').length, 1);
  asked.length = 0;
  named('Gone')[0].querySelectorAll('button').find((b) => b.textContent === 'kit.invite.accept').dispatch('click');
  await settle();
  assert.deepEqual(asked, ['POST /api/projects/901/accept']);
  assert.equal(named('Gone').length, 0, 'not left there to be pressed again');
  waiting = [];
});

test('a notice naming a project the person is invited to asks for the invitations again: one taken back leaves', async () => {
  waiting = [told];
  await stateModule.refreshInvitations();
  await settle();
  assert.equal(named('Told').length, 1);
  waiting = [];
  await stateModule.applyLive([{ data: { project_id: 902 } }]);
  await settle();
  assert.equal(named('Told').length, 0);
});

test('without signal its buttons are greyed out, with a line saying why, and pressing asks nothing', async () => {
  waiting = [told];
  await stateModule.refreshInvitations();
  await settle();
  stateModule.state.offline = true;
  stateModule.notify();
  await settle();
  const buttons = named('Told')[0].querySelectorAll('button');
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every((b) => b.disabled));
  assert.equal(main.querySelectorAll('.kit-invites__offline').length, 1);
  asked.length = 0;
  buttons[1].dispatch('click');
  await settle();
  assert.deepEqual(asked, []);
  assert.equal(named('Told').length, 1, 'still in sight: nothing is lost');
  stateModule.state.offline = false;
  stateModule.notify();
  await settle();
  assert.ok(named('Told')[0].querySelectorAll('button').every((b) => !b.disabled));
  assert.equal(main.querySelectorAll('.kit-invites__offline').length, 0);
  waiting = [];
  await stateModule.refreshInvitations();
});
