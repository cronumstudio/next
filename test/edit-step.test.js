/**
 * edit_step corrects a branch's last entry in place: only the parts it is given change, with the
 * same checks as logging, and no new entry is added.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-edit-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');

const { run, get } = suite.database;
const me = get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES ('editor', 'editor', '!')",
).lastInsertRowid);
const edit = (args) => TOOLS.find((t) => t.name === 'edit_step').handler(me, args);
const say = (answer) => answer.content.map((c) => c.text).join('\n');

const p = store.createProject(me.id, { name: 'Launch', doneTitle: 'Start', done: 'Started.', next: 'Write the copy' });
const main = store.branchesOf(p.id)[0];
store.addEntry(me.id, p.id, {
  branchId: main.id, doneTitle: 'Banner back', done: 'The banner is live.', next: 'Test the beta',
  nextSummary: 'Test id 870 of list 42.', nextDetail: 'Five checks.',
});
const entries = () => Number(get('SELECT COUNT(*) AS n FROM entries WHERE branch_id = ?', main.id).n);

test('changes only what it is given, on the same entry', () => {
  const before = entries();
  const answer = say(edit({ project: 'Launch', summary: 'Check "Release notes" in the second list.' }));
  const tip = store.tipOf(main.id);
  assert.equal(entries(), before, 'no new entry');
  assert.equal(tip.next_summary, 'Check "Release notes" in the second list.');
  assert.equal(tip.next, 'Test the beta');
  assert.equal(tip.next_detail, 'Five checks.');
  assert.equal(tip.done_title, 'Banner back');
  assert.match(answer, /Edited the last entry of "Launch", branch main/);
  assert.match(answer, /Release notes/);
});

test('an empty detail clears it; what was done can be fixed too', () => {
  edit({ project: 'Launch', detail: '', done_title: 'Beta banner back' });
  const tip = store.tipOf(main.id);
  assert.ok(!tip.next_detail);
  assert.equal(tip.done_title, 'Beta banner back');
  assert.equal(tip.done, 'The banner is live.');
});

test('refuses a long title and an edit with nothing to change, saving nothing', () => {
  const tip = store.tipOf(main.id);
  assert.throws(() => edit({ project: 'Launch', next: 'x'.repeat(61) }), /very short title/);
  assert.throws(() => edit({ project: 'Launch' }), /at least one part/);
  assert.deepEqual(store.tipOf(main.id), tip);
});
