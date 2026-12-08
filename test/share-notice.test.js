/**
 * The push that tells someone a project was offered to them (server project-sharing.js), worded as
 * every module of Cronum Work words it — «Shared with you», who shared which project, and that it
 * waits for an answer — and tagged by the project, so a second invitation doesn't replace the first
 * on the device.
 *
 *   npm test (node --test test/share-notice.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-share-notice-'));
const { suite } = await import('../server/platform.js');
const { pushInvitation } = await import('../server/project-sharing.js');

const { run, get } = suite.database;
const person = (username) => get('SELECT * FROM users WHERE id = ?', run(
  "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '!')", username, username[0].toUpperCase() + username.slice(1),
).lastInsertRowid);
const eva = person('eva');
const leo = person('leo');
const lang = (code) => run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ lang: code }), leo.id);

const sent = [];
const real = Object.getOwnPropertyDescriptor(suite, 'push');
Object.defineProperty(suite, 'push', {
  value: { subscriptionsOf: (ids) => ids, deliver: async (subs, payload) => { sent.push(payload); } },
  configurable: true, writable: true,
});

test('A project offered: «Shared with you», who shared which project, and to open it to answer', async () => {
  lang('en');
  await pushInvitation({ thing: { id: 4, name: 'Launch' }, actorId: eva.id, targetId: leo.id });
  assert.deepEqual({ title: sent.at(-1).title, body: sent.at(-1).body, tag: sent.at(-1).tag }, {
    title: 'Shared with you',
    body: 'Eva shared the project “Launch” with you. Open it to accept or decline.',
    tag: 'share-next-4',
  });
  lang('es');
  await pushInvitation({ thing: { id: 4, name: 'Lanzamiento' }, actorId: eva.id, targetId: leo.id });
  assert.equal(sent.at(-1).title, 'Compartido contigo');
  assert.equal(sent.at(-1).body, 'Eva te ha compartido el proyecto «Lanzamiento». Ábrelo para aceptarlo o rechazarlo.');
});

test('Each project has its own tag, and the five languages say it', async () => {
  const titles = {};
  for (const [i, code] of ['en', 'es', 'fr', 'de', 'it'].entries()) {
    lang(code);
    await pushInvitation({ thing: { id: 10 + i, name: 'X' }, actorId: eva.id, targetId: leo.id });
    titles[code] = sent.at(-1).title;
    assert.equal(sent.at(-1).tag, `share-next-${10 + i}`);
    assert.match(sent.at(-1).body, /^Eva .*X/);
  }
  assert.deepEqual(titles, { en: 'Shared with you', es: 'Compartido contigo', fr: 'Partagé avec vous', de: 'Mit dir geteilt', it: 'Condiviso con te' });
});

test.after(() => {
  if (real) Object.defineProperty(suite, 'push', real);
});
