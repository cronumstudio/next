/**
 * What Next gives Cronum Work's daily summary (server/day.js): nothing for the morning; for the
 * evening, the steps someone logged on a day of their zone, latest first, theirs whatever
 * assistant wrote them (logged_by), not what others logged on a project shared with them, nor the
 * entry a branch opens with, nor a project they no longer see.
 *
 *   npm test (node --test test/day.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-day-'));
process.env.DATA_DIR = DATA_DIR;
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const sharing = await import('../server/project-sharing.js');
const { day, DAY_MAX } = await import('../server/day.js');
const { createModule } = await import('../server/module.js');
const { inZoneOf, dayIn } = await import('../server/suite/time.js');
const { openDatabase } = await import('../server/suite/db.js');
const { migrate } = await import('../server/suite/migrate.js');
const { MIGRATIONS } = await import('../server/migrations.js');

const { db, run, get } = suite.database;
suite.shareMail = async () => true;

const person = (username, tz) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at, prefs)
   VALUES (?, ?, '!', ?, datetime('now'), ?)`, username, username, `${username}@example.com`, JSON.stringify({ tz }),
).lastInsertRowid);

const ana = person('ana', 'Europe/Madrid');
const bea = person('bea', 'America/New_York');
const carl = person('carl', 'Europe/Madrid');

/** What `user` did on `date`, read in their zone, as the host asks it. */
const doneOf = (user, date, zoneUser = user) => inZoneOf(zoneUser, () => day.done(user, { day: date }));
const ids = (items) => items.map((item) => item.id);

// Ana's project, shared with Bea to edit. 20 October 2026 is summer time in Madrid (UTC+2) and in
// New York (UTC-4).
const launch = store.createProject(ana.id, { name: 'Launch', next: 'Write the copy', date: '2026-10-01T10:00:00.000Z' });
const main = store.branchesOf(launch.id)[0];
sharing.shareProject(ana.id, launch.id, { email: 'bea@example.com', permission: 'edit' });
sharing.acceptProject(bea.id, launch.id);

const log = (user, project, values) => store.addEntry(user.id, project.id, { next: 'Go on', ...values }).entry;
// 10:00 in Madrid.
const copy = log(ana, launch, { branchId: main.id, doneTitle: 'Copy written', done: 'All of it.', date: '2026-10-20T08:00:00.000Z' });
// Through the MCP, by her assistant, with no title: the start of what was done stands for one.
const footer = log(ana, launch, {
  branchId: main.id, done: 'Fixed the footer text\nthat broke on phones.', date: '2026-10-20T15:00:00.000Z', workingBy: 'Claude Code',
});
// A branch opened that day: its first entry only carries its pending step. A branch opens now, so
// the entry is moved to that day as a step's date is corrected.
const { branch: press, entry: opened } = store.forkBranch(ana.id, launch.id, { name: 'Press', next: 'Write to the papers' });
const opening = store.updateEntry(ana.id, opened.id, { date: '2026-10-20T16:00:00.000Z' });
// 23:30 in Madrid, still the 20th.
const kit = log(ana, launch, { branchId: press.id, doneTitle: 'Press kit', done: 'Made.', date: '2026-10-20T21:30:00.000Z' });
// 00:30 of the 20th in Madrid, though its date in UTC is still the 19th.
const early = log(ana, launch, { branchId: main.id, doneTitle: 'Early start', done: 'At dawn.', date: '2026-10-19T22:30:00.000Z' });
// 00:30 of the 21st in Madrid: the next day.
const late = log(ana, launch, { branchId: main.id, doneTitle: 'Next day', done: 'Late.', date: '2026-10-20T22:30:00.000Z' });
// Bea logs on Ana's project: hers, not Ana's.
const beas = log(bea, launch, { branchId: main.id, doneTitle: 'Proofread', done: 'Twice.', date: '2026-10-20T12:00:00.000Z' });
// An entry from before logged_by: nobody's, so its project's owner's.
const legacy = log(ana, launch, { branchId: main.id, doneTitle: 'From before', done: 'Old.', date: '2026-10-20T10:00:00.000Z' });
run('UPDATE entries SET logged_by = NULL WHERE id = ?', legacy.id);
// Bea's own project.
const garden = store.createProject(bea.id, { name: 'Garden', next: 'Dig' });
const digging = log(bea, garden, { doneTitle: 'Dug', done: 'The bed.', date: '2026-10-20T14:00:00.000Z' });

test('the steps someone logged on a day of their zone, latest first, each opening where it is on the line', () => {
  const items = doneOf(ana, '2026-10-20');
  assert.deepEqual(ids(items), [kit.id, footer.id, legacy.id, copy.id, early.id]);
  assert.deepEqual(items[0], {
    type: 'step',
    id: kit.id,
    title: 'Press kit',
    at: '2026-10-20T21:30:00.000Z',
    where: 'Launch › Press',
    url: `#/p/${launch.id}/s/${kit.id}`,
    kind: 'logged',
  });
  // The main line is the project's own name; a step without a title, the start of what was done.
  assert.equal(items[1].where, 'Launch');
  assert.equal(items[1].title, 'Fixed the footer text that broke on phones.');
  assert.equal(dayIn('Europe/Madrid', new Date(opening.date)), '2026-10-20');
  assert.ok(!ids(items).includes(opening.id), 'the entry a branch opens with is no step taken');
  assert.ok(!ids(items).includes(late.id), 'after midnight in Madrid it is the next day');
  assert.deepEqual(ids(doneOf(ana, '2026-10-21')), [late.id]);
});

