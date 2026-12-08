/**
 * metrics, what the admin's Usage tab asks of Next (suite-core metrics.js): the steps logged by
 * whose they are and by UTC day, the people left out, the figures of the period, the words in
 * five languages, and a fixed number of statements however many people there are.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-metrics-'));
process.env.DATA_DIR = DATA_DIR;

const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');

const { db, run } = suite.database;
const seen = [];
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { seen.push(sql); return prepare(sql); };

const newUser = (name) => Number(run(
  "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '!')", name, name,
).lastInsertRowid);

const SINCE = '2026-11-23T00:00:00.000Z';
const LANGS = ['en', 'es', 'fr', 'de', 'it'];
const who = {};
const mine = (rows, id) => rows.filter((r) => r.user_id === id).map((r) => [r.day, r.count]);

before(() => {
  who.ana = newUser('ana');
  who.bea = newUser('bea');
  who.test = newUser('test-account');

  // Ana: steps on two days (and one before the period), a branch with a step, a second project
  // with no step, and the first shared to edit with Bea, who logs a step in it.
  const a = store.createProject(who.ana, { name: 'Cafe', doneTitle: 'One', done: 'First.', next: 'Two' });
  const main = store.branchesOf(a.id)[0];
  store.addEntry(who.ana, a.id, { branchId: main.id, doneTitle: 'Two', done: 'Second.', next: 'Three' });
  store.addEntry(who.ana, a.id, { branchId: main.id, doneTitle: 'Three', done: 'Third.', next: 'Four' });
  store.addEntry(who.ana, a.id, { branchId: main.id, doneTitle: 'Old', done: 'Long ago.', next: 'Five' });
  const { branch: side } = store.forkBranch(who.ana, a.id, { name: 'Side', next: 'Try' });
  store.addEntry(who.ana, a.id, { branchId: side.id, doneTitle: 'Tried', done: 'Tried it.', next: 'More' });
  const b = store.createProject(who.ana, { name: 'Empty', next: 'Begin' });
  run('UPDATE entries SET created_at = ? WHERE project_id = ? AND done_title = ?', '2026-11-20T10:00:00.000Z', a.id, 'Old');
  run('UPDATE entries SET created_at = ? WHERE project_id = ? AND done_title IN (?, ?)', '2026-11-24T09:00:00.000Z', a.id, 'One', 'Two');
  run('UPDATE entries SET created_at = ? WHERE project_id = ? AND done_title IN (?, ?)', '2026-11-25T23:59:59.000Z', a.id, 'Three', 'Tried');
  run("UPDATE next_projects SET created_at = '2026-11-01T00:00:00.000Z' WHERE id = ?", a.id);
  run("UPDATE branches SET created_at = '2026-11-24T08:00:00.000Z' WHERE id = ?", side.id);
  run("UPDATE next_projects SET created_at = '2026-11-26T08:00:00.000Z' WHERE id = ?", b.id);
  run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)",
    a.id, who.bea, '2026-11-24T00:00:00.000Z');
  run(
    `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, created_at, logged_by)
     VALUES (?, ?, '2026-11-26T10:00:00.000Z', 'Bea helped.', 'Help', 'Go on', '2026-11-26T10:00:00.000Z', ?)`,
    a.id, main.id, who.bea,
  );

  // A test account's own project, with a step, a branch and a share: left out of everything.
  const t = store.createProject(who.test, { name: 'Test', doneTitle: 'Hi', done: 'Hello.', next: 'Bye' });
  store.forkBranch(who.test, t.id, { name: 'Side', next: 'Try' });
  run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'view', 1, ?)",
    t.id, who.ana, '2026-11-24T00:00:00.000Z');
});
after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ask = (excluded = [who.test], lang = 'es') => createModule().metrics({ since: SINCE, excluded, lang });

test('made: steps by whose they are and by UTC day, from `since` on, what is not a step left out', () => {
  const { made } = ask();
  assert.deepEqual(mine(made.rows, who.ana), [['2026-11-24', 2], ['2026-11-25', 2]]);
  // Bea logged one in Ana's project: it is hers, not the owner's.
  assert.deepEqual(mine(made.rows, who.bea), [['2026-11-26', 1]]);
  assert.ok(made.rows.every((r) => Number.isInteger(r.user_id) && Number.isInteger(r.count)));
  assert.deepEqual(Object.keys(made.rows[0]).sort(), ['count', 'day', 'user_id'], 'counts only, no content');
});

test('the people in `excluded` are left out of the rows and of every figure', () => {
  const withTest = ask([]);
  assert.ok(withTest.made.rows.some((r) => r.user_id === who.test));
  const { made, figures } = ask();
  assert.ok(made.rows.every((r) => r.user_id !== who.test));
  // Projects with a step (the first one only), started (the empty one), branches opened (Side),
  // steps by someone else (Bea's), projects shared (the first; the test account's is out).
  assert.deepEqual(figures.map((f) => f.value), [1, 1, 1, 1, 1]);
  assert.deepEqual(withTest.figures.map((f) => f.value), [2, 2, 2, 1, 2]);
});

test('labels, hints and the figures: five languages each, 3 to 5 figures', () => {
  const { made, figures } = ask();
  assert.ok(figures.length >= 3 && figures.length <= 5);
  for (const text of [made.label, ...figures.flatMap((f) => [f.label, f.hint])]) {
    assert.deepEqual(Object.keys(text).sort(), [...LANGS].sort());
    for (const lang of LANGS) assert.ok(text[lang].trim().length > 0, lang);
    for (const lang of LANGS.slice(1)) assert.notEqual(text[lang], text.en, `${lang} is translated`);
  }
  assert.equal(made.label.es, 'Pasos registrados');
  assert.ok(figures.every((f) => Number.isInteger(f.value)));
});

test('nothing before `since` counts, and a call with no options answers, not throws', () => {
  const m = createModule().metrics({ since: '2027-01-01T00:00:00.000Z', excluded: [] });
  assert.deepEqual(m.made.rows, []);
  assert.deepEqual(m.figures.map((f) => f.value).slice(0, 4), [0, 0, 0, 0]);
  assert.doesNotThrow(() => createModule().metrics({}));
});

test('a fixed number of statements however many people there are', () => {
  const count = () => { seen.length = 0; ask(); return seen.length; };
  const first = count();
  for (let i = 0; i < 30; i += 1) {
    const id = newUser(`extra-${i}`);
    store.createProject(id, { name: 'P', doneTitle: 'S', done: 'Done.', next: 'N' });
  }
  assert.equal(count(), first);
  assert.ok(first <= 5);
});
