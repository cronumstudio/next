/**
 * Whose a project is (suite-core ownership.js): what someone shares stays
 * theirs. Whoever accepted it to edit logs, branches, pauses it and closes or abandons branches,
 * but deletes only the steps they logged themselves (logged_by; not one that would take its branch,
 * nor one with no author) and doesn't close it (on a plan with retention, closed is deleted in time): 403 `not_yours` with the owner's name, through the
 * API and the assistant's tools alike. The owner who deletes a project they shared tells whoever
 * had it. And an owner who goes leaves each project someone accepted to an heir, whole.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-ownership-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const sharing = await import('../server/project-sharing.js');
const { api } = await import('../server/api.js');
const { TOOLS, describeToolError } = await import('../server/mcp-tools.js');
// Importing it hooks Next to the removal of an account (suite.accounts.whenRemoved), as the server does.
await import('../server/module.js');
const { NEXT_DATA } = await import('../server/portable.js');
const { openPublic } = await import('../server/public-page.js');

const { run, get, all } = suite.database;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const person = (username, email) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username[0].toUpperCase() + username.slice(1), email,
).lastInsertRowid);

// What the emails are asked to say, instead of sending them: the invitation and "it's gone".
const gone = [];
suite.shareMail = Object.assign(async () => true, { gone: async (notice) => { gone.push(notice); return true; } });

/** One of Next's routes, as the server would run it for `user`: → { status, data } or the error's. */
async function rest(user, method, url, body = undefined) {
  const [pathname, search = ''] = url.split('?');
  const found = api.match(method, pathname);
  assert.ok(found, `${method} ${pathname} is a route`);
  const raw = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Object.assign(Readable.from(raw), { headers: { 'content-type': 'application/json' }, method, url });
  let status = 0;
  let sent = '';
  const res = { writeHead: (s) => { status = s; }, setHeader() {}, end: (b = '') => { sent = String(b); } };
  try {
    await found.handler({ req, res, params: found.params, query: new URLSearchParams(search), user, url: pathname });
    return { status, data: sent ? JSON.parse(sent) : null };
  } catch (err) {
    if (!err.status) throw err;
    return { status: err.status, data: { error: err.code, ...(err.extra || {}) } };
  }
}

const tool = (name) => TOOLS.find((t) => t.name === name);
/** A tool call as the transport makes it: its text, or how its error reads. */
function ai(user, name, args) {
  try {
    return { ok: true, text: tool(name).handler(user, args).content.map((c) => c.text).join('\n') };
  } catch (err) {
    return { ok: false, err, text: describeToolError(err) };
  }
}

const ana = person('ana', 'ana@example.com');
const bea = person('bea', 'bea@example.com');
const vic = person('vic', 'vic@example.com');

/** A project of Ana's, accepted by Bea to edit and by Vic to follow. */
function sharedProject(name) {
  const p = store.createProject(ana.id, { name, doneTitle: 'Start', done: 'Started.', next: 'Write the copy' });
  sharing.shareProject(ana.id, p.id, { email: 'bea@example.com', permission: 'edit' });
  sharing.acceptProject(bea.id, p.id);
  sharing.shareProject(ana.id, p.id, { email: 'vic@example.com', permission: 'view' });
  sharing.acceptProject(vic.id, p.id);
  return p;
}

