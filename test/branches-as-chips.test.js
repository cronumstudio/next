/**
 * Branches are no longer merged: a finished one stays where it ended, as a chip on the board, done
 * (its last step says what it achieved) or abandoned (with why). Migration 9 turns the merges of
 * before into that, and the assistant closes branches with log_progress (close_branch) and
 * set_status. On a plan with retention the sweep takes them that many days after they closed:
 * plans.test.js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-chips-'));
const { openDatabase } = await import('../server/suite/db.js');
const { migrate } = await import('../server/suite/migrate.js');
const { MIGRATIONS } = await import('../server/migrations.js');
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');

test('migration 9: what a merge said becomes the merged branch’s last step, and closed branches are abandoned', () => {
  // A database as it was before, in a file of its own.
  const d = openDatabase({ name: 'before-chips' });
  const quiet = () => {};
  migrate(d, MIGRATIONS.slice(0, 8), { log: quiet });
  const at = (n) => new Date(Date.UTC(2026, 0, n)).toISOString();
  const owner = d.run("INSERT INTO users (username, display_name, password_hash) VALUES ('old', 'old', '!')").lastInsertRowid;
  const project = d.run(`INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at)
    VALUES (?, 'Old', 'active', ?, ?)`, owner, at(1), at(8)).lastInsertRowid;
  const main = d.run("INSERT INTO branches (project_id, name, is_main, status, created_at) VALUES (?, NULL, 1, 'open', ?)",
    project, at(1)).lastInsertRowid;
  const branch = (name, status, fork, closedAt) => d.run(`INSERT INTO branches (project_id, name, is_main, status,
      parent_id, fork_entry_id, merged_into_id, closed_at, created_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)`,
  project, name, status, main, fork, status === 'merged' ? main : null, closedAt, at(1)).lastInsertRowid;
  const entry = (branchId, n, { done = '', title = '', next = '', merged = null } = {}) => d.run(`INSERT INTO entries
      (project_id, branch_id, date, done, done_title, next, merged_branch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  project, branchId, at(n), done, title, next, merged, at(n)).lastInsertRowid;

  const start = entry(main, 1, { done: 'Started.', title: 'Start', next: 'Try a design' });
  const design = branch('Design', 'merged', start, at(4));
  entry(design, 2, { next: 'Draw it' });
  entry(design, 3, { done: 'Drawn.', title: 'Drawn', next: 'Bring it in' });
  const merge = entry(main, 4, { done: 'Design brought in.', title: 'Design in', next: 'Ship it', merged: design });
  // Merged with nothing next on main: the merge entry is left empty, and stays as main's tip.
  const spike = branch('Spike', 'merged', start, at(6));
  entry(spike, 5, { next: 'Spike it' });
  const bare = entry(main, 6, { done: 'Spike folded in.', title: 'Spike in', merged: spike });
  const late = branch('Late', 'open', bare, null);
  entry(late, 7, { next: 'Later' });
  const dropped = branch('Dropped', 'closed', start, at(8));
  entry(dropped, 8, { next: 'Never' });

  // Up to 17: the merge columns are still there to look at (18 drops them, below).
  migrate(d, MIGRATIONS.slice(0, 17), { log: quiet });
  const row = (id) => d.get('SELECT * FROM branches WHERE id = ?', id);
  const tip = (id) => d.get('SELECT * FROM entries WHERE branch_id = ? ORDER BY date DESC, id DESC LIMIT 1', id);
  const parts = (e) => e && { done: e.done, done_title: e.done_title, next: e.next, date: e.date, merged: e.merged_branch_id };

  assert.equal(row(design).status, 'done');
  assert.equal(row(design).merged_into_id, null);
  assert.deepEqual(parts(tip(design)), { done: 'Design brought in.', done_title: 'Design in', next: '', date: at(4), merged: null },
    'what the merge said is the branch’s last step, on the day it was merged');
  assert.deepEqual(parts(d.get('SELECT * FROM entries WHERE id = ?', merge)),
    { done: '', done_title: '', next: 'Ship it', date: at(4), merged: null }, 'the target keeps only its next step');
  assert.equal(row(spike).status, 'done');
  assert.equal(tip(spike).done_title, 'Spike in');
  assert.deepEqual(parts(d.get('SELECT * FROM entries WHERE id = ?', bare)),
    { done: '', done_title: '', next: '', date: at(6), merged: null },
    'a merge entry with nothing next stays, empty: main’s finished step doesn’t come back');
  assert.equal(tip(main).id, bare);
  assert.equal(row(late).fork_entry_id, bare, 'a branch forked at it keeps its fork point');
  assert.equal(row(dropped).status, 'abandoned');
  assert.equal(row(dropped).close_note, null);
  assert.equal(row(main).status, 'open');
  assert.equal(d.get('SELECT COUNT(*) AS n FROM entries WHERE merged_branch_id IS NOT NULL').n, 0);
  assert.equal(d.get("SELECT COUNT(*) AS n FROM branches WHERE status NOT IN ('open', 'done', 'abandoned')").n, 0);

  // Migration 18: the emptied merge columns and their indexes go, and nothing else.
  const counts = () => [d.get('SELECT COUNT(*) AS n FROM branches').n, d.get('SELECT COUNT(*) AS n FROM entries').n];
  const was = counts();
  migrate(d, MIGRATIONS, { log: quiet });
  assert.ok(!d.columnsOf('branches').includes('merged_into_id'));
  assert.ok(!d.columnsOf('entries').includes('merged_branch_id'));
  const indexes = d.all("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name);
  assert.ok(!indexes.includes('idx_branches_merged_into') && !indexes.includes('idx_entries_merged'), indexes.join());
  assert.deepEqual(counts(), was);
  assert.equal(row(late).fork_entry_id, bare, 'fork points as they were');
  assert.deepEqual(d.all('PRAGMA foreign_key_check'), []);
  d.close?.();
});

/* ------------------------------ the assistant ----------------------------- */

