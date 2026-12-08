/**
 * Every index Next's migrations make on its own exists too in Cronum Work's one database, where
 * other modules' migrations ran first (Work's order: tasks, projects, next, notes). An index name is
 * one in the whole database: Projects' baseline made idx_projects_owner and took it along when it
 * renamed its table to projects_projects, so Next's CREATE INDEX IF NOT EXISTS of that name made
 * nothing and next_projects had no index by owner (migration 14).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-indexes-'));
const { openDatabase } = await import('../server/suite/db.js');
const { migrate } = await import('../server/suite/migrate.js');
const { MIGRATIONS } = await import('../server/migrations.js');

const quiet = () => {};

/** Each index of the database by what it is (table, unique, columns, partial WHERE), never by name. */
function indexesOf(d) {
  return d.all("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
    .map(({ name, tbl_name: table, sql }) => {
      const columns = d.all(`PRAGMA index_xinfo(${JSON.stringify(name)})`)
        .filter((c) => c.key).map((c) => c.name ?? `expr${c.cid}`).join(',');
      const where = /\bWHERE\b([\s\S]*)$/i.exec(sql)?.[1].replace(/\s+/g, ' ').trim() || '';
      return { name, table, what: `${table}(${columns})${/^CREATE UNIQUE/i.test(sql) ? ' unique' : ''}${where ? ` WHERE ${where}` : ''}` };
    });
}

test('every index Next makes on its own is there in Work’s database, after Projects’ migrations', () => {
  const alone = openDatabase({ name: 'alone' });
  migrate(alone, MIGRATIONS, { scope: 'app', log: quiet });

  // What Projects leaves before Next in Work: its baseline's tables and indexes, renamed by its
  // migration 5 (projects → projects_projects, tasks → projects_tasks), names unchanged.
  const work = openDatabase({ name: 'work' });
  work.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, password_hash TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id));
    CREATE INDEX idx_projects_owner ON projects(owner_id);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id));
    CREATE INDEX idx_tasks_project ON tasks(project_id);
    ALTER TABLE projects RENAME TO projects_projects;
    ALTER TABLE tasks RENAME TO projects_tasks;
  `);
  migrate(work, MIGRATIONS, { scope: 'next', log: quiet });

  const there = new Set(indexesOf(work).map((i) => i.what));
  const missing = indexesOf(alone).filter((i) => !there.has(i.what)).map((i) => `${i.name}: ${i.what}`);
  assert.deepEqual(missing, [], 'indexes Next has on its own and not in Work');

  const byOwner = (d) => d.all("PRAGMA index_list('next_projects')").map((i) => i.name).sort();
  assert.deepEqual(byOwner(alone), ['idx_next_projects_owner', 'idx_next_projects_public'],
    'on its own, the old idx_projects_owner is gone: it was the same index');
  assert.deepEqual(byOwner(work), ['idx_next_projects_owner', 'idx_next_projects_public']);
  assert.equal(work.get("SELECT tbl_name FROM sqlite_master WHERE name = 'idx_projects_owner'").tbl_name, 'projects_projects',
    'Projects keeps its index');
  const plan = work.all(`EXPLAIN QUERY PLAN SELECT * FROM next_projects p WHERE p.owner_id = ?`, 1).map((r) => r.detail).join(' ');
  assert.match(plan, /USING INDEX idx_next_projects_owner/, plan);
});