test('the day is the person\'s zone, not the date\'s start in UTC', () => {
  // The same steps read in New York's day: the one at 00:30 in Madrid was the evening before there.
  const inNewYork = doneOf(ana, '2026-10-20', bea);
  assert.deepEqual(ids(inNewYork), [late.id, kit.id, footer.id, legacy.id, copy.id]);
  assert.deepEqual(ids(doneOf(ana, '2026-10-19', bea)), [early.id]);
});

test('what others log on a project shared with someone is theirs, and an entry with nobody is the owner\'s', () => {
  assert.ok(!ids(doneOf(ana, '2026-10-20')).includes(beas.id));
  assert.deepEqual(ids(doneOf(bea, '2026-10-20')), [digging.id, beas.id]);
  assert.ok(!ids(doneOf(bea, '2026-10-20')).includes(legacy.id), 'nobody\'s is not hers: the project is Ana\'s');
  // Logged from someone's account, the step has their id, whatever assistant wrote it.
  assert.equal(get('SELECT logged_by FROM entries WHERE id = ?', footer.id).logged_by, ana.id);
  assert.equal(get('SELECT logged_by FROM entries WHERE id = ?', opening.id).logged_by, ana.id);
});

test('one statement, a cap of the latest 200, and nothing for a day without steps or a day that is none', () => {
  const busy = store.createProject(carl.id, { name: 'Busy', next: 'Start' });
  const start = Date.parse('2026-10-22T06:00:00.000Z');
  const made = [];
  for (let i = 0; i < DAY_MAX + 5; i += 1) {
    made.push(log(carl, busy, { doneTitle: `Step ${i}`, done: '.', date: new Date(start + i * 60_000).toISOString() }).id);
  }
  const seen = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  let items;
  try {
    items = doneOf(carl, '2026-10-22');
  } finally {
    db.prepare = prepare;
  }
  assert.equal(seen.length, 1);
  assert.equal(items.length, DAY_MAX);
  assert.deepEqual(ids(items), made.slice(-DAY_MAX).reverse());
  assert.deepEqual(doneOf(carl, '2026-10-23'), []);
  assert.deepEqual(doneOf(carl, 'yesterday'), []);
  assert.deepEqual(day.done(carl, {}), []);
});

test('only the evening\'s part, and createModule hands it to a host', () => {
  const module = createModule();
  assert.equal(module.day, day);
  assert.equal(module.day.agenda, undefined, 'no morning list: not offered in the morning\'s notice');
  assert.equal(typeof module.day.done, 'function');
});

test('leaving a shared project takes what one logged there out of one\'s days, as out of the board', () => {
  sharing.removeShare(bea.id, launch.id, bea.id);
  assert.deepEqual(ids(doneOf(bea, '2026-10-20')), [digging.id]);
});

test('migration 12 adds who logged each entry, with its index, and leaves the entries of before as they were', () => {
  // A database as it was before, in a file of its own.
  const d = openDatabase({ name: 'before-logged-by' });
  const quiet = () => {};
  migrate(d, MIGRATIONS.slice(0, 11), { log: quiet });
  const owner = d.run("INSERT INTO users (username, display_name, password_hash) VALUES ('old', 'old', '!')").lastInsertRowid;
  const at = '2026-10-20T08:00:00.000Z';
  const project = d.run(`INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at)
    VALUES (?, 'Old', 'active', ?, ?)`, owner, at, at).lastInsertRowid;
  const branch = d.run("INSERT INTO branches (project_id, name, is_main, status, created_at) VALUES (?, NULL, 1, 'open', ?)",
    project, at).lastInsertRowid;
  const entry = d.run(`INSERT INTO entries (project_id, branch_id, date, done, done_title, next, created_at)
    VALUES (?, ?, ?, 'Done.', 'Done', 'Next', ?)`, project, branch, at, at).lastInsertRowid;

  migrate(d, MIGRATIONS, { log: quiet });
  const row = d.get('SELECT * FROM entries WHERE id = ?', entry);
  assert.equal(row.logged_by, null);
  assert.equal(row.done_title, 'Done');
  assert.ok(d.get("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_entries_logged_by'"));
  // And in the app's own database, made whole.
  assert.ok(db.prepare('PRAGMA table_info(entries)').all().some((c) => c.name === 'logged_by'));
  d.close();
});

test.after(() => {
  try { db.close(); } catch { /* already */ }
  rmSync(DATA_DIR, { recursive: true, force: true });
});
