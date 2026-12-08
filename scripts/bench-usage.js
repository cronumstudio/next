/**
 * What the admin's list of every account costs Next inside Cronum Work
 * (suite-core usage.js, peaksOf): usage() once per person against usageAll()
 * for all of them, in SQL statements and time.
 *
 *   node scripts/bench-usage.js [accounts=500]
 *
 * It seeds a temporary database (deleted at the end) with `accounts` people:
 * from none to six projects each, active, paused or closed, of up to forty
 * entries, with branches opened, done and abandoned. Every statement
 * prepared is counted (suite/db.js prepares one per call), and both ways must
 * answer the same, byte for byte.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ACCOUNTS = Number(process.argv[2]) || 500;
const RUNS = 7;

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-bench-usage-'));
process.env.DATA_DIR = DATA_DIR;

const { suite } = await import('../server/platform.js');
const { createModule } = await import('../server/module.js');

const { db, run, tx } = suite.database;
let statements = 0;
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { statements += 1; return prepare(sql); };

const DAY = 86400000;
const STATUSES = ['active', 'active', 'paused', 'closed'];
const ids = [];
tx(() => {
  for (let u = 0; u < ACCOUNTS; u += 1) {
    const userId = Number(run(
      "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '!')", `bench-${u}`, `Bench ${u}`,
    ).lastInsertRowid);
    ids.push(userId);
    for (let p = 0; p < u % 7; p += 1) {
      const status = STATUSES[(u + p) % STATUSES.length];
      const at = (i) => new Date(Date.UTC(2026, 0, 1) + (u * 13 + p * 5 + i) * DAY / 4).toISOString();
      const entries = 2 + ((u * 7 + p * 11) % 39);
      const projectId = run(
        'INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, `Project ${p}`, status, at(0), at(entries), status === 'closed' ? at(entries + 1) : null,
      ).lastInsertRowid;
      const main = run(
        "INSERT INTO branches (project_id, name, is_main, status, created_at) VALUES (?, NULL, 1, 'open', ?)", projectId, at(0),
      ).lastInsertRowid;
      // `last`: the step a branch is done with, which has nothing next.
      const add = (branchId, i, { empty = false, last = false } = {}) => run(
        `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        projectId, branchId, at(i), empty ? '' : `Did step ${i}.`, empty ? '' : `Step ${i}`, last ? '' : `Step ${i + 1}`, at(i),
      );
      let side = null;
      for (let i = 0; i < entries; i += 1) {
        if (i === 3) {
          // A branch opened (its first entry is no step), then done with its last step or abandoned.
          side = run(`INSERT INTO branches (project_id, name, is_main, status, parent_id, created_at)
                      VALUES (?, 'Side', 0, 'open', ?, ?)`, projectId, main, at(i)).lastInsertRowid;
          add(side, i, { empty: true });
        } else if (side && i === 8) {
          if (p % 2) {
            add(side, i, { last: true });
            run("UPDATE branches SET status = 'done', closed_at = ? WHERE id = ?", at(i), side);
          } else {
            run("UPDATE branches SET status = 'abandoned', close_note = 'Went nowhere.', closed_at = ? WHERE id = ?", at(i), side);
            add(main, i);
          }
          side = null;
        } else add(side && i % 2 ? side : main, i);
      }
    }
  }
});

const m = createModule();
const measure = (fn) => {
  let best = Infinity;
  let count = 0;
  let value = null;
  for (let r = 0; r < RUNS; r += 1) {
    statements = 0;
    const t0 = process.hrtime.bigint();
    value = fn();
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    count = statements;
  }
  return { value, ms: best, statements: count };
};
const sha = (map) => createHash('sha1').update(JSON.stringify(ids.map((id) => [id, map.get(id)]))).digest('hex');

const one = measure(() => new Map(ids.map((id) => [id, m.usage(id)])));
const all = measure(() => m.usageAll(ids));
const rows = suite.database.get('SELECT (SELECT COUNT(*) FROM next_projects) AS p, (SELECT COUNT(*) FROM entries) AS e');
console.log(`${ids.length} accounts (${rows.p} projects, ${rows.e} entries), best of ${RUNS}:`);
console.log(`  usage() one by one: ${one.statements} statements, ${one.ms.toFixed(1)} ms`);
console.log(`  usageAll():         ${all.statements} statements, ${all.ms.toFixed(1)} ms`);
console.log(`  same answer: ${sha(one.value) === sha(all.value)} (${sha(all.value)})`);
if (sha(one.value) !== sha(all.value)) process.exitCode = 1;

suite.database.close();
rmSync(DATA_DIR, { recursive: true, force: true });
