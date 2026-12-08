/**
 * A project offered by email, step by step, as the share dialog and the assistant get it: what each
 * route answers, what waits under the address and for whom, who is told (the email, the push, the
 * live channel) and what /admin › Activity notes. With an account behind the address and without,
 * changed and taken back by the offer's row, claimed by whoever signs up with the address,
 * accepted, declined, and past the brake. In this process, on a database of its own.
 *
 *   npm test (node --test test/offers-by-address.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-offers-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '' });

const { suite } = await import('../server/platform.js');
const { get, all, run } = suite.database;
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ who is told ------------------------------ */

/** Every notice, in the order it went: emails, pushes, the live channel and the activity log. */
let told = [];
const devices = new Set();
suite.shareMail = Object.assign((n) => {
  told.push(['email', n.to.id, n.kind, n.name, n.icon, n.permission]);
  return Promise.resolve(true);
}, {
  stranger: (n) => {
    told.push(['stranger', n.email, n.inviter.id, n.kind, n.name, n.icon, n.permission]);
    return Promise.resolve(true);
  },
});
suite.push = {
  ...suite.push,
  subscriptionsOf: (ids) => ids.filter((id) => devices.has(id)).map((id) => ({ id, user_id: id, lang: 'es', endpoint: `device-${id}` })),
  deliver: async (subscriptions, payload) => { told.push(['push', subscriptions.map((s) => s.user_id), payload.tag, payload.url]); },
};
suite.live.publish = ({ audience, data }) => told.push(['live', audience, data.project_id]);
suite.audit.record = ({ action, actor, targetType, targetId, meta }) => told.push(['audit', action, actor, targetType, targetId, meta]);
/** What was told while `fn` ran. */
async function telling(fn) {
  told = [];
  const value = await fn();
  return { value, told };
}

/* -------------------------------- requests -------------------------------- */

/** A request through Next's routes as the server makes it. → { status, body } or { status, error, extra }. */
async function call(user, method, url, body) {
  const found = api.match(method, url);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  try {
    await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  } catch (err) {
    if (!err?.status) throw err;
    return { status: err.status, error: err.code, ...(Object.keys(err.extra ?? {}).length ? { extra: err.extra } : {}) };
  }
  return { status, body: text ? JSON.parse(text) : null };
}

let people = 0;
const person = (name, { verified = true } = {}) => {
  people += 1;
  const { id } = suite.accounts.create({ username: `${name.toLowerCase()}${people}`, displayName: name, email: `${name.toLowerCase()}${people}@ejemplo.com`, emailVerified: verified });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const projectOf = (user, name) => {
  const p = store.createProject(user.id, { name });
  run("UPDATE next_projects SET icon = '🚀' WHERE id = ?", p.id);
  return get('SELECT * FROM next_projects WHERE id = ?', p.id);
};
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
/** An answer with its dates as `<when>`, once each was checked to be one. */
const dated = (value) => JSON.parse(JSON.stringify(value), (key, v) => {
  if (key !== 'created_at') return v;
  assert.match(String(v), ISO, 'a date');
  return '<when>';
});
const offersOf = (id) => all('SELECT email, permission, invited_by FROM next_address_offers WHERE project_id = ? ORDER BY id', id).map((o) => ({ ...o }));
const offerId = (id, email) => get('SELECT id FROM next_address_offers WHERE project_id = ? AND email = ?', id, email)?.id;
const sharesOf = (id) => all('SELECT user_id, permission, accepted, by_id FROM next_project_shares WHERE project_id = ? ORDER BY user_id', id).map((s) => ({ ...s }));
const invitationsOf = async (user) => (await call(user, 'GET', '/api/invitations')).body.invitations.map((i) => [i.project.id, i.permission]);

/* --------------------------------- steps --------------------------------- */

test('by email: the same answer and the same notices with an account behind the address and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  devices.add(bob.id);
  const p = projectOf(ana, 'Lanzamiento');

  const toBob = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: bob.email.toUpperCase(), permission: 'view' }));
  assert.deepEqual(dated(toBob.value), {
    status: 200, body: { share: { user: { id: null, name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(toBob.told, [
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'next', user: bob.id, permission: 'view' }],
    ['live', [ana.id], p.id],
    ['live', [bob.id], null],
    ['email', bob.id, 'plan', 'Lanzamiento', '🚀', 'view'],
    ['push', [bob.id], `share-next-${p.id}`, 'http://127.0.0.1:1/'],
  ]);
  const toNobody = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: 'nadie@ejemplo.com' }));
  assert.deepEqual(dated(toNobody.value), {
    status: 200, body: { share: { user: { id: null, name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'edit', accepted: false, created_at: '<when>' }, invited: true },
  });
  assert.deepEqual(toNobody.told, [
    ['live', [ana.id], p.id],
    ['live', [], null],
    ['stranger', 'nadie@ejemplo.com', ana.id, 'plan', 'Lanzamiento', '🚀', 'edit'],
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'next', stranger: true, permission: 'edit' }],
  ]);
  assert.deepEqual(offersOf(p.id), [
    { email: bob.email, permission: 'view', invited_by: ana.id },
    { email: 'nadie@ejemplo.com', permission: 'edit', invited_by: ana.id },
  ]);
  assert.deepEqual(sharesOf(p.id), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }]);
  assert.deepEqual(await invitationsOf(bob), [[p.id, 'view']]);
  const rows = [
    { user: { id: -offerId(p.id, bob.email), name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' },
    { user: { id: -offerId(p.id, 'nadie@ejemplo.com'), name: 'nadie@ejemplo.com', email: 'nadie@ejemplo.com' }, permission: 'edit', accepted: false, created_at: '<when>' },
  ];
  assert.deepEqual(dated(await call(ana, 'GET', `/api/projects/${p.id}/shares`)), { status: 200, body: { role: 'owner', owner: { id: ana.id, name: 'Ana' }, shares: rows } });
  const settings = (await call(ana, 'GET', '/api/sharing')).body.mine.find((m) => m.id === p.id);
  assert.deepEqual(settings.people, rows.map(({ created_at: _c, ...r }) => r));

  const again = await telling(() => call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: bob.email, permission: 'edit' }));
  assert.equal(again.value.body.invited, true);
  assert.deepEqual(again.told, [
    ['audit', 'share.offer', ana.id, 'project', p.id, { module: 'next', user: bob.id, permission: 'edit' }],
    ['live', [ana.id], p.id],
    ['live', [bob.id], null],
  ]);
  assert.deepEqual([offersOf(p.id)[0].permission, sharesOf(p.id)[0].permission], ['edit', 'edit']);
});

