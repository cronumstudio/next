/**
 * PUT /api/projects/:id/place with an `order`: the projects of one place of the sidebar in the
 * order it shows them. Each id counts once, ids of projects the person doesn't see are left out,
 * and an order longer than ORDER_MAX is refused before any work, so one request can't keep the
 * server busy for everyone else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-place-order-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { ORDER_MAX } = await import('../server/groups.js');

const { run, get } = suite.database;
const person = (username) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username, `${username}@example.com`,
).lastInsertRowid);

/** One of Next's routes, as the server would run it for `user`: → { status, data } or the error's. */
async function rest(user, method, url, body = undefined) {
  const found = api.match(method, url);
  assert.ok(found, `${method} ${url} is a route`);
  const raw = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Object.assign(Readable.from(raw), { headers: { 'content-type': 'application/json' }, method, url });
  let status = 0;
  let sent = '';
  const res = { writeHead: (s) => { status = s; }, setHeader() {}, end: (b = '') => { sent = String(b); } };
  try {
    await found.handler({ req, res, params: found.params, query: new URLSearchParams(), user, url });
    return { status, data: sent ? JSON.parse(sent) : null };
  } catch (err) {
    if (!err.status) throw err;
    return { status: err.status, data: { error: err.code, ...(err.extra || {}) } };
  }
}

const ana = person('ana');
const bea = person('bea');
const project = (user, name) => store.createProject(user.id, { name, doneTitle: 'Start', done: 'Started.', next: 'Go on' });
const positions = (user) => new Map(suite.database.all(
  'SELECT project_id, position FROM next_project_places WHERE user_id = ?', user.id,
).map((r) => [r.project_id, r.position]));

test('An order places each project the person sees once, in its order, and leaves others’ out', async () => {
  const a = project(ana, 'A');
  const b = project(ana, 'B');
  const c = project(ana, 'C');
  const beas = project(bea, 'Not hers');
  const answer = await rest(ana, 'PUT', `/api/projects/${a.id}/place`, {
    group_id: null, order: [c.id, beas.id, c.id, 999999, b.id, c.id],
  });
  assert.equal(answer.status, 200);
  const placed = positions(ana);
  // The moved project wasn't in the order: it goes last.
  assert.deepEqual([...placed.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id), [c.id, b.id, a.id]);
  assert.equal(placed.has(beas.id), false, 'a project she doesn’t see gets no place of hers');
  assert.equal(positions(bea).size, 0, 'nor does its owner’s arrangement change');
});

test('An order longer than ORDER_MAX is refused at once, whatever its ids', async () => {
  const p = project(ana, 'Moved');
  const huge = Array.from({ length: 100_000 }, (_, i) => i + 1);
  const started = performance.now();
  const answer = await rest(ana, 'PUT', `/api/projects/${p.id}/place`, { group_id: null, order: huge });
  const took = performance.now() - started;
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.data, { error: 'field_invalid', field: 'order' });
  assert.ok(took < 1000, `answered in ${Math.round(took)} ms`);
  // Up to the limit is fine, repeats included.
  const full = Array.from({ length: ORDER_MAX }, (_, i) => (i % 2 ? p.id : i + 1));
  assert.equal((await rest(ana, 'PUT', `/api/projects/${p.id}/place`, { group_id: null, order: full })).status, 200);
});
