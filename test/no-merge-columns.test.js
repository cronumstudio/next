/**
 * Migration 18 (no-merge-columns) drops the two columns branches stopped using in migration 9,
 * branches.merged_into_id and entries.merged_branch_id, with ALTER TABLE … DROP COLUMN once their
 * partial indexes are gone. Never by rebuilding a table: inside migrate.js's transaction
 * PRAGMA foreign_keys = OFF does nothing, and dropping the old branches would take every entry with
 * it. Tried on databases that went through every migration, with a board written in them before
 * branches stopped merging and after: on its own, and in a host's database the way Cronum Work runs
 * Next (scripts/as-module.js: the suite's and the host's migrations first, Next's under its own
 * scope, applied as the host starts). Every row stays, the database checks clean, and deleting a
 * branch, a step, a project or an account takes with it what it took before.
 *
 *   node --test test/no-merge-columns.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../server/suite/db.js';
import { migrate } from '../server/suite/migrate.js';
import { SUITE_MIGRATIONS } from '../server/suite/schema.js';
import { HOST_MIGRATIONS } from '../server/suite/host.js';
import { hashPassword } from '../server/suite/crypto.js';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { MIGRATIONS } from '../server/migrations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = mkdtempSync(path.join(os.tmpdir(), 'next-merge-columns-'));
test.after(() => rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }));

const quiet = () => {};
/** The column migration 18 drops from each table, and their indexes. */
const DROPPED = { branches: 'merged_into_id', entries: 'merged_branch_id' };
const GONE_INDEXES = ['idx_branches_merged_into', 'idx_entries_merged'];
const NEXT_TABLES = ['next_projects', 'branches', 'entries', 'next_project_shares', 'next_address_offers',
  'next_groups', 'next_project_places'];
const PROJECT_ROWS = ['branches', 'entries', 'next_project_shares', 'next_address_offers', 'next_project_places'];
const PASSWORD = 'ana-secret-1';
// One hash for every database, so that two written alike are alike row by row.
const HASH = hashPassword(PASSWORD);
const COLORS = ['cyan', 'blue', 'violet', 'plum', 'magenta', 'brown', 'olive', 'slate'];

/** `day` days and `minute` minutes after 1 September 2026, as the domain writes dates. */
const at = (day, minute = 0) => new Date(Date.UTC(2026, 8, 1) + day * 86_400_000 + minute * 60_000).toISOString();