test('whoever edits deletes no step of the owner\'s, nor the branch it would take: only their own', async () => {
  const p = sharedProject('Launch');
  const { branch, entry: only } = store.forkBranch(ana.id, p.id, { name: 'Side', next: 'Try it' });
  const { entry: second } = store.addEntry(ana.id, p.id, { branchId: store.branchesOf(p.id)[0].id, doneTitle: 'Copy', done: 'Written.', next: 'Send it' });

  // Bea may write on it, but not delete what Ana logged: the API says whose it is.
  const refused = await rest(bea, 'DELETE', `/api/entries/${second.id}`);
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error, 'not_yours');
  assert.equal(refused.data.owner, 'Ana');
  assert.equal(refused.data.owner_id, ana.id);
  assert.ok(get('SELECT 1 FROM entries WHERE id = ?', second.id), 'the step is still there');
  // The only step of a branch would take the branch with it: neither goes.
  assert.equal((await rest(bea, 'DELETE', `/api/entries/${only.id}`)).data.error, 'not_yours');
  assert.ok(get('SELECT 1 FROM branches WHERE id = ?', branch.id), 'the branch is still there');
  // Editing it is still hers (edit_step, the entry dialog).
  assert.equal((await rest(bea, 'PATCH', `/api/entries/${second.id}`, { done: 'Written twice.' })).status, 200);
  assert.ok(ai(bea, 'edit_step', { project: 'Launch', branch: 'Side', next: 'Try it first' }).ok);
  // Whoever follows it still reads that it is only to follow.
  assert.equal((await rest(vic, 'DELETE', `/api/entries/${second.id}`)).data.error, 'project_read_only');

  // Its owner deletes it, and the branch with its only step.
  assert.equal((await rest(ana, 'DELETE', `/api/entries/${only.id}`)).status, 200);
  assert.equal(get('SELECT 1 FROM branches WHERE id = ?', branch.id), undefined);

  // What Bea logged herself is hers to delete, as in Tasks and Projects.
  const main = store.branchesOf(p.id)[0];
  const { entry: hers } = store.addEntry(bea.id, p.id, { branchId: main.id, doneTitle: 'Mine', done: 'By Bea.', next: 'More' });
  assert.equal((await rest(bea, 'DELETE', `/api/entries/${hers.id}`)).status, 200);
  assert.equal(get('SELECT 1 FROM entries WHERE id = ?', hers.id), undefined);
  // …but not one that would take its branch with it: the branch is the project's.
  const { branch: own, entry: opening } = store.forkBranch(bea.id, p.id, { fromBranchId: main.id, name: 'Bea’s', next: 'Hers' });
  assert.equal((await rest(bea, 'DELETE', `/api/entries/${opening.id}`)).data.error, 'not_yours');
  assert.ok(get('SELECT 1 FROM branches WHERE id = ?', own.id));
  // …nor one with no author (logged before migration 12): the owner's.
  const { entry: old } = store.addEntry(bea.id, p.id, { branchId: main.id, doneTitle: 'Old', done: 'Before.', next: 'Then' });
  run('UPDATE entries SET logged_by = NULL WHERE id = ?', old.id);
  assert.equal((await rest(bea, 'DELETE', `/api/entries/${old.id}`)).data.error, 'not_yours');
  // The API says who logged each entry, for the page to offer its author Delete.
  assert.equal(store.projectDetail(bea.id, p.id).entries.find((e) => e.id === second.id).logged_by, ana.id);
  assert.equal((await rest(ana, 'DELETE', `/api/entries/${second.id}`)).status, 200);
});

test('whoever edits edits only the latest step of each branch; its owner, any', async () => {
  const p = sharedProject('Recipes');
  const main = store.defaultBranch(p.id);
  const first = store.tipOf(main.id);
  const { entry: hers } = store.addEntry(bea.id, p.id, { branchId: main.id, doneTitle: 'Soup', done: 'Tried.', next: 'Bread' });

  // An earlier step, even of the same branch, is the owner's to rewrite: the API says whom to ask.
  const refused = await rest(bea, 'PATCH', `/api/entries/${first.id}`, { done: 'Rewritten.' });
  assert.deepEqual([refused.status, refused.data.error, refused.data.owner, refused.data.owner_id], [403, 'entry_not_last', 'Ana', ana.id]);
  assert.equal(get('SELECT done FROM entries WHERE id = ?', first.id).done, 'Started.');
  // The latest one is hers to correct, whoever logged it, as edit_step does.
  assert.equal((await rest(bea, 'PATCH', `/api/entries/${hers.id}`, { next: 'Bread and butter' })).status, 200);
  // Its owner corrects any.
  assert.equal((await rest(ana, 'PATCH', `/api/entries/${first.id}`, { done: 'Started well.' })).status, 200);
  // Whoever follows it still reads that it is only to follow.
  assert.equal((await rest(vic, 'PATCH', `/api/entries/${hers.id}`, { done: 'x' })).data.error, 'project_read_only');
  let error = null;
  try { store.updateEntry(bea.id, first.id, { done: 'Again.' }); } catch (err) { error = err; }
  assert.match(describeToolError(error), /only the latest step of each branch/);
});

