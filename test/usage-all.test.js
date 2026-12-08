/**
 * usageAll, what the admin's list of every account asks of Next (suite-core
 * usage.js, peaksOf): for each id it is given, what usageOf answers for that
 * id, in a fixed number of statements however many people there are.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-usage-all-'));
process.env.DATA_DIR = DATA_DIR;

const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');

const { db, run } = suite.database;
const seen = [];
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { seen.push(sql); return prepare(sql); };
/** What `fn` returns and the statements it prepared (suite/db.js prepares one per call). */
const counting = (fn) => {
  seen.length = 0;
  const value = fn();
  return { value, statements: seen.length, sql: [...seen] };
};

const newUser = (name) => Number(run(
  "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '!')", name, name,
).lastInsertRowid);

const people = {};
before(() => {
  // Someone with a bit of everything: a project in each status, steps, a fork's opening
  // entry (no step), a branch done with its last step (a step) and one abandoned.
  const all = newUser('everything');
  people.all = all;
  const a = store.createProject(all, { name: 'Active', doneTitle: 'Start', done: 'Started.', next: 'Go on' });
  const main = store.branchesOf(a.id)[0];
  store.addEntry(all, a.id, { branchId: main.id, doneTitle: 'Two', done: 'Second.', next: 'Third' });
  const { branch: side } = store.forkBranch(all, a.id, { name: 'Side', next: 'Side step' });
  store.addEntry(all, a.id, { branchId: side.id, doneTitle: 'Side one', done: 'On the side.', next: 'Finish it' });
  store.addEntry(all, a.id, { branchId: side.id, doneTitle: 'Side done', done: 'Finished.', closeBranch: true });
  const { branch: dead } = store.forkBranch(all, a.id, { name: 'Dead end', next: 'Try this' });
  store.updateBranch(all, dead.id, { status: 'abandoned', note: 'Went nowhere.' });
  const paused = store.createProject(all, { name: 'Paused', next: 'Later' });
  store.updateProject(all, paused.id, { status: 'paused' });
  const closed = store.createProject(all, { name: 'Closed', doneTitle: 'Done', done: 'All of it.', next: 'Nothing' });
  store.updateProject(all, closed.id, { status: 'closed' });

  // Only projects without a step: the opening entries count as none.
  people.empty = newUser('only-openings');
  store.createProject(people.empty, { name: 'Just born', next: 'Begin' });
  store.createProject(people.empty, { name: 'Also born', next: 'Begin too' });

  // Only closed projects: none counts for the cap, the steps still do.
  people.closed = newUser('all-closed');
  const old = store.createProject(people.closed, { name: 'Old', doneTitle: 'Did', done: 'Did it.', next: 'Rest' });
  store.updateProject(people.closed, old.id, { status: 'closed' });

  // A date as some old row may keep it (not ISO): usageAll answers it as stored, as usageOf does.
  people.odd = newUser('odd-date');
  const o = store.createProject(people.odd, { name: 'Odd', doneTitle: 'Did', done: 'Did it.', next: 'More' });
  run('UPDATE entries SET created_at = ? WHERE project_id = ?', '2099-01-01 10:00:00', o.id);

  // Nobody's had a single thing here.
  people.nothing = newUser('nothing');

  // Many more like the first, for the statements not to grow with them.
  people.many = Array.from({ length: 40 }, (_, i) => {
    const id = newUser(`many-${i}`);
    for (let j = 0; j <= i % 3; j += 1) {
      const p = store.createProject(id, { name: `P${j}`, doneTitle: 'Start', done: 'Started.', next: 'Next' });
      if (j === 1) store.updateProject(id, p.id, { status: 'paused' });
    }
    return id;
  });
});
after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test('usageAll answers for each id what usage answers for it, every id in the Map', () => {
  const m = createModule();
  assert.equal(m.usageAll, store.usageAll);
  assert.equal(m.storage, undefined, 'Next keeps no files');
  assert.equal(m.storageAll, undefined);

  const ids = [people.all, people.empty, people.closed, people.odd, people.nothing, ...people.many, 999999];
  const answers = m.usageAll(ids);
  assert.ok(answers instanceof Map);
  assert.equal(answers.size, ids.length);
  for (const id of ids) {
    assert.ok(answers.has(id), `${id} is in the Map, keyed as it was passed`);
    assert.deepEqual(answers.get(id), m.usage(id), `usage of ${id}`);
  }

  // The cases are what they mean to be, not just alike.
  const counts = (id) => Object.fromEntries(answers.get(id).counts.map((c) => [c.id, c.count]));
  // Active and paused projects; steps: two on main, two on the side (its last one closing it) and the
  // closed project's.
  assert.deepEqual(counts(people.all), { projects: 2, entries: 5 });
  assert.equal(counts(people.all).projects, store.activeProjectsOf(people.all), "the barrier's count");
  assert.deepEqual(counts(people.empty), { projects: 2, entries: 0 });
  assert.deepEqual(counts(people.closed), { projects: 0, entries: 1 });
  assert.equal(answers.get(people.odd).active_at, '2099-01-01 10:00:00');
  for (const nobody of [people.nothing, 999999]) {
    assert.deepEqual(answers.get(nobody), {
      counts: [{ id: 'projects', count: 0, feature: 'projects.max' }, { id: 'entries', count: 0 }],
      active_at: null,
    });
  }
});