const { run, get } = suite.database;
const me = get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES ('chips', 'chips', '!')",
).lastInsertRowid);
const say = (answer) => answer.content.map((c) => c.text).join('\n');
const call = (name, args) => say(TOOLS.find((t) => t.name === name).handler(me, args));

call('log_progress', { project: 'Shop', done_title: 'Opened', done: 'Opened the shop.', next: 'Pick a theme' });
const shop = () => store.listProjects(me.id, { status: 'all', entriesLimit: 0 }).find((p) => p.name === 'Shop');
const branchOf = (name) => store.branchesOf(shop().id).find((b) => b.name === name);
const entries = () => Number(get('SELECT COUNT(*) AS n FROM entries WHERE project_id = ?', shop().id).n);

test('log_progress with close_branch logs a branch’s last step and closes it as done', () => {
  call('fork_branch', { project: 'Shop', branch: 'Logo', next: 'Sketch a logo' });
  const answer = call('log_progress', {
    project: 'Shop', branch: 'Logo', done_title: 'Logo chosen', done: 'The round one won.', close_branch: true,
  });
  const logo = branchOf('Logo');
  assert.equal(logo.status, 'done');
  assert.equal(logo.working_by, null);
  assert.deepEqual([store.tipOf(logo.id).done_title, store.tipOf(logo.id).next], ['Logo chosen', '']);
  assert.match(answer, /last step of branch "Logo" in "Shop": it is done ✓ — Logo chosen/);
  assert.match(answer, /Other open branches:\n {2}· main: Pick a theme/);
  assert.match(answer, /"Closed:"/);

  const history = call('project_history', { project: 'Shop' });
  assert.match(history, /Closed branches:\n {2}· Logo: done ✓ — Logo chosen/);
  assert.match(history, /Logo \(closes the branch: done ✓\)/);
  assert.doesNotMatch(history, /merg/i);
  assert.throws(() => call('log_progress', { project: 'Shop', branch: 'Logo', done: 'More', next: 'Again' }),
    'a done branch takes no new steps');

  // A new path can go on from where a closed one ended, which stays as it was.
  const forked = call('fork_branch', { project: 'Shop', branch: 'Mascot', from: 'Logo', next: 'Draw a mascot' });
  assert.match(forked, /"Logo" stays done ✓ — Logo chosen\./);
  assert.equal(branchOf('Mascot').parent_id, logo.id);
  assert.equal(branchOf('Mascot').fork_entry_id, store.tipOf(logo.id).id);
  assert.equal(branchOf('Logo').status, 'done');
});