/** An account with the same password everywhere and a date of its own, not "now". */
function person(d, name, role = 'user') {
  return d.run(`INSERT INTO users (username, display_name, password_hash, role, email, email_verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, name, name, HASH, role, `${name}@example.com`, at(0), at(0)).lastInsertRowid;
}

/**
 * A board as it was at migration 8, before branches stopped merging: a branch merged into the main
 * line with its merge entry, a closed one, one forked at the merge, and a closed project.
 */
function writeMerges(d) {
  const ana = person(d, 'ana', 'admin');
  const bea = person(d, 'bea');
  const carl = person(d, 'carl');
  const project = (owner, name, status = 'active') => d.run(`INSERT INTO next_projects
      (owner_id, name, status, created_at, last_activity_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)`,
  owner, name, status, at(1), at(6), status === 'closed' ? at(6) : null).lastInsertRowid;
  const branch = (projectId, { name = null, status = 'open', parent = null, fork = null, into = null, closed = null } = {}) => d.run(
    `INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, merged_into_id, created_at, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, projectId, name, name == null ? 1 : 0, status, parent, fork, into, at(1), closed,
  ).lastInsertRowid;
  const entry = (projectId, branchId, day, { done = '', title = '', next = '', merged = null } = {}) => d.run(
    `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, merged_branch_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, projectId, branchId, at(day), done, title, next, merged, at(day),
  ).lastInsertRowid;

  const old = project(ana, 'Before chips');
  const main = branch(old);
  const start = entry(old, main, 1, { done: 'Started.', title: 'Start', next: 'Try a design' });
  const design = branch(old, { name: 'Design', status: 'merged', parent: main, fork: start, into: main, closed: at(4) });
  entry(old, design, 2, { next: 'Draw it' });
  entry(old, design, 3, { done: 'Drawn.', title: 'Drawn', next: 'Bring it in' });
  const merge = entry(old, main, 4, { done: 'Design brought in.', title: 'Design in', next: 'Ship it', merged: design });
  const dropped = branch(old, { name: 'Dropped', status: 'closed', parent: main, fork: start, closed: at(5) });
  entry(old, dropped, 5, { next: 'Never' });
  const late = branch(old, { name: 'Late', parent: main, fork: merge });
  entry(old, late, 6, { next: 'Later' });
  const shut = project(bea, 'Closed early', 'closed');
  entry(shut, branch(shut), 2, { done: 'Tried.', title: 'Tried', next: 'Give up' });
  return { ana, bea, carl };
}

/**
 * What the same board had by migration 17: 24 projects of three people, each with a main line and
 * the branches a board grows —two opened from the same step, a fork of a fork, one done and one
 * abandoned, one opened from where a closed one ended, one whose only entry is where another comes
 * from— plus shares, offers by address, groups and places. Project 0 is long: 2,000 steps on its
 * main line. Entries are logged by their owner, by whoever the project is shared with to edit, or
 * by nobody (as before migration 12); some were edited later.
 * → each project's ids, by its number.
 */
function writeBoard(d, { ana, bea, carl }) {
  const branch = (projectId, { name = null, status = 'open', parent = null, fork = null, note = null, closed = null, by = null, since = null } = {}) => d.run(
    `INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, created_at, closed_at, close_note,
       working_by, working_since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    projectId, name, name == null ? 1 : 0, status, parent, fork, at(10), closed, note, by, since,
  ).lastInsertRowid;
  // `n` entries ten minutes apart from day `from`: the first of a secondary branch only opens it, the
  // last of a branch that `ends` has no next step.
  const steps = (projectId, branchId, n, from, { opens = true, ends = false, by = [null] } = {}) => {
    const ids = [];
    for (let i = 0; i < n; i += 1) {
      const opening = opens && i === 0;
      ids.push(d.run(`INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary, next_detail,
          created_at, logged_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      projectId, branchId, at(from, i * 10), opening ? '' : `Did part ${i}.`, opening ? '' : `Part ${i}`,
      ends && i === n - 1 ? '' : `Do part ${i + 1}`, i % 3 ? '' : `Why part ${i + 1} matters.`, i % 4 ? '' : `Steps for part ${i + 1}.`,
      at(from, i * 10), by[i % by.length], i % 9 === 8 ? at(from, i * 10 + 5) : null).lastInsertRowid);
    }
    return ids;
  };

  const projects = [];
  for (let p = 0; p < 24; p += 1) {
    const owner = [ana, bea, carl][p % 3];
    // Shared to edit (below): Ana's even projects with Bea, Bea's odd ones with Carl.
    const editor = owner === ana && p % 2 === 0 ? bea : owner === bea && p % 2 === 1 ? carl : null;
    const by = [owner, editor ?? owner, null];
    const status = ['active', 'active', 'active', 'active', 'paused', 'closed'][p % 6];
    const day = 10 + p;
    const id = d.run(`INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at, closed_at, color, icon,
        public_token, public_since, owner_since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    owner, `Project ${p}`, status, at(day), at(day + 3), status === 'closed' ? at(day + 3) : null,
    p % 4 ? COLORS[p % COLORS.length] : null, p % 5 ? null : '🚀', p % 7 ? null : `token-${p}`, p % 7 ? null : at(day),
    p === 13 ? at(day + 1) : null).lastInsertRowid;
    const main = branch(id);
    const line = steps(id, main, p === 0 ? 2000 : 120, day, { opens: false, by });
    const a = branch(id, { name: 'A', parent: main, fork: line[40], by: p % 2 ? null : 'Claude Code', since: p % 2 ? null : at(day + 2) });
    const aSteps = steps(id, a, 12, day + 1, { by });
    const c = branch(id, { name: 'C', status: 'abandoned', parent: main, fork: line[40], note: 'Not worth it.', closed: at(day + 2) });
    steps(id, c, 6, day + 1, { by });
    const b = branch(id, { name: 'B', status: 'done', parent: a, fork: aSteps[5], closed: at(day + 2) });
    const bSteps = steps(id, b, 8, day + 1, { by, ends: true });
    const after = branch(id, { name: 'D', parent: b, fork: bSteps.at(-1) });
    steps(id, after, 4, day + 2, { by });
    const e = branch(id, { name: 'E', parent: main, fork: line[100] });
    const [eOnly] = steps(id, e, 1, day + 2, { by: [owner] });
    const f = branch(id, { name: 'F', parent: e, fork: eOnly });
    steps(id, f, 3, day + 2, { by });
    projects.push({ id, owner, main, line, a, b, c, d: after, e, eOnly, f });
  }

  const share = (projectId, userId, permission, accepted, invitedBy, byId = 0) => d.run(`INSERT INTO next_project_shares
      (project_id, user_id, permission, accepted, invited_by, created_at, by_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  projectId, userId, permission, accepted, invitedBy, at(40), byId);
  const group = (userId, name, color, position) => d.run(`INSERT INTO next_groups (user_id, name, color, position, created_at)
    VALUES (?, ?, ?, ?, ?)`, userId, name, color, position, at(40)).lastInsertRowid;
  const place = (userId, projectId, groupId, position) => d.run(`INSERT INTO next_project_places
      (user_id, project_id, group_id, position) VALUES (?, ?, ?, ?)`, userId, projectId, groupId, position);
  const home = group(ana, 'Home', 'cyan', 0);
  const work = group(ana, 'Work', null, 1);
  const mine = group(bea, 'Mine', 'plum', 0);
  projects.forEach(({ id, owner }, p) => {
    if (owner === ana) place(ana, id, [home, work, null][(p / 3) % 3], p);
    if (owner === ana && p % 2 === 0) {
      share(id, bea, 'edit', 1, ana);
      share(id, carl, 'view', 0, ana, 1);
      place(bea, id, mine, p);
    }
    if (owner === bea && p % 2 === 1) share(id, carl, 'edit', 1, bea);
    if (owner === ana && p % 4 === 0) {
      d.run(`INSERT INTO next_address_offers (project_id, email, permission, invited_by, created_at)
        VALUES (?, 'dan@example.com', 'view', ?, ?)`, id, ana, at(40));
    }
  });
  return { projects };
}

/**
 * A database written as one that ran every release, closed once written. On its own (scope `app`):
 * Next's migrations, then the suite's, as createSuite runs them. In a host (scope `next`): the
 * suite's and the host's first, then Next's under its app id, as host.js joins a module. The board
 * with merges is written at migration 8, the rest at 17.
 */
function build(file, scope) {
  const d = openDatabase({ path: file });
  try {
    if (scope !== 'app') {
      migrate(d, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
      migrate(d, HOST_MIGRATIONS, { scope: 'host', log: quiet });
    }
    migrate(d, MIGRATIONS.slice(0, 8), { scope, log: quiet });
    if (scope === 'app') migrate(d, SUITE_MIGRATIONS, { scope: 'suite', log: quiet });
    const people = d.tx(() => writeMerges(d));
    migrate(d, MIGRATIONS.slice(0, 17), { scope, log: quiet });
    return { ...people, ...d.tx(() => writeBoard(d, people)) };
  } finally {
    d.close();
  }
}

/** Migration 18 on a database file, as migrate.js runs it: in its transaction, foreign keys on. */
function migrateLast(file, scope = 'app') {
  const d = openDatabase({ path: file });
  try {
    return migrate(d, MIGRATIONS, { scope, log: quiet });
  } finally {
    d.close();
  }
}

/** A look at a database through a connection of its own, which never prepared anything before a change. */
function look(file, read) {
  const db = new DatabaseSync(file);
  try {
    return read((sql, ...params) => db.prepare(sql).all(...params).map((row) => ({ ...row })));
  } finally {
    db.close();
  }
}

/** Every row of each table (all of them but schema_migrations by default) by rowid, without the dropped columns. */
function rowsOf(file, tables = null) {
  return look(file, (all) => {
    const names = tables ?? all(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name <> 'schema_migrations' AND name NOT LIKE 'sqlite_stat%' ORDER BY name`).map((t) => t.name);
    return Object.fromEntries(names.map((table) => [table, all(`SELECT * FROM "${table}" ORDER BY rowid`).map((row) => {
      delete row[DROPPED[table]];
      return row;
    })]));
  });
}

