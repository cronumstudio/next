/**
 * Who the sharing screens and the assistant show, as decided for every module: whoever accepted a
 * project shows by their name, never by their email; and with WorkOS nobody's username is shown to
 * anyone else, in no answer, list or tool's text. In this process, with WorkOS (the kit's fake), on
 * a database of its own.
 *
 *   npm test (node --test test/who-is-shown.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeWorkos } from '../server/suite/tools/test-kit.mjs';
import { resolveErrorText } from '../server/suite/resolve.js';

const workos = await fakeWorkos({});
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-who-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '',
  AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
  WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey,
});

const { suite } = await import('../server/platform.js');
const { get } = suite.database;
const store = await import('../server/store.js');
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  workos.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

suite.shareMail = Object.assign(() => Promise.resolve(true), { stranger: () => Promise.resolve(true) });

async function call(user, method, url, body) {
  const address = new URL(url, 'http://127.0.0.1');
  const found = api.match(method, address.pathname);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  await found.handler({ req, res, params: found.params, user, url: address, query: address.searchParams });
  return { status, body: text ? JSON.parse(text) : null };
}

/** An account as WorkOS makes one: a name, a confirmed email, and a username nobody else should see. */
const person = (name, handle) => {
  const { id } = suite.accounts.create({ username: handle, displayName: name, email: `${handle.slice(2)}@ejemplo.com`, emailVerified: true });
  return get('SELECT * FROM users WHERE id = ?', id);
};
/** A tool's text as the assistant reads it, a name that resolves to nothing too (with its options). */
const said = async (user, name, args) => {
  try {
    return (await TOOLS.find((t) => t.name === name).handler(user, args)).content.map((c) => c.text).join('\n');
  } catch (err) {
    return err?.name === 'ResolveError' ? resolveErrorText(err) : err.message;
  }
};

test('with WorkOS, nobody’s username in anyone else’s answers, lists or the assistant’s texts; whoever accepted, by name only', async () => {
  const ana = person('Ana García', 'u-ana-garcia');
  const bob = person('Bob López', 'u-bob-lopez');
  const carla = person('Carla Ruiz', 'u-carla-ruiz');
  const dani = person('Dani Sanz', 'u-dani-sanz');
  const handles = [ana, bob, carla, dani].map((u) => u.username);

  // Bob shares a project with Ana, who accepts; Ana shares hers with Bob, who accepts and logs on it,
  // and with Carla's address; Dani offers Ana a project she hasn't answered.
  const bobs = store.createProject(bob.id, { name: 'De Bob' });
  await call(bob, 'POST', `/api/projects/${bobs.id}/shares`, { email: ana.email });
  await call(ana, 'POST', `/api/projects/${bobs.id}/accept`, {});
  const p = store.createProject(ana.id, { name: 'Lanzamiento', done: 'Arranque', next: 'Plan' });
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: bob.email, permission: 'edit' });
  await call(bob, 'POST', `/api/projects/${p.id}/accept`, {});
  store.addEntry(bob.id, p.id, { done: 'Lo de Bob', next: 'Lo siguiente' });
  await call(ana, 'POST', `/api/projects/${p.id}/shares`, { email: carla.email, permission: 'view' });
  const danis = store.createProject(dani.id, { name: 'De Dani' });
  await call(dani, 'POST', `/api/projects/${danis.id}/shares`, { email: ana.email });

  const shown = (value, self) => {
    const text = JSON.stringify(value);
    return handles.filter((h) => h !== self?.username && text.includes(h));
  };
  for (const who of [ana, bob, carla, dani]) {
    for (const url of ['/api/projects', `/api/projects/${p.id}`, `/api/projects/${bobs.id}`, `/api/projects/${p.id}/shares`, '/api/invitations',
      '/api/sharing', '/api/sharing/people', '/api/overview']) {
      const answer = await call(who, 'GET', url).catch((err) => {
        if (!err?.status) throw err;
        return { status: err.status, error: err.code };
      });
      assert.deepEqual(shown(answer, who), [], `${url} for ${who.display_name}`);
    }
  }
  // Whoever accepted shows by their name: no email, no username.
  const shares = (await call(ana, 'GET', `/api/projects/${p.id}/shares`)).body.shares;
  assert.deepEqual(shares.find((s) => s.accepted).user, { id: bob.id, name: 'Bob López' });
  assert.equal(shares.find((s) => !s.accepted).user.email, carla.email, 'the address Ana typed, to her');

  // The assistant's texts.
  for (const [tool, args] of [['list_projects', {}], ['project_history', { project: 'Lanzamiento' }], ['session_review', {}],
    ['project_history', { project: 'Ninguno' }], ['share_project', { project: 'Ninguno', email: 'zoe@ejemplo.com' }]]) {
    for (const who of [ana, bob]) {
      assert.deepEqual(shown(await said(who, tool, args), who), [], `${tool} for ${who.display_name}`);
    }
  }
});
