/**
 * A project's public page (public-page.js): its owner turns a link on, anyone with it sees the
 * project read only —never a step's detail nor who took a step—, and turned off it stops working.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-public-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const pub = await import('../server/public-page.js');
const sharing = await import('../server/project-sharing.js');

const { run, get } = suite.database;
const person = (username) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username[0].toUpperCase() + username.slice(1), `${username}@example.com`,
).lastInsertRowid);
suite.shareMail = async () => true;

const ana = person('ana');
const bea = person('bea');
const p = store.createProject(ana.id, {
  name: 'Garden', doneTitle: 'Beds dug', done: 'Two beds, 3 m each.', next: 'Plant the beans',
  nextSummary: 'Before the frost.', nextDetail: 'Key under the pot: 4471.',
});
const main = store.branchesOf(p.id)[0];
store.takeStep(ana.id, main.id, { by: 'Claude Code' });
store.forkBranch(ana.id, p.id, { name: 'Shed', next: 'Buy the planks', nextDetail: 'Shop code 99.' });
const tokenOf = (url) => new URL(url).searchParams.get('p');
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return err.status;
  }
};

test('off by default: nobody sees anything', () => {
  assert.equal(store.projectDetail(ana.id, p.id).public_url, null);
  assert.equal(status(() => pub.publicView('A'.repeat(32))), 404);
  assert.equal(status(() => pub.publicView('../etc')), 404);
});

test('turned on by its owner: a link, the same each time, and the page it opens', () => {
  const { url } = pub.openPublic(ana.id, p.id);
  assert.match(url, /\/shared\.html\?p=[A-Za-z0-9_-]{32}$/);
  assert.equal(pub.openPublic(ana.id, p.id).url, url);
  assert.equal(store.projectDetail(ana.id, p.id).public_url, url);

  const page = pub.publicView(tokenOf(url));
  assert.equal(page.project.name, 'Garden');
  assert.equal(page.project.owner, 'Ana');
  assert.equal(page.project.steps_count, 1);
  assert.deepEqual(page.branches.map((b) => [b.name, b.next, b.next_summary]),
    [[null, 'Plant the beans', 'Before the frost.'], ['Shed', 'Buy the planks', null]]);
  assert.equal(page.entries[page.entries.length - 1].done, 'Two beds, 3 m each.');
  // What the lines need (public/js/graph.js): where a branch was opened from, how many entries it
  // has, and its last entry as its card shows it.
  const shed = page.branches.find((b) => b.name === 'Shed');
  assert.equal(shed.fork_entry_id, page.entries.find((e) => e.done_title === 'Beds dug').id);
  assert.equal(shed.entries_count, 1);
  assert.equal(shed.tip.next, 'Buy the planks');
  assert.equal(page.branches[0].tip.next_summary, 'Before the frost.');
  // What is never public: a step's detail, who is on a step, the owner's id or email.
  const text = JSON.stringify(page);
  assert.doesNotMatch(text, /4471|Shop code|Claude Code|ana@example\.com|owner_id|public_token|close_note/);
});

test('embedded: as the plan allows it (without PLANS, it does)', () => {
  const { url, embed } = pub.openPublic(ana.id, p.id);
  assert.equal(embed, true);
  assert.equal(pub.publicView(tokenOf(url), { embed: true }).project.name, pub.publicView(tokenOf(url)).project.name);
  assert.equal('branded' in pub.publicView(tokenOf(url)), false);
});

test('why a branch was abandoned stays the owner’s, and so does a name they never set', () => {
  const side = store.forkBranch(ana.id, p.id, { fromBranchId: main.id, name: 'Pond', next: 'Dig it' });
  store.updateBranch(ana.id, side.branch.id, { status: 'abandoned', note: 'The neighbour said no.' });
  const page = () => pub.publicView(tokenOf(pub.openPublic(ana.id, p.id).url));
  assert.doesNotMatch(JSON.stringify(page()), /neighbour|close_note/);
  // Without a display name, no name at all: their username is their email's first part.
  run("UPDATE users SET display_name = '' WHERE id = ?", ana.id);
  try {
    assert.equal(page().project.owner, null);
    assert.doesNotMatch(JSON.stringify(page()), /"ana"/);
  } finally {
    run("UPDATE users SET display_name = 'Ana' WHERE id = ?", ana.id);
  }
  assert.equal(page().project.owner, 'Ana');
});

test('only its owner turns it on or off', () => {
  sharing.shareProject(ana.id, p.id, { email: 'bea@example.com', permission: 'edit' });
  sharing.acceptProject(bea.id, p.id);
  assert.equal(status(() => pub.openPublic(bea.id, p.id)), 403);
  assert.equal(status(() => pub.closePublic(bea.id, p.id)), 403);
  // Whoever it is shared with doesn't get the link either.
  assert.equal(store.projectDetail(bea.id, p.id).public_url, undefined);
});

test('turned off, the link stops working; on again, it is a new one', () => {
  const before = pub.openPublic(ana.id, p.id).url;
  pub.closePublic(ana.id, p.id);
  assert.equal(status(() => pub.publicView(tokenOf(before))), 404);
  const after = pub.openPublic(ana.id, p.id).url;
  assert.notEqual(after, before);
  assert.equal(pub.publicView(tokenOf(after)).project.name, 'Garden');
});

test('a finished project shows no next steps', () => {
  store.updateProject(ana.id, p.id, { status: 'closed' });
  const page = pub.publicView(tokenOf(store.projectDetail(ana.id, p.id).public_url));
  assert.ok(page.branches.every((b) => b.next === null));
  assert.equal(page.project.status, 'closed');
});

test('reading where it stands changes nothing: off stays off, on gives the same link', () => {
  const garden = store.createProject(ana.id, { name: 'Read only', next: 'Look' });
  assert.equal(pub.readPublic(ana.id, garden.id).url, null);
  assert.equal(store.projectDetail(ana.id, garden.id).public_url, null, 'reading it didn’t turn it on');
  const { url } = pub.openPublic(ana.id, garden.id);
  assert.equal(pub.readPublic(ana.id, garden.id).url, url);
  assert.equal(typeof pub.readPublic(ana.id, garden.id).embed, 'boolean');
  assert.equal(status(() => pub.readPublic(bea.id, garden.id)), 404, 'not theirs to see');
});