test('whoever edits cannot date the latest step before an earlier one, which would make that one editable', async () => {
  const p = sharedProject('Orchard');
  const main = store.defaultBranch(p.id);
  const first = store.tipOf(main.id);
  run('UPDATE entries SET date = ? WHERE id = ?', '2020-01-10T12:00:00.000Z', first.id);
  const { entry: hers } = store.addEntry(bea.id, p.id, { branchId: main.id, doneTitle: 'Seeds', done: 'Sown.', next: 'Water' });

  // Moved before the owner's step, it is refused whole: neither the date nor the rest is written.
  const refused = await rest(bea, 'PATCH', `/api/entries/${hers.id}`, { date: '1900-01-01', next: 'Weed' });
  assert.deepEqual([refused.status, refused.data.error, refused.data.owner, refused.data.owner_id],
    [403, 'entry_date_not_last', 'Ana', ana.id]);
  const kept = get('SELECT date, next FROM entries WHERE id = ?', hers.id);
  assert.deepEqual([kept.date, kept.next], [hers.date, 'Water']);
  assert.equal(store.tipOf(main.id).id, hers.id);
  // The assistant hears the same rule in words.
  let error = null;
  try { store.updateEntry(bea.id, hers.id, { date: '2020-01-01T12:00:00.000Z' }); } catch (err) { error = err; }
  assert.match(describeToolError(error), /may not date its latest step before an earlier one/);
  // So the owner's step is still not hers to rewrite.
  assert.equal((await rest(bea, 'PATCH', `/api/entries/${first.id}`, { done: 'Rewritten.' })).data.error, 'entry_not_last');
  assert.equal(get('SELECT done FROM entries WHERE id = ?', first.id).done, 'Started.');
  // A date that keeps it the latest is hers to set.
  assert.equal((await rest(bea, 'PATCH', `/api/entries/${hers.id}`, { date: '2020-01-11' })).status, 200);
  assert.equal(store.tipOf(main.id).id, hers.id);
  // The owner may reorder the history.
  assert.equal((await rest(ana, 'PATCH', `/api/entries/${hers.id}`, { date: '2020-01-09' })).status, 200);
  assert.equal(store.tipOf(main.id).id, first.id);
});

test('no tool of the assistant deletes a step, a branch or a project', () => {
  assert.deepEqual(TOOLS.filter((t) => /delete|remove|purge/.test(t.name)).map((t) => t.name), []);
});

