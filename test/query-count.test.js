/**
 * The heavy reads cost a fixed number of SQL statements, whatever the size of
 * the history: project_history reads the page it shows (not the whole
 * history), session_review and the step search don't ask once per branch, and
 * the cards Cronum Work reads come in a batch (readMany) that answers what
 * read() answers. scripts/bench-queries.js measures the same on a big account.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-queries-'));
process.env.DATA_DIR = DATA_DIR;

const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { cards, searchNext } = await import('../server/cards.js');

const { db, run, get, all } = suite.database;
const seen = [];
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { seen.push(sql); return prepare(sql); };
/** What `fn` returns and the statements it prepared. */
const counting = (fn) => {
  seen.length = 0;
  const value = fn();
  return { value, statements: seen.length, sql: [...seen] };
};

const newUser = (name) => get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '!')", name, name,
).lastInsertRowid);
const tool = (name) => TOOLS.find((t) => t.name === name);
const say = (answer) => answer.content.map((c) => c.text).join('\n');

let me;
let other;
/** A project with `steps` steps on main and an open side branch with two, opened halfway. */
function project(name, steps) {
  const p = store.createProject(me.id, { name, doneTitle: 'Start', done: 'Started.', next: 'Step 1' });
  const main = store.branchesOf(p.id)[0];
  for (let i = 1; i <= steps; i += 1) {
    if (i === Math.ceil(steps / 2)) {
      const { branch } = store.forkBranch(me.id, p.id, { name: 'Side', next: 'Side step 1' });
      store.addEntry(me.id, p.id, { branchId: branch.id, doneTitle: 'Side 1', done: 'Side one.', next: 'Side step 2' });
    }
    store.addEntry(me.id, p.id, { branchId: main.id, doneTitle: `Done ${i}`, done: `Step ${i} done.`, next: `Step ${i + 1}` });
  }
  return p;
}

before(() => {
  me = newUser('queries');
  other = newUser('someone-else');
  project('Small', 6);
  project('Big', 120);
});
after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test('project_history reads the page it shows, in as many statements for 6 steps as for 120', () => {
  const small = counting(() => say(tool('project_history').handler(me, { project: 'Small' })));
  const big = counting(() => say(tool('project_history').handler(me, { project: 'Big' })));
  assert.equal(big.statements, small.statements);
  assert.ok(big.statements <= 8, `${big.statements} statements`);
  // No statement reads a project's entries whole: the page has a LIMIT.
  assert.ok(!big.sql.some((sql) => /FROM entries WHERE project_id IN/.test(sql)), big.sql.join('\n'));

  // And it is the same history as the project's page has.
  const detail = store.projectDetail(me.id, store.findProjectByName(me.id, 'Big').id);
  const recent = [...detail.entries].reverse();
  assert.match(big.value, new RegExp(`— ${recent.length} entries, the 10 most recent:`));
  const shown = [...big.value.matchAll(/ {2}Done: (.+)/g)].map((m) => m[1]);
  assert.deepEqual(shown, recent.slice(0, 10).filter((e) => e.done).map((e) => `${e.done_title} — ${e.done}`));

  const further = say(tool('project_history').handler(me, { project: 'Big', offset: 100, limit: 30 }));
  assert.match(further, new RegExp(`numbers 101 to ${recent.length} counting from the most recent:`));
  assert.ok(!further.includes('Older entries'));

  const side = say(tool('project_history').handler(me, { project: 'Big', branch: 'Side' }));
  assert.match(side, /branch Side — 2 entries:/);
  assert.match(side, /\(opens the branch from "main"\)/);
  assert.match(say(tool('project_history').handler(me, { project: 'Big', offset: 500 })), /entries, none past 500\./);
});

test('the board ranks and counts on indexes, in as many statements for 2 projects as for 12', () => {
  const two = counting(() => store.listProjects(me.id, { status: 'open', entriesLimit: 40 }));
  for (let i = 0; i < 10; i += 1) project(`More ${i}`, 3);
  const twelve = counting(() => store.listProjects(me.id, { status: 'open', entriesLimit: 40 }));
  assert.equal(twelve.statements, two.statements);
  const big = twelve.value.find((p) => p.name === 'Big');
  assert.equal(big.entries_count, 123);
  assert.equal(big.steps_count, 122, 'the entry a branch is opened with is no step');
  assert.ok(big.entries.length >= 40 && big.entries.length <= 42, 'the 40 most recent, and the tips left out');
  // The steps are counted on idx_entries_steps: the partial index only serves a query
  // whose words are its own (migration 8 and store.js IS_STEP).
  const steps = twelve.sql.find((sql) => sql.includes('trim('));
  const plan = all(`EXPLAIN QUERY PLAN ${steps}`, ...twelve.value.map((p) => p.id)).map((r) => r.detail).join(' | ');
  assert.match(plan, /idx_entries_steps/);
  const usage = counting(() => store.usageOf(me.id));
  const usagePlan = all(`EXPLAIN QUERY PLAN ${usage.sql.find((sql) => sql.includes('trim('))}`, me.id)
    .map((r) => r.detail).join(' | ');
  assert.match(usagePlan, /idx_entries_steps/);
});

