/**
 * The board brings each project's latest entries and those of its latest days with steps
 * (store.js hydrate, `entriesDays`): 40 steps of two busy days stood in a few columns, and the
 * line opened short, with an empty strip, until the rest of its history came.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-board-days-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');

const { run, get } = suite.database;
const me = get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES ('days', 'days', '!')",
).lastInsertRowid);
const at = (day, minute) => new Date(Date.UTC(2026, 0, day, 9, minute)).toISOString();

// Ten days with steps, the last two with 30 each, and one quiet day long before.
const busy = store.createProject(me.id, { name: 'Busy', doneTitle: 'Start', done: 'Started.', next: 'Go on', date: at(1, 0) });
for (let day = 10; day <= 19; day++) {
  for (let k = 0; k < (day >= 18 ? 30 : 3); k++) {
    store.addEntry(me.id, busy.id, { doneTitle: `Step ${day}.${k}`, done: 'Done.', next: 'Next', date: at(day, k) });
  }
}
const board = (options) => store.listProjects(me.id, { status: 'all', ...options }).find((p) => p.id === busy.id);
const days = (p) => new Set(p.entries.map((e) => e.date.slice(0, 10))).size;

test('the latest entries alone stand in the two busy days', () => {
  const p = board({ entriesLimit: 40 });
  assert.equal(p.entries.length, 40);
  assert.equal(days(p), 2);
});

test('with `entriesDays`, every entry of those latest days comes too', () => {
  const p = board({ entriesLimit: 40, entriesDays: 5 });
  assert.equal(p.entries.length, 60 + 3 * 3);
  assert.equal(days(p), 5);
  // All of the project when its days are fewer than those asked for, the quiet one included.
  assert.equal(board({ entriesLimit: 40, entriesDays: 60 }).entries.length, p.entries_count);
});

test('one project asked as the board has it takes the same days', () => {
  const one = store.projectDetail(me.id, busy.id, { entriesLimit: 40, entriesDays: 3 });
  assert.equal(days(one), 3);
});

test('…but never more than DAYS_ENTRIES_MAX of one project', () => {
  for (let k = 0; k < store.DAYS_ENTRIES_MAX; k++) {
    store.addEntry(me.id, busy.id, { doneTitle: `Late ${k}`, done: 'Done.', next: 'Next', date: at(20, 0) });
  }
  assert.equal(board({ entriesLimit: 40, entriesDays: 60 }).entries.length, store.DAYS_ENTRIES_MAX);
});