test('closing the project is its owner\'s: whoever edits pauses it, closes branches and brings it back', async () => {
  const p = sharedProject('Website');
  const main = store.defaultBranch(p.id);
  const { branch: side } = store.forkBranch(bea.id, p.id, { name: 'Blog', next: 'Draft a post' });
  const steps = () => get('SELECT COUNT(*) AS n FROM entries WHERE project_id = ?', p.id).n;

  // From its status…
  const refused = await rest(bea, 'PATCH', `/api/projects/${p.id}`, { status: 'closed' });
  assert.equal(refused.status, 403);
  assert.deepEqual([refused.data.error, refused.data.owner], ['not_yours', 'Ana']);
  // What was refused is closing it: the page asks Ana to close it, not to remove it.
  assert.equal(refused.data.action, 'close');
  // …and with its last step: neither is the step logged.
  const before = steps();
  const last = await rest(bea, 'POST', `/api/projects/${p.id}/entries`, {
    branch_id: main.id, done_title: 'Shipped', done: 'Shipped.', close_project: true,
  });
  assert.deepEqual([last.status, last.data.error, last.data.action], [403, 'not_yours', 'close']);
  assert.equal(steps(), before, 'nothing was logged');
  // The assistant hears whose it is and what may be done instead.
  const told = ai(bea, 'set_status', { project: 'Website', status: 'closed' });
  assert.equal(told.ok, false);
  assert.equal(told.err.code, 'not_yours');
  assert.match(told.text, /ask Ana to close it/);
  assert.match(told.text, /only a project's owner closes it/);
  assert.equal(get('SELECT status FROM next_projects WHERE id = ?', p.id).status, 'active');

  // Pausing it, and closing or abandoning a branch (a chip that stays, never swept), are an editor's.
  assert.equal((await rest(bea, 'PATCH', `/api/projects/${p.id}`, { status: 'paused' })).status, 200);
  assert.match(ai(bea, 'set_status', { project: 'Website', status: 'active' }).text, /is now active/);
  assert.equal((await rest(bea, 'PATCH', `/api/branches/${side.id}`, { status: 'abandoned', note: 'Later' })).status, 200);
  assert.ok(ai(bea, 'set_status', { project: 'Website', branch: 'Blog', status: 'open' }).ok);
  assert.ok(ai(bea, 'set_status', { project: 'Website', branch: 'Blog', status: 'done' }).ok);

  // Its owner closes it; whoever edits may bring it back.
  assert.ok(ai(ana, 'set_status', { project: 'Website', status: 'closed' }).ok);
  assert.equal((await rest(bea, 'PATCH', `/api/projects/${p.id}`, { status: 'active' })).status, 200);
  assert.equal((await rest(ana, 'POST', `/api/projects/${p.id}/entries`, {
    branch_id: main.id, done_title: 'Shipped', done: 'Shipped.', close_project: true,
  })).status, 201);
  assert.equal(get('SELECT status FROM next_projects WHERE id = ?', p.id).status, 'closed');
});

test('the owner deleting a shared project tells whoever had accepted it, and nobody else', async () => {
  const p = sharedProject('Garden');
  run("UPDATE next_projects SET icon = '🌱' WHERE id = ?", p.id);
  const carl = person('carl', 'carl@example.com');
  sharing.shareProject(ana.id, p.id, { email: 'carl@example.com', permission: 'view' });
  gone.length = 0;

  assert.equal((await rest(ana, 'DELETE', `/api/projects/${p.id}`)).status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(gone.map((g) => g.to.id).sort(), [bea.id, vic.id].sort(), 'not Carl, only offered it, nor Ana');
  assert.ok(!gone.some((g) => g.to.id === carl.id));
  for (const notice of gone) {
    assert.deepEqual([notice.kind, notice.name, notice.icon, notice.actor], ['plan', 'Garden', '🌱', 'Ana']);
  }

  // A project shared with nobody tells nobody.
  const alone = store.createProject(ana.id, { name: 'Alone', next: 'Think' });
  gone.length = 0;
  store.deleteProject(ana.id, alone.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(gone, []);
});

test('an owner\'s account deleted: each project someone accepted passes whole to its heir', () => {
  const olga = person('olga', 'olga@example.com');
  const dan = person('dan', 'dan@example.com');
  const make = (name) => store.createProject(olga.id, { name, doneTitle: 'Start', done: 'Started.', next: 'Go on' });
  const kept = make('Shop');
  const { branch } = store.forkBranch(olga.id, kept.id, { name: 'Ads', next: 'Pick a channel' });
  store.takeStep(olga.id, branch.id, { by: 'Claude Code' });
  // Vic follows it since long ago, Bea edits it since later, Dan too but only lately: Bea is the heir,
  // an editor before a viewer, the longest in it first.
  for (const [who, permission, since] of [[vic, 'view', '2026-01-01'], [bea, 'edit', '2026-02-01'], [dan, 'edit', '2026-03-01']]) {
    sharing.shareProject(olga.id, kept.id, { email: who.email, permission });
    sharing.acceptProject(who.id, kept.id);
    run('UPDATE next_project_shares SET created_at = ? WHERE project_id = ? AND user_id = ?', `${since}T00:00:00.000Z`, kept.id, who.id);
  }
  openPublic(olga.id, kept.id);
  // An offer still waiting under an address nobody has an account with.
  sharing.shareProject(olga.id, kept.id, { email: 'zoe@example.com', permission: 'view' });
  // Bea already has a project with that name: the one she inherits takes " (2)".
  store.createProject(bea.id, { name: 'shop', next: 'Open it' });
  const offered = make('Offered');
  sharing.shareProject(olga.id, offered.id, { email: 'bea@example.com', permission: 'edit' });
  const own = make('Diary');
  const shape = (id) => ({
    branches: all('SELECT id, name, status, working_by FROM branches WHERE project_id = ? ORDER BY id', id),
    entries: all('SELECT id, branch_id, done, next FROM entries WHERE project_id = ? ORDER BY id', id),
  });
  const was = shape(kept.id);

  suite.accounts.remove(olga.id);

  const now = get('SELECT * FROM next_projects WHERE id = ?', kept.id);
  assert.ok(now, 'the shared project stays');
  assert.equal(now.owner_id, bea.id);
  assert.equal(now.name, 'Shop (2)');
  assert.deepEqual(shape(kept.id), was, 'its branches, steps and who has a step, as they were');
  assert.equal(now.public_token, null, 'its public page, which would show Bea\'s name, is off');
  assert.ok(Date.now() - Date.parse(now.owner_since) < 60_000, 'hers from now: what her plan keeps counts from today');
  // The offer by address still waits; Bea, who didn't type it, sees its address masked.
  const offer = get("SELECT * FROM next_address_offers WHERE project_id = ? AND email = 'zoe@example.com'", kept.id);
  assert.ok(offer, 'the offer by address survives the hand-over');
  assert.equal(offer.invited_by, null, 'whoever made it is gone');
  const listed = sharing.sharesOf(bea.id, kept.id).shares.filter((s) => !s.accepted).map((s) => s.user.name);
  assert.deepEqual(listed, ['z•••@example.com']);
  assert.equal(store.projectDetail(bea.id, kept.id).role, 'owner');
  assert.equal(get('SELECT 1 FROM next_project_shares WHERE project_id = ? AND user_id = ?', kept.id, bea.id), undefined);
  // The others keep it as they had it.
  assert.equal(store.projectDetail(vic.id, kept.id).role, 'view');
  assert.equal(store.projectDetail(dan.id, kept.id).role, 'edit');
  // What nobody had accepted goes with its owner.
  assert.equal(get('SELECT 1 FROM next_projects WHERE id = ?', offered.id), undefined);
  assert.equal(get('SELECT 1 FROM next_projects WHERE id = ?', own.id), undefined);
});

test('erasing one\'s own data hands the shared projects over first (the copy\'s handOver)', () => {
  const pia = person('pia', 'pia@example.com');
  const p = store.createProject(pia.id, { name: 'Choir', next: 'Book the hall' });
  sharing.shareProject(pia.id, p.id, { email: 'vic@example.com', permission: 'view' });
  sharing.acceptProject(vic.id, p.id);
  assert.equal(typeof NEXT_DATA.handOver, 'function');
  assert.deepEqual(NEXT_DATA.handOver(pia.id), [p.id]);
  // Only a viewer had it: they are the heir, and own it now.
  assert.equal(store.projectDetail(vic.id, p.id).role, 'owner');
});

/**
 * What an heir's plan keeps less of counts from the day the project became theirs (owner_since),
 * as Notes does, not from when it was closed or written: an owner on Pro, which
 * keeps everything, leaves a project closed 200 days ago and one with steps that old to an heir on
 * Free (90 days). The sweep took the closed one whole and three of four steps the next minute.
 * Run with the suite's plans (PLANS=cronum-work) on an install of its own.
 */
test('handed over, nothing goes at once by the heir\'s plan: its days count from the hand-over (PLANS set)', () => {
  const script = `
    const { suite } = await import('./server/platform.js');
    await import('./server/module.js');
    const store = await import('./server/store.js');
    const { run, get } = suite.database;
    const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
    const make = (name) => suite.accounts.create({ username: name, password: name + '-secret-1', email: name + '@example.com', displayName: name });
    const pro = make('paz');
    const heir = make('ines');
    run("INSERT INTO entitlement_grants (subject_type, subject_id, plan, source, starts_at, created_at) VALUES ('user', ?, 'pro', 'admin', ?, ?)", pro.id, ago(400), ago(400));
    const closed = store.createProject(pro.id, { name: 'Closed', doneTitle: 'Done', done: 'All of it.', next: '' });
    store.updateProject(pro.id, closed.id, { status: 'closed' });
    run('UPDATE next_projects SET closed_at = ? WHERE id = ?', ago(200), closed.id);
    const active = store.createProject(pro.id, { name: 'Active', doneTitle: 'Start', done: 'Started.', next: 'Go on' });
    run('UPDATE entries SET date = ? WHERE project_id = ?', ago(200), active.id);
    for (const day of [199, 198]) store.addEntry(pro.id, active.id, { doneTitle: 'Old', done: 'Long ago.', next: 'More', date: ago(day) });
    store.addEntry(pro.id, active.id, { doneTitle: 'Now', done: 'Today.', next: 'Next' });
    for (const id of [closed.id, active.id]) {
      run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)", id, heir.id, ago(300));
    }
    const before = store.sweep();
    suite.accounts.remove(pro.id);
    const owners = [closed.id, active.id].map((id) => get('SELECT owner_id, owner_since FROM next_projects WHERE id = ?', id));
    const after = store.sweep();
    // Once the heir has had them longer than their plan's days, they go as anyone's would.
    run('UPDATE next_projects SET owner_since = ?', ago(100));
    const later = store.sweep();
    console.log(JSON.stringify({ heir: heir.id, before, owners, after, later }));
  `;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'next-held-'));
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, DATA_DIR: dir, PLANS: 'cronum-work', PORT: '0', BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' },
  });
  const out = JSON.parse(child.stdout.trim().split('\n').pop() || '{}');
  assert.ok(out.before, child.stderr);
  const none = { projects: 0, branches: 0, entries: 0 };
  assert.deepEqual(out.before, none, 'on Pro nothing goes');
  for (const owner of out.owners) {
    assert.equal(owner.owner_id, out.heir);
    assert.ok(owner.owner_since, 'dated from the hand-over');
  }
  assert.deepEqual(out.after, none, 'the heir\'s Free keeps them for its 90 days from now');
  assert.deepEqual(out.later, { projects: 1, branches: 0, entries: 3 });
});
