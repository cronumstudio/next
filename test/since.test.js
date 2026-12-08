/**
 * A live notice asks a project only for what is new (GET /api/projects/:id?since=, store.js
 * projectDetail): the entries written or edited since the latest the
 * page has, and the ids of every entry the whole answer has. Put together with what the page had
 * (public/js/changes.js mergeSince) it is the whole answer, to the letter; a page that lacks one of
 * them asks again whole.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-since-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { sinceOf, mergeSince } = await import('../public/js/changes.js');

const { run, get } = suite.database;
const me = get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES ('since', 'since', '!')",
).lastInsertRowid);
const at = (day, minute) => new Date(Date.UTC(2026, 0, day, 9, minute)).toISOString();
const BOARD = { entriesLimit: 40, entriesDays: 60 };

const p = store.createProject(me.id, { name: 'Busy', doneTitle: 'Start', done: 'Started.', next: 'Go on', date: at(1, 0) });
for (let k = 1; k <= 60; k++) store.addEntry(me.id, p.id, { doneTitle: `Step ${k}`, done: 'Done.', next: 'Next', date: at(2 + Math.floor(k / 10), k) });
// Written long ago: what a page read then has.
run('UPDATE entries SET created_at = ? WHERE project_id = ?', at(1, 0), p.id);

test('only what was written or edited since comes, with the ids of all; with what the page had, it is the whole answer', () => {
  const had = store.projectDetail(me.id, p.id, BOARD);
  const since = sinceOf(had);
  assert.equal(since, at(1, 0));
  // Meanwhile: a step logged, one of those the page has edited, another deleted.
  store.addEntry(me.id, p.id, { doneTitle: 'New', done: 'Done.', next: 'Next', date: at(20, 0) });
  const added = get('SELECT MAX(id) AS id FROM entries WHERE project_id = ?', p.id);
  const [edited, deleted] = had.entries.slice(-6, -4);
  store.updateEntry(me.id, edited.id, { doneTitle: 'Edited' });
  store.deleteEntry(me.id, deleted.id);
  // Read a day after the page's latest: the margin doesn't bring the rest again.
  const part = store.projectDetail(me.id, p.id, { ...BOARD, since: at(2, 0) });
  const whole = store.projectDetail(me.id, p.id, BOARD);
  assert.deepEqual(part.entries.map((e) => e.id).sort((a, b) => a - b), [edited.id, added.id].sort((a, b) => a - b));
  assert.deepEqual(part.entry_ids, whole.entries.map((e) => e.id));
  assert.ok(!part.entry_ids.includes(deleted.id));
  assert.equal(JSON.stringify(mergeSince(had, part)), JSON.stringify(whole), 'the very answer a whole read gives');
  assert.ok(JSON.stringify(part).length < JSON.stringify(whole).length / 10, 'and a tenth of it, or less, on the way');
});

test('the margin: an entry written a moment before what the page has comes again', () => {
  const latest = get('SELECT id, created_at FROM entries WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', p.id);
  const part = store.projectDetail(me.id, p.id, { ...BOARD, since: new Date(Date.parse(latest.created_at) + store.SINCE_MARGIN_MS / 2).toISOString() });
  assert.ok(part.entries.some((e) => e.id === latest.id), 'half a margin after it, it still comes');
  const later = store.projectDetail(me.id, p.id, { ...BOARD, since: new Date(Date.parse(latest.created_at) + 2 * store.SINCE_MARGIN_MS).toISOString() });
  assert.ok(!later.entries.some((e) => e.id === latest.id), 'two margins after, no longer');
});

test('a page that lacks one of them asks again whole; an answer without ids is whole already', () => {
  const part = store.projectDetail(me.id, p.id, { ...BOARD, since: at(2, 0) });
  assert.equal(mergeSince({ entries: [] }, part), null);
  assert.equal(mergeSince(null, part), null);
  const whole = store.projectDetail(me.id, p.id, BOARD);
  assert.equal(mergeSince({ entries: [] }, whole), whole);
  // What the page has that the server never dated (made here, not sent) gives no `since`.
  assert.equal(sinceOf({ entries: [{ id: 'tmp-1-e', created_at: at(30, 0) }] }), null);
  assert.equal(sinceOf({ entries: [] }), null);
});