test('by the offer’s row: PATCH and DELETE …/shares/-<id>, the same with an account behind it and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const p = projectOf(ana, 'Casa');
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: bob.email });
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: 'nadie@ejemplo.com' });
  const bobs = offerId(p.id, bob.email);
  const nobodys = offerId(p.id, 'nadie@ejemplo.com');

  const changed = await telling(() => call(ana, 'PATCH', `/api/projects/${p.id}/shares/-${bobs}`, { permission: 'view' }));
  assert.deepEqual(dated(changed.value), { status: 200, body: { user: { id: -bobs, name: bob.email, email: bob.email }, permission: 'view', accepted: false, created_at: '<when>' } });
  assert.deepEqual(changed.told, [
    ['audit', 'share.permission', ana.id, 'project', p.id, { module: 'next', user: bob.id, permission: 'view' }],
    ['live', [ana.id], p.id],
    ['live', [bob.id, ana.id], p.id],
  ]);
  assert.deepEqual(sharesOf(p.id), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }]);
  const changedNobody = await telling(() => call(ana, 'PATCH', `/api/projects/${p.id}/shares/-${nobodys}`, { permission: 'view' }));
  assert.equal(dated(changedNobody.value).body.permission, 'view');
  assert.deepEqual(changedNobody.told, [['live', [ana.id], p.id], ['live', [ana.id], p.id]]);
  // Without a permission, edit, as the engine's every kind (no screen sends one without); one that
  // isn't, refused before anything; an offer that isn't there, 404.
  assert.equal(dated(await call(ana, 'PATCH', `/api/projects/${p.id}/shares/-${nobodys}`, {})).body.permission, 'edit');
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/shares/-${nobodys}`, { permission: 'admin' }),
    { status: 400, error: 'field_invalid', extra: { field: 'permission', options: ['view', 'edit'] } });
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/shares/-999999`, { permission: 'view' }), { status: 404, error: 'not_found' });
  assert.deepEqual(await call(bob, 'PATCH', `/api/projects/${p.id}/shares/-${bobs}`, { permission: 'edit' }), { status: 404, error: 'project_not_found' });
  assert.deepEqual(await call(ana, 'PATCH', `/api/projects/${p.id}/shares/${bob.id}`, { permission: 'edit' }), { status: 404, error: 'not_found' });

  assert.deepEqual(await call(bob, 'DELETE', `/api/projects/${p.id}/shares/-${bobs}`), { status: 404, error: 'project_not_found' });
  const back = await telling(() => call(ana, 'DELETE', `/api/projects/${p.id}/shares/-${bobs}`));
  assert.deepEqual(back.value, { status: 200, body: { ok: true } });
  assert.deepEqual(back.told, [
    ['live', [ana.id], p.id],
    ['audit', 'share.withdraw', ana.id, 'project', p.id, { module: 'next', user: bob.id }],
    ['live', [bob.id, ana.id], p.id],
    ['live', [ana.id], p.id],
    ['live', [ana.id], null],
  ]);
  const backNobody = await telling(() => call(ana, 'DELETE', `/api/projects/${p.id}/shares/-${nobodys}`));
  assert.deepEqual(backNobody.value, back.value);
  assert.deepEqual(backNobody.told, [['live', [ana.id], p.id], ['live', [ana.id], p.id], ['live', [ana.id], p.id], ['live', [ana.id], null]]);
  assert.deepEqual([offersOf(p.id), sharesOf(p.id), await invitationsOf(bob)], [[], [], []]);
  assert.deepEqual(await call(ana, 'DELETE', `/api/projects/${p.id}/shares/-${bobs}`), { status: 404, error: 'not_found' });
});

