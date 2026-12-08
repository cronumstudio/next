/**
 * How many SQL statements and how long the heavy reads take on a big account:
 * the board, the overview, a project's page, project_history, session_review,
 * log_progress and the step cards Cronum Work searches and reads.
 *
 *   node scripts/bench-queries.js [projects=40] [entries=300]
 *
 * It seeds a temporary database (deleted at the end) with one person owning
 * `projects` open projects of `entries` entries each, spread over three
 * branches (main, an open one and one done), with texts as long as real
 * ones. Every statement prepared is counted (suite/db.js prepares one per
 * call). With OUT=<file> it also writes what each read answered, to compare
 * two versions of the code byte for byte.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const PROJECTS = Number(process.argv[2]) || 40;
const ENTRIES = Number(process.argv[3]) || 300;
const RUNS = 7;

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-bench-'));
process.env.DATA_DIR = DATA_DIR;

const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { cards } = await import('../server/cards.js');

const { db } = suite.database;
const { run, get, tx } = suite.database;

let statements = 0;
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { statements += 1; return prepare(sql); };

/* --------------------------------- seeding -------------------------------- */

const words = 'step board line branch merge deploy fix test release review draft check log card path'.split(' ');
const text = (n, seed) => Array.from({ length: n }, (_, i) => words[(seed * 7 + i * 3) % words.length]).join(' ');

const { lastInsertRowid: userId } = run(
  "INSERT INTO users (username, display_name, password_hash) VALUES ('bench', 'Bench', '!')",
);
const DAY = 86400000;
const nowMs = Number(process.env.BENCH_NOW) || Date.now();
const stepIds = [];