/**
 * The same tables with the same rows, or which row differs first: assert's own diff of thousands of
 * rows takes the test's process down (out of memory) before it says anything.
 */
function assertSameRows(actual, expected, what = 'rows') {
  assert.deepEqual(Object.keys(actual), Object.keys(expected), `${what}: tables`);
  for (const [table, rows] of Object.entries(expected)) {
    assert.equal(actual[table].length, rows.length, `${what}: rows in ${table}`);
    const i = rows.findIndex((row, n) => !isDeepStrictEqual(actual[table][n], row));
    assert.equal(i, -1, `${what}: ${table}, ${JSON.stringify(actual[table][i])} instead of ${JSON.stringify(rows[i])}`);
  }
}

/** Each table's columns and foreign keys, and each index's definition: of every table, or of `tables`. */
function schemaOf(file, tables = null) {
  return look(file, (all) => {
    const names = tables ?? all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .map((t) => t.name);
    return {
      tables: Object.fromEntries(names.map((table) => [table, {
        columns: all(`PRAGMA table_info("${table}")`).map((c) => [c.name, c.type, c.notnull, c.dflt_value, c.pk].join(' ')),
        keys: all(`PRAGMA foreign_key_list("${table}")`).map((k) => `${k.from} → ${k.table}(${k.to}) ON DELETE ${k.on_delete}`).sort(),
      }])),
      indexes: Object.fromEntries(all("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
        .filter((i) => names.includes(i.tbl_name)).map((i) => [i.name, i.sql])),
    };
  });
}

/** What migration 18 should leave of a schema: the same, without the two columns, their keys and their indexes. */
function withoutMergeColumns(schema) {
  const left = structuredClone(schema);
  for (const [table, column] of Object.entries(DROPPED)) {
    left.tables[table].columns = left.tables[table].columns.filter((c) => !c.startsWith(`${column} `));
    left.tables[table].keys = left.tables[table].keys.filter((k) => !k.startsWith(`${column} `));
  }
  for (const name of GONE_INDEXES) delete left.indexes[name];
  return left;
}

/** SQLite's own checks: the file is sound, and every foreign key points at a row. */
function checksClean(file) {
  look(file, (all) => {
    assert.deepEqual(all('PRAGMA integrity_check').map((r) => r.integrity_check), ['ok']);
    assert.deepEqual(all('PRAGMA foreign_key_check'), []);
  });
}

test('on its own: migration 18 drops the merge columns and their indexes, and every row and the rest of the schema stay', () => {
  const file = path.join(DIR, 'alone.db');
  build(file, 'app');
  const rows = rowsOf(file);
  const schema = schemaOf(file);
  assert.ok(GONE_INDEXES.every((name) => name in schema.indexes), 'at 17 the merge indexes are there');
  assert.ok(Object.entries(DROPPED).every(([table, column]) => schema.tables[table].columns.some((c) => c.startsWith(`${column} `))));
  assert.ok(rows.entries.length > 5000, `${rows.entries.length} entries`);
  checksClean(file);

  assert.deepEqual(migrateLast(file), [18]);
  assert.deepEqual(schemaOf(file), withoutMergeColumns(schema));
  assertSameRows(rowsOf(file), rows);
  checksClean(file);
  assert.deepEqual(look(file, (all) => all("SELECT version FROM schema_migrations WHERE scope = 'app' ORDER BY version"))
    .map((m) => m.version), MIGRATIONS.map((m) => m.version));
  assert.deepEqual(migrateLast(file), [], 'once');
});

test('deleting a branch, a step, a project or an account takes with it, after migration 18, what it took before', () => {
  const kept = path.join(DIR, 'at-17.db');
  const dropped = path.join(DIR, 'at-18.db');
  const { carl, projects } = build(kept, 'app');
  build(dropped, 'app');
  migrateLast(dropped);
  assertSameRows(rowsOf(dropped), rowsOf(kept), 'written alike, they start alike');
  const carlsElsewhere = look(dropped, (all) => all(`SELECT e.id FROM entries e JOIN next_projects p ON p.id = e.project_id
    WHERE e.logged_by = ? AND p.owner_id <> ?`, carl, carl)).map((e) => e.id);
  assert.ok(carlsElsewhere.length > 0);

  const [p0, , , p3, , , p6] = projects;
  for (const file of [kept, dropped]) {
    // The suite's connection, foreign keys on, as the app deletes.
    const d = openDatabase({ path: file });
    d.run('DELETE FROM branches WHERE id = ?', p3.a);
    d.run('DELETE FROM entries WHERE id = ?', p6.line[40]);
    d.run('DELETE FROM next_projects WHERE id = ?', p0.id);
    d.run('DELETE FROM users WHERE id = ?', carl);
    d.close();
  }

  look(dropped, (all) => {
    const branch = (id) => all('SELECT parent_id, fork_entry_id FROM branches WHERE id = ?', id)[0];
    // A branch deleted takes its entries; the one opened from it stays, coming from nowhere.
    assert.deepEqual(all('SELECT id FROM entries WHERE branch_id = ?', p3.a), []);
    assert.deepEqual(branch(p3.b), { parent_id: null, fork_entry_id: null });
    assert.equal(branch(p3.d).parent_id, p3.b, 'what came out of that one is left as it was');
    assert.ok(branch(p3.d).fork_entry_id);
    // A step deleted unhooks the two branches opened from it, which stay on their line.
    for (const id of [p6.a, p6.c]) assert.deepEqual(branch(id), { parent_id: p6.main, fork_entry_id: null });
    // A project deleted takes everything of it, shares, offers and places too.
    for (const table of PROJECT_ROWS) assert.deepEqual(all(`SELECT rowid FROM ${table} WHERE project_id = ?`, p0.id), [], table);
    // An account deleted takes its projects and its shares; what it logged on others' stays, by nobody.
    assert.deepEqual(all('SELECT id FROM next_projects WHERE owner_id = ?', carl), []);
    assert.deepEqual(all('SELECT project_id FROM next_project_shares WHERE user_id = ?', carl), []);
    const left = all(`SELECT logged_by FROM entries WHERE id IN (${carlsElsewhere.map(() => '?').join(',')})`, ...carlsElsewhere);
    assert.equal(left.length, carlsElsewhere.length);
    assert.ok(left.every((e) => e.logged_by === null));
  });
  assertSameRows(rowsOf(dropped), rowsOf(kept), 'the same deletes leave the same rows');
  checksClean(kept);
  checksClean(dropped);
});

test('in a host, as Cronum Work runs Next: migration 18 applies as the host starts, and the board reads and deletes as before', async (t) => {
  const dir = mkdtempSync(path.join(DIR, 'host-'));
  const file = path.join(dir, 'host.db');
  const { ana, projects } = build(file, 'next');
  const rows = rowsOf(file, [...NEXT_TABLES, 'users']);
  const schema = schemaOf(file, NEXT_TABLES);

  const app = await startApp(path.join(ROOT, 'scripts', 'as-module.js'), { dataDir: dir });
  t.after(app.stop);
  assert.equal(app.down, '', app.log);
  assert.deepEqual([...app.log.matchAll(/\[db\] migration (\S+) (\d+) \((\S+)\) applied/g)].map((m) => m.slice(1).join(' ')),
    ['next 18 no-merge-columns'], app.log);
  // Read while the host runs, before anyone signs in.
  assert.deepEqual(schemaOf(file, NEXT_TABLES), withoutMergeColumns(schema));
  assertSameRows(rowsOf(file, [...NEXT_TABLES, 'users']), rows);
  checksClean(file);

  const browser = client(app.base, { cookieName: 'host_sid' });
  const signedIn = await browser('POST', '/next/api/auth/login', { username: 'ana', password: PASSWORD });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
  const board = await browser('GET', '/next/api/projects?status=all&limit=0');
  assert.equal(board.status, 200, JSON.stringify(board.data));
  // Every project of hers, and every branch of them, as the database has it.
  const said = (id, count, branches) => `${id} ${count}: ${branches.map((b) => b.join()).sort().join(' ')}`;
  const seen = board.data.map((p) => said(p.id, p.entries_count,
    p.branches.map((b) => [b.id, b.status, b.parent_id, b.fork_entry_id, b.entries_count]))).sort();
  const held = look(file, (all) => all('SELECT id FROM next_projects WHERE owner_id = ?', ana).map(({ id }) => said(id,
    all('SELECT COUNT(*) AS n FROM entries WHERE project_id = ?', id)[0].n,
    all(`SELECT b.id, b.status, b.parent_id, b.fork_entry_id, (SELECT COUNT(*) FROM entries e WHERE e.branch_id = b.id) AS n
      FROM branches b WHERE b.project_id = ?`, id).map((b) => Object.values(b))))).sort();
  assert.equal(seen.length, 9);
  assert.deepEqual(seen, held);
  const old = board.data.find((p) => p.name === 'Before chips');
  assert.deepEqual(Object.fromEntries(old.branches.filter((b) => b.name).map((b) => [b.name, b.status])),
    { Design: 'done', Dropped: 'abandoned', Late: 'open' }, 'the merges of before, as migration 9 left them');
  const long = await browser('GET', `/next/api/projects/${projects[0].id}`);
  assert.equal(long.data.entries?.length, rows.entries.filter((e) => e.project_id === projects[0].id).length);

  // The only entry of a branch takes the branch, and the one opened from that entry hangs from its parent.
  const p9 = projects[9];
  assert.equal((await browser('DELETE', `/next/api/entries/${p9.eOnly}`)).status, 200);
  // A project shared with two people and offered by address goes whole.
  const p12 = projects[12];
  assert.equal((await browser('DELETE', `/next/api/projects/${p12.id}`)).status, 200);
  await app.stop();
  look(file, (all) => {
    assert.deepEqual(all('SELECT id FROM branches WHERE id = ?', p9.e), []);
    assert.deepEqual(all('SELECT parent_id, fork_entry_id FROM branches WHERE id = ?', p9.f), [{ parent_id: p9.main, fork_entry_id: null }]);
    for (const table of PROJECT_ROWS) assert.deepEqual(all(`SELECT rowid FROM ${table} WHERE project_id = ?`, p12.id), [], table);
    assert.equal(all('SELECT COUNT(*) AS n FROM entries')[0].n,
      rows.entries.filter((e) => e.project_id !== p12.id).length - 1, 'every other entry as it was');
  });
  checksClean(file);
});