test('with { activity: false } (suite-core 0.275.0): the same counts, active_at null, its MAXes not run', () => {
  const ids = [people.all, people.empty, people.closed, people.odd, people.nothing, ...people.many, 999999];
  const all = store.usageAll(ids);
  const quiet = counting(() => store.usageAll(ids, { activity: false }));
  assert.equal(quiet.statements, 2);
  assert.ok(!quiet.sql.some((sql) => sql.includes('MAX(')), 'no MAX asked');
  for (const id of ids) {
    assert.deepEqual(quiet.value.get(id), { ...all.get(id), active_at: null }, `usage of ${id}`);
    assert.deepEqual(store.usageOf(id, { activity: false }), quiet.value.get(id));
  }
  assert.equal(all.get(people.odd).active_at, '2099-01-01 10:00:00', 'not vacuous: a date when asked');
  const one = counting(() => store.usageOf(people.all, { activity: false }));
  assert.equal(one.statements, 2);
  assert.ok(!one.sql.some((sql) => sql.includes('MAX(')));
  // Asked for, or not said: as before.
  assert.deepEqual(store.usageAll(ids, { activity: true }), all);
  assert.deepEqual(store.usageOf(people.all, { activity: true }), store.usageOf(people.all));
  assert.equal(counting(() => store.usageOf(people.all, {})).statements, 3);
});

test('a bad id is nobody, as for usage, and keeps its own key', () => {
  const bad = [undefined, 'nonsense', String(people.all)];
  const answers = store.usageAll(bad);
  assert.equal(answers.size, 3);
  for (const key of bad) assert.deepEqual(answers.get(key), store.usageOf(key));
  assert.deepEqual(store.usageAll([]), new Map());
});

test('usageAll asks a fixed number of statements, whatever the number of people', () => {
  const few = counting(() => store.usageAll([people.all, people.nothing]));
  const many = counting(() => store.usageAll([people.all, people.empty, people.closed, people.odd, ...people.many]));
  assert.equal(few.statements, 3);
  assert.equal(many.statements, few.statements);
  // One by one it is as many per person.
  assert.equal(counting(() => store.usageOf(people.all)).statements, 3);
  // Past 500, a batch more: IN (…) never gets longer than that.
  const lots = Array.from({ length: 501 }, (_, i) => 1_000_000 + i);
  assert.equal(counting(() => store.usageAll(lots)).statements, 6);

  // The steps are counted on idx_entries_steps, as usageOf's are (migration 8, store.js IS_STEP).
  const steps = many.sql.find((sql) => sql.includes('trim('));
  const ids = [people.all, people.empty, people.closed, people.odd, ...people.many];
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${steps}`).all(...ids).map((r) => r.detail).join(' | ');
  assert.match(plan, /idx_entries_steps/);
});