test('session_review and the step search ask once, not once per branch', () => {
  const review = () => counting(() => say(tool('session_review').handler(me, {})));
  const before = review();
  for (let i = 0; i < 5; i += 1) project(`Today ${i}`, 2);
  const afterMore = review();
  assert.equal(afterMore.statements, before.statements);
  assert.match(afterMore.value, /Today 4, branch main — logged .* — next: Step 3/);

  const search = counting(() => cards.step.search(me, 'step'));
  assert.equal(search.statements, 1);
  assert.equal(search.value.length, 20);
  assert.ok(search.value.every((c) => c.state === 'open' && c.title));
  assert.equal(counting(() => cards.step.search(me, 'nothing like it')).value.length, 0);
});

test("The sidebar's search asks three statements, whatever it finds, and only among one's own", () => {
  const found = counting(() => searchNext(me, 'side'));
  assert.equal(found.statements, 3);
  assert.ok(found.value.branches.length > 1 && found.value.branches.every((b) => b.title === 'Side' && b.state === 'open'));
  assert.equal(found.value.steps.length, 20);
  assert.ok(found.value.steps.every((s) => /^Side/.test(s.title) && /^#\/p\/\d+\/s\/\d+$/.test(s.url)));
  assert.equal(counting(() => searchNext(me, 'Done 1')).value.steps[0].state, 'done');
  assert.deepEqual(searchNext(other, 'side'), { query: 'side', projects: [], branches: [], steps: [] });
  assert.deepEqual(counting(() => searchNext(me, ' ')), { value: { query: '', projects: [], branches: [], steps: [] }, statements: 0, sql: [] });
});

test('readMany answers what read answers, in a fixed number of statements', () => {
  const steps = all('SELECT id FROM entries ORDER BY id').map((e) => e.id);
  const mine = store.createProject(me.id, { name: 'Gone soon', next: 'Never' });
  const goneStep = store.tipOf(store.branchesOf(mine.id)[0].id).id;
  store.deleteProject(me.id, mine.id);
  const theirs = store.createProject(other.id, { name: 'Theirs', next: 'Their step' });
  const theirStep = store.tipOf(store.branchesOf(theirs.id)[0].id).id;
  const ids = [...steps.slice(0, 40), goneStep, theirStep, 'nonsense', String(steps[1])];

  for (const viewer of [me, null]) {
    const many = counting(() => cards.step.readMany(viewer, ids));
    // And one for the projects shared with the viewer, once, when one isn't theirs.
    assert.ok(many.statements <= 4, `${many.statements} statements`);
    for (const id of ids) assert.deepEqual(many.value.get(String(id)), cards.step.read(viewer, id), `step ${id}`);
    const states = new Set([...many.value.values()].map((c) => c?.state ?? c));
    for (const state of ['open', 'done', 'gone']) assert.ok(states.has(state), state);
  }
  assert.equal(cards.step.readMany(me, [theirStep]).get(String(theirStep)), null);

  const branches = [...all('SELECT id FROM branches').map((b) => b.id), 999999];
  const projects = [...all('SELECT id FROM next_projects').map((p) => p.id), 999999];
  for (const viewer of [me, other, null]) {
    const b = counting(() => cards.branch.readMany(viewer, branches));
    assert.ok(b.statements <= 3, `${b.statements} statements`);
    for (const id of branches) assert.deepEqual(b.value.get(String(id)), cards.branch.read(viewer, id), `branch ${id}`);
    const p = counting(() => cards.project.readMany(viewer, projects));
    assert.ok(p.statements <= 2, `${p.statements} statements`);
    for (const id of projects) assert.deepEqual(p.value.get(String(id)), cards.project.read(viewer, id), `project ${id}`);
  }
});

test('log_progress reads the other branches\' steps at once', () => {
  const p = store.findProjectByName(me.id, 'Small');
  const log = () => counting(() => say(tool('log_progress').handler(me, {
    project: 'Small', branch: 'main', done_title: 'One more', done: 'Done.', next: 'Then this',
  })));
  const one = log();
  for (let i = 2; i <= 6; i += 1) store.forkBranch(me.id, p.id, { fromBranchId: store.branchesOf(p.id)[0].id, name: `Path ${i}`, next: `Path ${i} step` });
  const six = log();
  assert.equal(six.statements, one.statements);
  assert.match(six.value, /Path 6: Path 6 step/);
});