test('close_branch refuses the main line and a next step, and without it a step needs its next one', () => {
  const before = entries();
  assert.throws(() => call('log_progress', { project: 'Shop', branch: 'main', done_title: 'Done', done: 'All.', close_branch: true }),
    /main line is not closed like a branch/);
  assert.throws(() => call('log_progress', { project: 'Brand new', new: true, done_title: 'x', done: 'x', close_branch: true }),
    /main line is not closed like a branch/);
  assert.equal(store.listProjects(me.id, { status: 'all', entriesLimit: 0 }).some((p) => p.name === 'Brand new'), false,
    'nothing was created on the way');
  call('fork_branch', { project: 'Shop', branch: 'Copy', from: 'main', next: 'Write the copy' });
  assert.throws(() => call('log_progress', {
    project: 'Shop', branch: 'Copy', done_title: 'Copy written', done: 'x', next: 'Publish it', close_branch: true,
  }), /it has no next step/);
  assert.throws(() => call('log_progress', { project: 'Shop', branch: 'Copy', done_title: 'Copy written', done: 'x' }),
    /Missing "next".*close_branch/s);
  assert.equal(entries(), before + 1, 'only the fork’s opening entry');
  assert.equal(branchOf('Copy').status, 'open');
  // "false", as some clients send it, is no.
  call('log_progress', { project: 'Shop', branch: 'Copy', done_title: 'Draft', done: 'x', next: 'Review it', close_branch: 'false' });
  assert.equal(branchOf('Copy').status, 'open');
});

test('set_status abandons a branch saying why, can set one done, and reopens it', () => {
  call('fork_branch', { project: 'Shop', branch: 'Ads', from: 'main', next: 'Run the ads' });
  let answer = call('set_status', { project: 'Shop', branch: 'Ads', status: 'abandonada', note: 'No budget this year.' });
  assert.equal(branchOf('Ads').status, 'abandoned');
  assert.equal(branchOf('Ads').close_note, 'No budget this year.');
  assert.match(answer, /Branch "Ads" of "Shop" is now abandoned ✕ — No budget this year\./);
  call('set_status', { project: 'Shop', branch: 'ads', status: 'closed' });
  assert.equal(branchOf('Ads').close_note, 'No budget this year.', 'the same status again, without a note, keeps it');

  const review = call('session_review', { project: 'Shop' });
  assert.match(review, /Shop, branch Ads \(opened in this time\) — abandoned ✕ — No budget this year\./);
  assert.match(review, /Shop, branch Logo \(opened in this time\) — logged "Logo chosen" — done ✓ — Logo chosen/);
  assert.doesNotMatch(review, /merg/i);

  answer = call('set_status', { project: 'Shop', branch: 'Ads', status: 'reopen' });
  assert.equal(branchOf('Ads').status, 'open');
  assert.equal(branchOf('Ads').close_note, null, 'reopened, it forgets why it was dropped');
  assert.match(answer, /is open again\. Next: Run the ads/);

  answer = call('set_status', { project: 'Shop', branch: 'Ads', status: 'terminada', note: 'Organic reach was enough.' });
  assert.equal(branchOf('Ads').status, 'done');
  assert.match(answer, /is now done ✓ — Organic reach was enough\./);
  answer = call('set_status', { project: 'Shop', branch: 'Logo', status: 'open' });
  assert.match(answer, /open again\. Next: \(no next step\)\nIt has no next step: give it one with edit_step\./);

  assert.throws(() => call('set_status', { project: 'Shop', status: 'paused', note: 'Why' }), /"note" is for a branch/);
  assert.throws(() => call('set_status', { project: 'Shop', branch: 'Copy', status: 'merged' }), /Unknown branch status/);
  assert.throws(() => call('set_status', { project: 'Shop', branch: 'main', status: 'abandoned' }));
  assert.equal(shop().status, 'active');
});

test('merge_branch is gone', () => {
  assert.equal(TOOLS.some((t) => t.name === 'merge_branch'), false);
  const described = TOOLS.map((t) => `${t.description} ${JSON.stringify(t.inputSchema)}`).join(' ');
  assert.doesNotMatch(described, /merge_branch/);
  assert.match(described, /close_branch/);
});