test('whoever signs up with the address later finds the invitation; answering it, or not', async () => {
  const ana = person('Ana');
  const p = projectOf(ana, 'Viaje');
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: `carla${people + 1}@ejemplo.com`, permission: 'view' });
  const carla = person('Carla');
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: `eva${people + 1}@ejemplo.com` });
  const eva = person('Eva', { verified: false });
  assert.deepEqual(await invitationsOf(eva), []);
  assert.deepEqual(await call(eva, 'POST', `/api/projects/${p.id}/accept`, {}), { status: 404, error: 'no_pending_invitation' });
  assert.deepEqual(await invitationsOf(carla), [[p.id, 'view']]);
  const accepted = await telling(() => call(carla, 'POST', `/api/projects/${p.id}/accept`, {}));
  assert.equal(accepted.value.status, 200);
  assert.deepEqual(accepted.told, [['live', [carla.id, ana.id], p.id]]);
  assert.deepEqual(offersOf(p.id).map((o) => o.email), [eva.email]);
  const late = projectOf(ana, 'Tarde');
  await call(ana, 'POST', `/api/projects/${late.id}/shares`, { email: `dora${people + 1}@ejemplo.com` });
  const dora = person('Dora');
  assert.equal((await call(dora, 'POST', `/api/projects/${late.id}/accept`, {})).status, 200, 'accepting claims too');

  // Typed and picked by id: accepting or declining the one picked leaves the address's.
  const cid = person('Cid');
  const known = projectOf(ana, 'Conocidos');
  await call(ana, 'POST', `/api/projects/${known.id}/shares`, { email: cid.email });
  await call(cid, 'POST', `/api/projects/${known.id}/accept`, {});
  const both = projectOf(ana, 'Las dos');
  await call(ana, 'POST', `/api/projects/${both.id}/shares`, { email: cid.email });
  await call(ana, 'POST', `/api/projects/${both.id}/shares`, { user_id: cid.id, permission: 'view' });
  await call(cid, 'POST', `/api/projects/${both.id}/accept`, {});
  assert.deepEqual(offersOf(both.id).map((o) => o.email), [cid.email]);
  // A member's address typed again waits as a new one; their new permission by name leaves it as it is.
  await call(ana, 'POST', `/api/projects/${known.id}/shares`, { email: cid.email, permission: 'view' });
  await call(ana, 'PATCH', `/api/projects/${known.id}/shares/${cid.id}`, { permission: 'edit' });
  assert.deepEqual(offersOf(known.id).map((o) => [o.email, o.permission]), [[cid.email, 'view']]);
  assert.deepEqual(await call(cid, 'DELETE', `/api/projects/${known.id}/shares/${cid.id}`), { status: 200, body: { ok: true } });
  assert.deepEqual(offersOf(known.id).map((o) => o.email), [cid.email], 'leaving leaves it');
  const typed = projectOf(ana, 'Rechazada');
  await call(ana, 'POST', `/api/projects/${typed.id}/shares`, { email: cid.email });
  await call(cid, 'DELETE', `/api/projects/${typed.id}/shares/${cid.id}`);
  assert.deepEqual(offersOf(typed.id), [], 'declined, it goes');
});

test('the brake and the assistant’s share_project', async () => {
  const dan = person('Dan');
  const p = projectOf(dan, 'Muchas');
  let offered = 0;
  for (;;) {
    const answer = await call(dan, 'POST', `/api/projects/${p.id}/shares`, { email: `x${offered}@ejemplo.com` });
    if (answer.status !== 200) break;
    offered += 1;
  }
  assert.equal(offered, 40);
  const byRow = await call(dan, 'PATCH', `/api/projects/${p.id}/shares/-${offerId(p.id, 'x0@ejemplo.com')}`, { permission: 'view' });
  assert.deepEqual([byRow.status, byRow.error], [429, 'share_limit']);

  const ana = person('Ana');
  const bob = person('Bob');
  const q = projectOf(ana, 'Huerto');
  const tool = TOOLS.find((t) => t.name === 'share_project');
  const said = (args) => tool.handler(ana, { project: 'Huerto', ...args }).content.map((c) => c.text).join('\n');
  assert.equal(said({ email: 'Nadie@Ejemplo.com' }), 'Invitation sent to nadie@ejemplo.com for "Huerto" (can log). They will see it once they accept.');
  assert.equal(said({ email: bob.email, permission: 'view' }), `Invitation sent to ${bob.email} for "Huerto" (read only). They will see it once they accept.`);
  assert.deepEqual(offersOf(q.id).map((o) => [o.email, o.permission]), [['nadie@ejemplo.com', 'edit'], [bob.email, 'view']]);
});
