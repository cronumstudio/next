/**
 * What a copy of Next's data carries (portable.js): a project's public page never
 * travels, so one's own copy comes back in beside what is
 * here and a page turned off stays off; and who has each project travels in the whole install's
 * copy, with the offers waiting under an address, which someone's own copy never brings *
 *   npm test (node --test test/copies.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = mkdtempSync(path.join(os.tmpdir(), 'next-copies-'));
process.env.DATA_DIR = DIR;
Object.assign(process.env, { BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const sharing = await import('../server/project-sharing.js');
const { NEXT_DATA } = await import('../server/portable.js');
const { openPublic, closePublic, publicView } = await import('../server/public-page.js');
const { openZip } = await import('../server/suite/zip.js');

const { get, all } = suite.database;
suite.shareMail = Object.assign(async () => true, { gone: async () => true });
const portability = suite.portabilityFor(NEXT_DATA, { version: '1.0.0' });

const person = (name) => {
  const { id } = suite.accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });
  suite.database.run("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?", id);
  return get('SELECT * FROM users WHERE id = ?', id);
};
let n = 0;
async function copyOf(options) {
  const file = path.join(DIR, `copy-${(n += 1)}.zip`);
  await portability.prepareExport(options).write(fs.createWriteStream(file));
  return file;
}
const tokenOf = (url) => new URL(url).searchParams.get('p');
const status = (fn) => {
  try { fn(); return 200; } catch (err) { return err.status; }
};

const ana = person('ana');
const bea = person('bea');

test('a copy never carries the public page: one\'s own comes back in beside it, and a page turned off stays off', async () => {
  const shop = store.createProject(ana.id, { name: 'Shop', next: 'Open it' });
  const token = tokenOf(openPublic(ana.id, shop.id).url);
  const file = await copyOf({ scope: 'account', userId: ana.id });
  const zip = await openZip(file);
  const rows = JSON.parse((await zip.read('data/next_projects.json')).toString('utf8'));
  await zip.close();
  assert.ok(rows.length && rows.every((row) => !('public_token' in row) && !('public_since' in row)), 'the copy carries neither the link nor since when');

  // Added to her own account without replacing: it used to fail whole on the page's unique link.
  await portability.applyFile(file, { mode: 'account', user: ana });
  const both = all("SELECT id, public_token FROM next_projects WHERE owner_id = ? AND name = 'Shop' ORDER BY id", ana.id);
  assert.equal(both.length, 2);
  assert.equal(both[0].public_token, token, 'the page here stays on');
  assert.equal(both[1].public_token, null, 'the copy\'s is off');

  // Turned off after the copy was made (its link had leaked, say): the copy brought back with
  // "replace" doesn't turn it on again.
  assert.equal(publicView(token).project.name, 'Shop');
  const again = await copyOf({ scope: 'account', userId: ana.id });
  closePublic(ana.id, shop.id);
  await portability.applyFile(again, { mode: 'account', user: ana, replace: true });
  assert.equal(get("SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ? AND name = 'Shop'", ana.id).n, 2);
  assert.equal(get('SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ? AND public_token IS NOT NULL', ana.id).n, 0);
  assert.equal(status(() => publicView(token)), 404);
});

test('the whole install\'s copy keeps who has each project, and the offers by address; someone\'s own, neither', async () => {
  const cris = person('cris');
  const dani = person('dani');
  const plans = store.createProject(cris.id, { name: 'Plans', next: 'Begin' });
  sharing.shareProject(cris.id, plans.id, { email: 'dani@example.com', permission: 'edit' });
  sharing.acceptProject(dani.id, plans.id);
  sharing.shareProject(cris.id, plans.id, { email: 'nobody@example.com', permission: 'view' });
  const shape = (projectId) => ({
    shares: all('SELECT user_id, permission, accepted, invited_by FROM next_project_shares WHERE project_id = ? ORDER BY user_id', projectId),
    offers: all('SELECT email, permission, invited_by FROM next_address_offers WHERE project_id = ? ORDER BY email', projectId),
  });
  const was = shape(plans.id);
  assert.equal(was.shares.length, 1);
  assert.equal(was.offers.length, 1);

  // Someone's own copy: the shares are counted out, and an offer by address doesn't come in.
  const own = await copyOf({ scope: 'account', userId: cris.id });
  await portability.applyFile(own, { mode: 'account', user: cris });
  const ownCopy = get("SELECT id FROM next_projects WHERE owner_id = ? AND name = 'Plans' AND id <> ?", cris.id, plans.id).id;
  assert.deepEqual(shape(ownCopy), { shares: [], offers: [] });

  // The whole install's, brought into an install where the same people are: everything as it was.
  const install = await copyOf({ scope: 'install' });
  await portability.applyFile(install, { mode: 'install' });
  const copies = all("SELECT id FROM next_projects WHERE owner_id = ? AND name = 'Plans' AND id NOT IN (?, ?)", cris.id, plans.id, ownCopy);
  assert.equal(copies.length, 2, 'Plans and the copy of it the account copy made');
  const moved = copies.map((c) => shape(c.id)).find((s) => s.shares.length);
  assert.deepEqual(moved, was);
  assert.equal(store.projectDetail(dani.id, copies.find((c) => shape(c.id).shares.length).id).role, 'edit');
});

test('a copy made before migration 18 still carries the merge columns, and comes in without them', async () => {
  const { createZipWriter, openZip } = await import('../server/suite/zip.js');
  assert.deepEqual([NEXT_DATA.tables.branches.dropped, NEXT_DATA.tables.entries.dropped], [['merged_into_id'], ['merged_branch_id']]);
  const eva = person('eva');
  const p = store.createProject(eva.id, { name: 'Old road', doneTitle: 'Start', done: 'Started.', next: 'Go on' });
  store.forkBranch(eva.id, p.id, { name: 'Side', next: 'Try it' });
  const fresh = await copyOf({ scope: 'account', userId: eva.id });
  // The same copy as one made before: every branch and entry with its empty merge column.
  const old = path.join(DIR, 'old-copy.zip');
  const zip = await openZip(fresh);
  const out = createZipWriter(fs.createWriteStream(old));
  for (const { name } of zip.entries) {
    let bytes = await zip.read(name);
    const column = { 'data/branches.json': 'merged_into_id', 'data/entries.json': 'merged_branch_id' }[name];
    if (column) bytes = Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8')).map((row) => ({ ...row, [column]: null }))));
    await out.add(name, bytes);
  }
  await out.finish();
  await zip.close();
  const before = get('SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ?', eva.id).n;
  await portability.applyFile(old, { mode: 'account', user: eva });
  const projects = all("SELECT id FROM next_projects WHERE owner_id = ? AND name = 'Old road'", eva.id);
  assert.equal(projects.length, before + 1);
  const copy = projects.at(-1).id;
  assert.equal(get('SELECT COUNT(*) AS n FROM branches WHERE project_id = ?', copy).n, 2);
  assert.equal(get('SELECT COUNT(*) AS n FROM entries WHERE project_id = ?', copy).n, 2);
});
