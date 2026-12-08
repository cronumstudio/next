/**
 * What Next does for the links of Cronum Work (cards.js), as the host calls it:
 * - «Add to Next» with a task's long title cuts it to a step's and keeps it whole in the detail.
 * - Something linked "done together" done elsewhere logs the step, as the card's «Log the step»
 *   would; only a step still pending, and only by whoever may write in the project.
 * - Next's own search finds in the projects the person accepted too, as the board shows them.
 *
 *   npm test (node --test test/step-cards.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-step-cards-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { cards, searchNext } = await import('../server/cards.js');

const { run, get } = suite.database;
const person = (username) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username, `${username}@example.com`,
).lastInsertRowid);
const share = (projectId, userId, permission) => run(
  `INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at)
   VALUES (?, ?, ?, 1, datetime('now'))`, projectId, userId, permission,
);

// What the host's links hear, as Cronum Work would: Next on its own has none.
const heard = [];
suite.links = {
  done: (type, id, isDone) => heard.push(['done', type, Number(id), isDone]),
  changed: (type, id) => heard.push(['changed', type, Number(id)]),
};

const ana = person('ana');
const ben = person('ben');
const cat = person('cat');

test('a title longer than a step’s is cut, not refused, and kept whole in the detail', () => {
  const long = `Write ${'the long task title '.repeat(12)}end`;
  assert.ok(long.length > store.TITLE_MAX);
  const alone = get('SELECT * FROM entries WHERE id = ?', cards.step.create(ana, { title: long }));
  assert.equal(alone.next.length, store.TITLE_MAX);
  assert.ok(alone.next.endsWith('…'));
  assert.equal(alone.next_detail, long);

  const project = store.createProject(ana.id, { name: 'Placed', next: 'Go on' });
  const placed = get('SELECT * FROM entries WHERE id = ?', cards.step.create(ana, { title: long, place: String(project.id) }));
  assert.equal(placed.next.length, store.TITLE_MAX);
  assert.equal(placed.next_detail, long);

  const short = get('SELECT * FROM entries WHERE id = ?', cards.step.create(ana, { title: 'Short one', place: String(project.id) }));
  assert.equal(short.next, 'Short one');
  assert.equal(short.next_detail, '', 'a title that fits has no detail added');
});

test('done elsewhere, a pending step is logged with its title, and its links hear it', () => {
  const project = store.createProject(ana.id, { name: 'Together', doneTitle: 'Begun', next: 'Ship the build', nextDetail: 'How.' });
  const main = store.defaultBranch(project.id);
  const step = store.tipOf(main.id);
  heard.length = 0;
  cards.step.complete(ana, step.id, true);
  const tip = store.tipOf(main.id);
  assert.notEqual(tip.id, step.id, 'a new entry');
  assert.equal(tip.done_title, 'Ship the build', 'what was done is the step');
  assert.equal(tip.next, '', 'the next step is left to write, as the card leaves it');
  assert.equal(tip.logged_by, ana.id);
  assert.equal(cards.step.read(ana, step.id).state, 'done');
  assert.deepEqual(heard.filter(([kind]) => kind === 'done'), [['done', 'step', step.id, true]],
    'the step tells its links once (suite-core links.js keeps it from going back to where it came from)');

  // Already done: nothing more, however often it comes.
  cards.step.complete(ana, step.id, true);
  assert.equal(store.tipOf(main.id).id, tip.id);
});

test('undone elsewhere, or a step that isn’t pending, stays as it is', () => {
  const project = store.createProject(ana.id, { name: 'Untouched', next: 'Maybe' });
  const main = store.defaultBranch(project.id);
  const step = store.tipOf(main.id);
  cards.step.complete(ana, step.id, false);
  assert.equal(store.tipOf(main.id).id, step.id, 'unticking logs nothing, and unlogs nothing');

  const branch = store.forkBranch(ana.id, project.id, { name: 'Side', next: 'Try it' });
  store.updateBranch(ana.id, branch.branch.id, { status: 'abandoned', note: 'No.' });
  cards.step.complete(ana, branch.entry.id, true);
  assert.equal(store.tipOf(branch.branch.id).id, branch.entry.id, 'a cancelled step is not logged');
  cards.step.complete(ana, 999999, true);
});

test('paused, the project wakes up, as logging a step from the card does', () => {
  const project = store.createProject(ana.id, { name: 'Sleeping', next: 'Wake up' });
  store.updateProject(ana.id, project.id, { status: 'paused' });
  const step = store.tipOf(store.defaultBranch(project.id).id);
  cards.step.complete(ana, step.id, true);
  assert.equal(get('SELECT status FROM next_projects WHERE id = ?', project.id).status, 'active');
});

test('whoever only follows the project can’t log it from elsewhere; whoever edits it can', () => {
  const project = store.createProject(ana.id, { name: 'Shared steps', next: 'First' });
  share(project.id, ben.id, 'view');
  share(project.id, cat.id, 'edit');
  const main = store.defaultBranch(project.id);
  const step = store.tipOf(main.id);
  assert.throws(() => cards.step.complete(ben, step.id, true), (err) => err.status === 403);
  assert.equal(store.tipOf(main.id).id, step.id);
  cards.step.complete(cat, step.id, true);
  assert.equal(store.tipOf(main.id).logged_by, cat.id);
});

test('Next’s search finds in the projects someone accepted, and not in those offered only', () => {
  const project = store.createProject(ana.id, { name: 'Zephyr launch', next: 'Zephyr copy' });
  store.forkBranch(ana.id, project.id, { name: 'Zephyr ads', next: 'Book the ads' });
  const found = (user) => searchNext(user, 'zephyr');
  assert.deepEqual(found(ben).projects, []);
  run(`INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at)
       VALUES (?, ?, 'view', 0, datetime('now'))`, project.id, ben.id);
  assert.deepEqual(found(ben).projects, [], 'an offer not yet accepted shows nothing');
  run('UPDATE next_project_shares SET accepted = 1 WHERE project_id = ? AND user_id = ?', project.id, ben.id);
  const seen = found(ben);
  assert.deepEqual(seen.projects.map((p) => p.title), ['Zephyr launch']);
  assert.deepEqual(seen.branches.map((b) => b.title), ['Zephyr ads']);
  assert.ok(seen.steps.some((s) => s.title === 'Zephyr copy'));
  assert.deepEqual(found(ana).projects.map((p) => p.title), ['Zephyr launch'], 'its owner still finds it');
  // The links' own search stays the owner's: what someone links is theirs.
  assert.deepEqual(cards.project.search(ben, 'zephyr'), []);
});

test('the assistant’s answers give the ids a step and a branch are linked by', async () => {
  const { TOOLS } = await import('../server/mcp-tools.js');
  const call = (name, args) => TOOLS.find((t) => t.name === name).handler(ana, args).content[0].text;
  const project = store.createProject(ana.id, { name: 'Linkable', next: 'Main step' });
  const main = store.defaultBranch(project.id);
  const mainTip = store.tipOf(main.id);
  const ids = `[step ${mainTip.id}, branch ${main.id}]`;
  assert.ok(call('list_projects', {}).includes(ids));
  assert.ok(call('project_history', { project: 'Linkable' }).includes(ids));
  const side = store.forkBranch(ana.id, project.id, { fromBranchId: main.id, name: 'Other', next: 'Side step' });
  const both = call('project_history', { project: 'Linkable' });
  assert.ok(both.includes(ids) && both.includes(`[step ${side.entry.id}, branch ${side.branch.id}]`), both);
  assert.match(both, /module "next", type "step" or "branch"/);
  const taken = call('start_step', { project: 'Linkable', branch: 'Other', agent: 'Claude Code' });
  assert.ok(taken.includes(`[step ${side.entry.id}, branch ${side.branch.id}]`), taken);
});

test('whoever accepted a project sees its links’ cards and hears of them; the pickers stay one’s own', () => {
  const dan = person('dan');
  const project = store.createProject(ana.id, { name: 'Followed', next: 'Their step' });
  const main = store.defaultBranch(project.id);
  const step = store.tipOf(main.id);
  assert.equal(cards.project.read(dan, project.id), null, 'not shared: hidden');
  share(project.id, dan.id, 'view');
  assert.equal(cards.project.read(dan, project.id).title, 'Followed');
  assert.equal(cards.branch.read(dan, main.id).title, 'Followed');
  assert.equal(cards.step.read(dan, step.id).title, 'Their step');
  assert.equal(cards.step.readMany(dan, [step.id]).get(String(step.id)).title, 'Their step');
  assert.deepEqual(cards.project.audience(project.id).sort(), [ana.id, dan.id].sort());
  assert.deepEqual(cards.step.audience(step.id).sort(), [ana.id, dan.id].sort());
  assert.equal(cards.project.editable(dan, project.id), false, 'to follow only: no linking from it');
  assert.deepEqual(cards.step.search(dan, 'their'), []);
});
