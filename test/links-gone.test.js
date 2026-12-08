/**
 * What a project's links hear when it wakes up or goes: a branch
 * opened in a paused or closed project reactivates it and its steps are pending again; a project
 * deleted, or taken by the sweep, takes its branches and their pending steps with it; and
 * whoever had a swept project hears it went, though its shares went with it.
 *
 *   npm test (node --test test/links-gone.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-links-gone-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');

const { run, get } = suite.database;
const person = (username) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username, `${username}@example.com`,
).lastInsertRowid);

// What the host's links hear (Next on its own has none), and who the live notices go to.
const heard = [];
suite.links = {
  done: (type, id, isDone) => heard.push(`done ${type} ${id} ${isDone}`),
  changed: (type, id) => heard.push(`changed ${type} ${id}`),
};
const notices = [];
const publish = suite.live.publish.bind(suite.live);
suite.live.publish = (notice) => { notices.push(notice); return publish(notice); };

const ana = person('ana');
const ben = person('ben');

test('a branch opened in a paused project wakes it, and its pending steps are no longer cancelled', () => {
  const p = store.createProject(ana.id, { name: 'Asleep', next: 'Main step' });
  const main = store.defaultBranch(p.id);
  const mainTip = store.tipOf(main.id);
  store.updateProject(ana.id, p.id, { status: 'closed' });
  heard.length = 0;
  const { entry } = store.forkBranch(ana.id, p.id, { fromBranchId: main.id, name: 'Again', next: 'Go on' });
  assert.ok(heard.includes(`changed project ${p.id}`), heard.join());
  assert.ok(heard.includes(`changed step ${mainTip.id}`), 'the main line’s step is pending again');
  assert.ok(heard.includes(`changed step ${entry.id}`));

  // Already active, nothing of the project changes for its links.
  heard.length = 0;
  store.forkBranch(ana.id, p.id, { fromBranchId: main.id, name: 'Third', next: 'More' });
  assert.deepEqual(heard, []);
});

test('a project deleted takes its branches and their pending steps out of the links', () => {
  const p = store.createProject(ana.id, { name: 'Deleted', next: 'Main step' });
  const main = store.defaultBranch(p.id);
  const { branch, entry } = store.forkBranch(ana.id, p.id, { fromBranchId: main.id, name: 'Side', next: 'Side step' });
  const mainTip = store.tipOf(main.id);
  heard.length = 0;
  store.deleteProject(ana.id, p.id);
  for (const said of [`changed project ${p.id}`, `changed branch ${main.id}`, `changed branch ${branch.id}`,
    `changed step ${mainTip.id}`, `changed step ${entry.id}`]) assert.ok(heard.includes(said), `${said} in ${heard.join()}`);
});

test('the sweep: a closed project shared and accepted goes, and whoever had it hears so', () => {
  const p = store.createProject(ana.id, { name: 'Swept', next: 'Main step' });
  run(`INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at)
       VALUES (?, ?, 'edit', 1, datetime('now'))`, p.id, ben.id);
  const main = store.defaultBranch(p.id);
  store.updateProject(ana.id, p.id, { status: 'closed' });
  run("UPDATE next_projects SET closed_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", p.id);
  // A plan that keeps things a day: everything closed before yesterday goes.
  const cutoff = suite.entitlements.cutoff;
  suite.entitlements.cutoff = () => new Date(Date.now() - 86400000).toISOString();
  try {
    heard.length = 0;
    notices.length = 0;
    assert.equal(store.sweep().projects, 1);
  } finally {
    suite.entitlements.cutoff = cutoff;
  }
  assert.equal(get('SELECT 1 AS x FROM next_projects WHERE id = ?', p.id), undefined);
  assert.ok(heard.includes(`changed project ${p.id}`) && heard.includes(`changed branch ${main.id}`), heard.join());
  const told = notices.find((n) => n.data?.project_id === p.id);
  assert.ok(told, 'a live notice for it');
  assert.deepEqual([...told.audience].sort(), [ana.id, ben.id].sort(), 'its owner and whoever had accepted it');
});
