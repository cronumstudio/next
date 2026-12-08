/**
 * What "replace" says it will pass on: what is really shared, by the
 * name its people know it by, and nothing of what would go with its owner anyway.
 *
 *   npm test (node --test test/passing-on.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-passing-on-'));
Object.assign(process.env, { BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { NEXT_DATA } = await import('../server/portable.js');

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });

test('it names what is shared and accepted, the same set the hand-over takes', () => {
  const ana = person('ana');
  const ben = person('ben');
  const shared = store.createProject(ana.id, { name: 'Shared' }).id;
  const offered = store.createProject(ana.id, { name: 'Only offered' }).id;
  store.createProject(ana.id, { name: 'Mine' });
  run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, datetime('now'))", shared, ben.id);
  run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 0, datetime('now'))", offered, ben.id);
  assert.deepEqual(store.passingOn(ana.id), ['Shared']);
  assert.equal(NEXT_DATA.shared, store.passingOn, 'the declaration says it');
  assert.deepEqual(store.handOverSharedProjects(ana.id).length, 1, 'what it named is what passes on');
  assert.deepEqual(store.passingOn(ana.id), [], 'and then nothing is left to pass on');
});

test('a project goes to someone who can use it: an account the admin disabled only when there is no other', () => {
  const eva = person('eva');
  const old = person('old');
  const fay = person('fay');
  const share = (projectId, userId, permission, at) => run(
    'INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, ?, 1, ?)',
    projectId, userId, permission, at,
  );
  const both = store.createProject(eva.id, { name: 'Both' }).id;
  share(both, old.id, 'edit', '2026-01-01T00:00:00.000Z');
  share(both, fay.id, 'edit', '2026-02-01T00:00:00.000Z');
  const alone = store.createProject(eva.id, { name: 'Alone' }).id;
  share(alone, old.id, 'edit', '2026-01-01T00:00:00.000Z');
  run("UPDATE users SET disabled_at = datetime('now') WHERE id = ?", old.id);
  store.handOverSharedProjects(eva.id);
  assert.equal(get('SELECT owner_id FROM next_projects WHERE id = ?', both).owner_id, fay.id,
    'the editor in use, though the disabled one was in it first');
  assert.equal(get('SELECT owner_id FROM next_projects WHERE id = ?', alone).owner_id, old.id,
    'with nobody else, the disabled account keeps it: it may come back');
});