tx(() => {
  for (let p = 0; p < PROJECTS; p += 1) {
    // Each project's latest entry a little older than the one before; the first five
    // were worked on in the last hours, for session_review.
    const end = nowMs - (p < 5 ? p * 3600000 : p * DAY);
    const start = end - 400 * DAY;
    const at = (i) => new Date(start + Math.round(((end - start) * i) / (ENTRIES - 1))).toISOString();
    const { lastInsertRowid: projectId } = run(
      "INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at) VALUES (?, ?, 'active', ?, ?)",
      userId, `Project ${p + 1}`, at(0), at(ENTRIES - 1),
    );
    const { lastInsertRowid: main } = run(
      "INSERT INTO branches (project_id, name, is_main, status, created_at) VALUES (?, NULL, 1, 'open', ?)", projectId, at(0),
    );
    const forkAt = Math.floor(ENTRIES / 3);
    const experimentAt = Math.floor(ENTRIES / 2);
    const doneAt = Math.floor((ENTRIES * 5) / 6);
    let open = null;
    let experiment = null;
    // `last`: the step a branch is done with, which has nothing next.
    const add = (branchId, i, extra = {}) => {
      const { lastInsertRowid } = run(
        `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary, next_detail,
           created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId, branchId, at(i), extra.empty ? '' : text(60, i), extra.empty ? '' : text(5, i + 1),
        extra.last ? '' : text(4, i + 2), extra.last ? '' : text(30, i + 3), extra.last ? '' : text(250, i + 4), at(i),
      );
      return lastInsertRowid;
    };
    for (let i = 0; i < ENTRIES; i += 1) {
      if (i === forkAt) {
        const tip = get('SELECT id FROM entries WHERE branch_id = ? ORDER BY date DESC, id DESC LIMIT 1', main).id;
        open = run(`INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, created_at)
                    VALUES (?, 'Side path', 0, 'open', ?, ?, ?)`, projectId, main, tip, at(i)).lastInsertRowid;
        add(open, i, { empty: true });
        continue;
      }
      if (i === experimentAt) {
        const tip = get('SELECT id FROM entries WHERE branch_id = ? ORDER BY date DESC, id DESC LIMIT 1', main).id;
        experiment = run(`INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, created_at)
                      VALUES (?, 'Experiment', 0, 'open', ?, ?, ?)`, projectId, main, tip, at(i)).lastInsertRowid;
        add(experiment, i, { empty: true });
        continue;
      }
      if (i === doneAt) {
        add(experiment, i, { last: true });
        run("UPDATE branches SET status = 'done', closed_at = ? WHERE id = ?", at(i), experiment);
        continue;
      }
      // Main takes two of every three; the side branches the rest while they are open.
      const branch = i % 3 !== 0 || !open ? main
        : experiment && i > experimentAt && i < doneAt && i % 2 ? experiment : open;
      stepIds.push(add(branch, i));
    }
    if (p < 3) run('UPDATE branches SET working_by = ?, working_since = ? WHERE id = ?', 'Claude Code', new Date(nowMs - 3600000).toISOString(), main);
  }
});

const user = get('SELECT * FROM users WHERE id = ?', userId);
const tool = (name) => TOOLS.find((t) => t.name === name);

/* -------------------------------- measuring ------------------------------- */

const outputs = {};
const rows = [];
function measure(label, fn, { runs = RUNS } = {}) {
  statements = 0;
  const first = process.hrtime.bigint();
  const result = fn();
  const count = statements;
  const times = runs ? [] : [Number(process.hrtime.bigint() - first) / 1e6];
  for (let i = 0; i < runs; i += 1) {
    const t0 = process.hrtime.bigint();
    fn();
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  const body = typeof result === 'string' ? result : JSON.stringify(result instanceof Map ? [...result] : result);
  outputs[label] = body;
  rows.push({
    label, statements: count, ms: times[Math.floor(times.length / 2)].toFixed(1),
    kb: (Buffer.byteLength(body) / 1024).toFixed(0), sha: createHash('sha256').update(body).digest('hex').slice(0, 10),
  });
  return result;
}

const textOf = (answer) => answer.content.map((c) => c.text).join('\n');
const since30 = new Date(nowMs - 30 * DAY).toISOString();
const since366 = new Date(nowMs - 366 * DAY).toISOString();
const firstProject = get('SELECT id FROM next_projects WHERE owner_id = ? ORDER BY last_activity_at DESC LIMIT 1', userId).id;
const sampleSteps = stepIds.filter((_, i) => i % Math.max(1, Math.floor(stepIds.length / 30)) === 0).slice(0, 30);

measure('GET /api/projects (board, 40 per project)', () => store.listProjects(userId, { status: 'open', entriesLimit: 40 }));
measure('GET /api/projects?limit=0 (list_projects)', () => store.listProjects(userId, { status: 'open', entriesLimit: 0 }));
measure('GET /api/overview?days=30', () => store.overview(userId, since30));
measure('GET /api/overview?days=366', () => store.overview(userId, since366));
measure('GET /api/projects/:id (project page)', () => store.projectDetail(userId, firstProject));
measure('project_history (10 most recent)', () => textOf(tool('project_history').handler(user, { project: 'Project 1' })));
measure('project_history offset 200, limit 20', () => textOf(tool('project_history').handler(user, { project: 'Project 1', offset: 200, limit: 20 })));
measure('project_history branch "Side path"', () => textOf(tool('project_history').handler(user, { project: 'Project 1', branch: 'Side path' })));
measure('session_review (12 h)', () => textOf(tool('session_review').handler(user, {})));
measure('list_projects', () => textOf(tool('list_projects').handler(user, {})));
measure('cards.step.search("")', () => cards.step.search(user, ''));
measure('cards.step.search("zzz", no match)', () => cards.step.search(user, 'zzz'));
measure('cards.step.read × 30', () => sampleSteps.map((id) => cards.step.read(user, id)));
if (cards.step.readMany) measure('cards.step.readMany (30 ids)', () => cards.step.readMany(user, sampleSteps));
// Writes last, once: they change what the reads above would answer.
measure('log_progress (main of a 3-branch project)', () => textOf(tool('log_progress').handler(user, {
  project: 'Project 2', branch: 'main', done_title: 'Bench step', done: 'Measured.', next: 'Measure again',
})), { runs: 0 });

console.log(`${PROJECTS} projects × ${ENTRIES} entries (${get('SELECT COUNT(*) AS n FROM entries').n} entries), median of ${RUNS} runs\n`);
console.log('| Read | Statements | ms | KB out | sha |');
console.log('| --- | ---: | ---: | ---: | --- |');
for (const r of rows) console.log(`| ${r.label} | ${r.statements} | ${r.ms} | ${r.kb} | ${r.sha} |`);

if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(outputs, null, 1));
const kept = suite.database.path;
suite.database.close();
if (process.env.KEEP) console.log(`
Kept ${kept}`);
else rmSync(DATA_DIR, { recursive: true, force: true });
