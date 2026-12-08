/**
 * Sharing a project (project-sharing.js): offered by email, to view or to edit, it reaches whoever
 * it was offered to only when they accept it; they may decline it or leave it, and its owner may
 * change what they may do or take it back. An offer to an address without an account looks the
 * same as one to an address with one, and waits for whoever signs up with it. Each new offer is
 * told by the suite's invitation email, kind `plan`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-sharing-'));
const { suite } = await import('../server/platform.js');
const store = await import('../server/store.js');
const sharing = await import('../server/project-sharing.js');
const { TOOLS, describeToolError } = await import('../server/mcp-tools.js');
const { HttpError } = await import('../server/http-utils.js');

const { run, get } = suite.database;
const person = (username, email) => get('SELECT * FROM users WHERE id = ?', run(
  `INSERT INTO users (username, display_name, password_hash, email, email_verified_at)
   VALUES (?, ?, '!', ?, datetime('now'))`, username, username[0].toUpperCase() + username.slice(1), email,
).lastInsertRowid);

// What the invitation email is asked to say, instead of sending it.
const mails = [];
suite.shareMail = async (notice) => { mails.push(notice); return true; };

const ana = person('ana', 'ana@example.com');
const bea = person('bea', 'bea@example.com');
const carl = person('carl', 'carl@example.com');

const launch = store.createProject(ana.id, { name: 'Launch', doneTitle: 'Start', done: 'Started.', next: 'Write the copy' });
const main = store.branchesOf(launch.id)[0];
const seen = (user) => store.listProjects(user.id).map((p) => p.name);
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return err.status;
  }
};

test('an offer reaches nobody until it is accepted, and the email says what it is', () => {
  mails.length = 0;
  const answer = sharing.shareProject(ana.id, launch.id, { email: 'BEA@example.com', permission: 'view' });
  assert.deepEqual(answer.share.user, { id: null, name: 'bea@example.com', email: 'bea@example.com' });
  assert.equal(answer.invited, true);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].kind, 'plan');
  assert.equal(mails[0].name, 'Launch');
  assert.equal(mails[0].permission, 'view');
  assert.equal(mails[0].actor, 'Ana');
  assert.equal(mails[0].to.id, bea.id);

  assert.deepEqual(seen(bea), []);
  assert.equal(status(() => store.projectDetail(bea.id, launch.id)), 404);
  const [invitation] = sharing.invitationsOf(bea.id);
  assert.equal(invitation.project.name, 'Launch');
  assert.equal(invitation.owner.name, 'Ana');
  assert.equal(invitation.permission, 'view');
});

test('accepted to view: they follow it, and may write nothing', () => {
  const project = sharing.acceptProject(bea.id, launch.id);
  assert.equal(project.role, 'view');
  assert.equal(project.owner.name, 'Ana');
  assert.deepEqual(seen(bea), ['Launch']);
  assert.deepEqual(sharing.invitationsOf(bea.id), []);
  assert.equal(store.projectDetail(bea.id, launch.id).branches[0].tip.next, 'Write the copy');
  assert.equal(store.historyPage(bea.id, launch.id).total, 1);

  assert.equal(status(() => store.addEntry(bea.id, launch.id, { done: 'x', next: 'y' })), 403);
  assert.equal(status(() => store.updateProject(bea.id, launch.id, { name: 'Mine' })), 403);
  assert.equal(status(() => store.forkBranch(bea.id, launch.id, { name: 'Side', next: 'Go' })), 403);
  assert.equal(status(() => store.takeStep(bea.id, main.id, { by: 'Claude' })), 403);
  assert.equal(status(() => store.deleteProject(bea.id, launch.id)), 403);
  // Nor offer it to anyone else.
  assert.equal(status(() => sharing.shareProject(bea.id, launch.id, { email: 'carl@example.com' })), 403);
});

test('its owner sees who has it, and gives them edit: they log on it, but never delete it', () => {
  const list = sharing.sharesOf(ana.id, launch.id);
  assert.equal(list.role, 'owner');
  assert.deepEqual(list.shares.map((s) => [s.user.name, s.permission, s.accepted]), [['Bea', 'view', true]]);
  assert.equal(store.listProjects(ana.id)[0].shared, 1);

  // Offered again by email, already accepted: it answers and waits as an offer to an address nobody
  // has (byId): her own share doesn't change, and nobody is told again. Else the
  // answer told Ana which account that address is.
  mails.length = 0;
  const again = sharing.shareProject(ana.id, launch.id, { email: 'bea@example.com', permission: 'edit' });
  assert.deepEqual([again.share.accepted, again.invited], [false, true]);
  assert.equal(mails.length, 0);
  assert.equal(store.projectDetail(bea.id, launch.id).role, 'view');
  const waiting = sharing.sharesOf(ana.id, launch.id).shares;
  assert.deepEqual(waiting.map((s) => [s.user.name, s.accepted]), [['Bea', true], ['bea@example.com', false]]);
  // Taking that address back leaves Bea where she was.
  sharing.removeShare(ana.id, launch.id, waiting[1].user.id);
  assert.equal(store.projectDetail(bea.id, launch.id).role, 'view');
  assert.deepEqual(sharing.sharesOf(ana.id, launch.id).shares.map((s) => s.user.name), ['Bea']);
  // By her name, the permission changes.
  sharing.setSharePermission(ana.id, launch.id, bea.id, 'edit');

  const { entry } = store.addEntry(bea.id, launch.id, { doneTitle: 'Copy written', done: 'Done.', next: 'Send it' });
  assert.equal(entry.next, 'Send it');
  assert.equal(store.projectDetail(ana.id, launch.id).branches[0].tip.next, 'Send it');
  assert.equal(status(() => store.deleteProject(bea.id, launch.id)), 403);
  // Its name, colour and icon are the owner's, and trying a name never says whether the
  // owner has a project of their own called so, nor its id.
  const secret = store.createProject(ana.id, { name: 'Divorce', doneTitle: 'Start', done: 'Started.', next: 'Call' });
  for (const change of [{ name: 'Divorce' }, { name: 'Mine' }, { color: 'pink' }, { icon: '🚀' }]) {
    let refusal = null;
    try { store.updateProject(bea.id, launch.id, change); } catch (err) { refusal = err; }
    assert.equal(refusal?.status, 403, JSON.stringify(change));
    assert.equal(refusal.code, 'project_owner_only', JSON.stringify(change));
    assert.doesNotMatch(JSON.stringify({ ...refusal, message: refusal.message }), new RegExp(`\\b${secret.id}\\b|Divorce`));
  }
  assert.equal(store.projectDetail(ana.id, launch.id).name, 'Launch');
  // Its status is still theirs to change, short of closing it.
  assert.equal(store.updateProject(bea.id, launch.id, { status: 'paused' }).status, 'paused');
  store.updateProject(bea.id, launch.id, { status: 'active' });
  assert.equal(status(() => store.updateProject(ana.id, launch.id, { name: 'Divorce' })), 409);
  store.deleteProject(ana.id, secret.id);
  sharing.setSharePermission(ana.id, launch.id, bea.id, 'view');
  assert.equal(store.projectDetail(bea.id, launch.id).role, 'view');
});

test('the assistant of whoever it is shared with finds it by name, and may only read it', () => {
  const tool = (name) => TOOLS.find((t) => t.name === name);
  const history = tool('project_history').handler(bea, { project: 'Launch' });
  assert.match(history.content.map((c) => c.text).join('\n'), /Send it/);
  assert.throws(() => tool('log_progress').handler(bea, { project: 'Launch', done_title: 'x', done: 'x', next: 'y' }), { code: 'project_read_only' });
  assert.match(describeToolError(Object.assign(new HttpError(403, 'project_read_only'))), /only to follow/);
});

test('they may leave it; its owner may take it back', () => {
  sharing.removeShare(bea.id, launch.id, bea.id);
  assert.deepEqual(seen(bea), []);
  assert.equal(status(() => store.projectDetail(bea.id, launch.id)), 404);

  // By id only among one's people: having left, Bea is offered it again by her address.
  assert.equal(status(() => sharing.shareProject(ana.id, launch.id, { user_id: bea.id })), 404);
  sharing.shareProject(ana.id, launch.id, { email: 'bea@example.com', permission: 'edit' });
  sharing.acceptProject(bea.id, launch.id);
  assert.deepEqual(seen(bea), ['Launch']);
  // Now one of Ana's people, by id too.
  sharing.shareProject(ana.id, launch.id, { user_id: bea.id, permission: 'view' });
  assert.equal(store.projectDetail(bea.id, launch.id).role, 'view');
  sharing.removeShare(ana.id, launch.id, bea.id);
  assert.deepEqual(seen(bea), []);
  // Someone else may not take anyone's place away.
  sharing.shareProject(ana.id, launch.id, { email: 'bea@example.com' });
  sharing.acceptProject(bea.id, launch.id);
  assert.equal(status(() => sharing.removeShare(carl.id, launch.id, bea.id)), 404);
});

test('declining an invitation leaves nothing behind', () => {
  sharing.shareProject(ana.id, launch.id, { email: 'carl@example.com', permission: 'edit' });
  assert.equal(sharing.invitationsOf(carl.id).length, 1);
  sharing.removeShare(carl.id, launch.id, carl.id);
  assert.deepEqual(sharing.invitationsOf(carl.id), []);
  assert.ok(!sharing.sharesOf(ana.id, launch.id).shares.some((s) => s.user.email === 'carl@example.com'));
});

test('an address without an account looks the same, and waits for whoever signs up with it', () => {
  mails.length = 0;
  const fran = person('fran', 'fran@example.com');
  const withAccount = sharing.shareProject(ana.id, launch.id, { email: 'fran@example.com', permission: 'view' });
  const without = sharing.shareProject(ana.id, launch.id, { email: 'dana@example.com', permission: 'view' });
  const shape = (a) => ({ ...a, share: { ...a.share, user: { ...a.share.user, name: '·', email: '·' }, created_at: '·' } });
  assert.deepEqual(shape(without), shape(withAccount));
  // Only an account gets an email (one to an address without an account is another change's).
  assert.deepEqual(mails.map((m) => m.to.email), ['fran@example.com']);
  // Carl was told of this project today already, and declined: offered again, he is not told twice.
  sharing.shareProject(ana.id, launch.id, { email: 'carl@example.com', permission: 'view' });
  assert.deepEqual(mails.map((m) => m.to.email), ['fran@example.com']);

  const rows = sharing.sharesOf(ana.id, launch.id).shares.filter((s) => !s.accepted);
  assert.deepEqual(rows.map((s) => s.user.name).sort(), ['carl@example.com', 'dana@example.com', 'fran@example.com']);
  assert.ok(rows.every((s) => s.user.id < 0), 'both by the offer, neither by an account id');

  // Dana signs up with that address, confirms it, and finds the invitation.
  const dana = person('dana', 'dana@example.com');
  const [invitation] = sharing.invitationsOf(dana.id);
  assert.equal(invitation.project.name, 'Launch');
  sharing.acceptProject(dana.id, launch.id);
  assert.deepEqual(seen(dana), ['Launch']);
  assert.ok(sharing.sharesOf(ana.id, launch.id).shares.some((s) => s.user.name === 'Dana' && s.accepted));

  // Taken back by its row in the owner's list, an offer by address goes with its invitation.
  const carlRow = sharing.sharesOf(ana.id, launch.id).shares.find((s) => s.user.name === 'carl@example.com');
  sharing.removeShare(ana.id, launch.id, carlRow.user.id);
  assert.deepEqual(sharing.invitationsOf(carl.id), []);
});

test('picked by a chip, someone is offered a project by their name, and nobody\'s email shows, to whoever offers or inherits', () => {
  const dan = person('dan', 'dan@example.com');
  const ali = person('ali', 'ali.private@example.com');
  const cat = person('cat', 'cat.secret@example.com');
  // Ali and Cat both follow a project of Dan's: Ali knows Cat by her name only.
  const plans = store.createProject(dan.id, { name: 'Plans', next: 'Begin' });
  sharing.shareProject(dan.id, plans.id, { email: 'ali.private@example.com', permission: 'edit' });
  sharing.acceptProject(ali.id, plans.id);
  sharing.shareProject(dan.id, plans.id, { email: 'cat.secret@example.com', permission: 'view' });
  sharing.acceptProject(cat.id, plans.id);
  assert.deepEqual(sharing.knownPeople(ali.id).map((p) => p.name).sort(), ['Cat', 'Dan']);

  const own = store.createProject(ali.id, { name: 'Own', next: 'Go' });
  const picked = sharing.shareProject(ali.id, own.id, { user_id: cat.id, permission: 'view' });
  assert.deepEqual(picked.share.user, { id: cat.id, name: 'Cat' });
  assert.deepEqual(sharing.sharesOf(ali.id, own.id).shares.map((s) => [s.user, s.accepted]), [[{ id: cat.id, name: 'Cat' }, false]]);
  sharing.acceptProject(cat.id, own.id);
  assert.deepEqual(sharing.sharesOf(ali.id, own.id).shares.map((s) => [s.user, s.accepted]), [[{ id: cat.id, name: 'Cat' }, true]]);
  assert.deepEqual(sharing.setSharePermission(ali.id, own.id, cat.id, 'edit').user, { id: cat.id, name: 'Cat' });

  // Dan's account goes: Ali, its editor, inherits Plans, and sees Cat by her name, not her email.
  assert.deepEqual(store.handOverSharedProjects(dan.id), [plans.id]);
  const inherited = sharing.sharesOf(ali.id, plans.id);
  assert.equal(inherited.role, 'owner');
  assert.deepEqual(inherited.shares.map((s) => s.user), [{ id: cat.id, name: 'Cat' }]);
  assert.doesNotMatch(JSON.stringify([picked, sharing.sharesOf(ali.id, own.id), inherited]), /cat\.secret/);
});

test('whoever offered one a project is a chip once one accepts it, not before; by id they are named either way', () => {
  const kit = person('kit', 'kit@example.com');
  const lou = person('lou', 'lou@example.com');
  const garage = store.createProject(kit.id, { name: 'Garage', next: 'Tidy it' });
  sharing.shareProject(kit.id, garage.id, { email: 'lou@example.com', permission: 'view' });
  assert.deepEqual(sharing.knownPeople(lou.id), [], 'an invitation not answered makes nobody a chip');
  const own = store.createProject(lou.id, { name: 'Shed', next: 'Paint it' });
  assert.equal(status(() => sharing.shareProject(lou.id, own.id, { user_id: kit.id, permission: 'view' })), 200,
    'named by id, as the invitation shows him');
  sharing.acceptProject(lou.id, garage.id);
  assert.deepEqual(sharing.knownPeople(lou.id).map((p) => p.name), ['Kit']);
});

test('an account waiting behind its address is that offer\'s row: by its id, as an id nobody has', () => {
  const eli = person('eli', 'eli@example.com');
  const vic = person('vic', 'vic.hidden@example.com');
  const draft = store.createProject(eli.id, { name: 'Draft', next: 'Write' });
  const other = store.createProject(eli.id, { name: 'Other', next: 'Wait' });
  sharing.shareProject(eli.id, draft.id, { email: 'vic.hidden@example.com', permission: 'view' });
  const [row] = sharing.sharesOf(eli.id, draft.id).shares;
  assert.ok(row.user.id < 0 && row.user.name === 'vic.hidden@example.com', 'the address, by the offer');
  // His id tells nothing, whatever is asked of it, and changes nothing.
  for (const id of [vic.id, 999999]) {
    assert.equal(status(() => sharing.setSharePermission(eli.id, draft.id, id, 'edit')), 404, `permission of ${id}`);
    assert.equal(status(() => sharing.removeShare(eli.id, draft.id, id)), 404, `taking back from ${id}`);
    assert.equal(status(() => sharing.shareProject(eli.id, other.id, { user_id: id })), 404, `offering to ${id}`);
  }
  assert.equal(sharing.invitationsOf(vic.id)[0]?.permission, 'view');
  // By the offer, as always: its permission follows to the account behind it, and it goes with it.
  sharing.setSharePermission(eli.id, draft.id, row.user.id, 'edit');
  assert.equal(sharing.invitationsOf(vic.id)[0]?.permission, 'edit');
  sharing.removeShare(eli.id, draft.id, row.user.id);
  assert.deepEqual(sharing.invitationsOf(vic.id), []);
});

test('nobody shares with themselves, and an offer names someone', () => {
  assert.equal(status(() => sharing.shareProject(ana.id, launch.id, { email: 'ana@example.com' })), 400);
  assert.equal(status(() => sharing.shareProject(ana.id, launch.id, {})), 400);
});

test('deleting a project takes its shares and offers with it', () => {
  const temp = store.createProject(ana.id, { name: 'Temp', next: 'Try' });
  sharing.shareProject(ana.id, temp.id, { email: 'bea@example.com' });
  sharing.shareProject(ana.id, temp.id, { email: 'eve@example.com' });
  store.deleteProject(ana.id, temp.id);
  assert.equal(get('SELECT COUNT(*) AS n FROM next_project_shares WHERE project_id = ?', temp.id).n, 0);
  assert.equal(get('SELECT COUNT(*) AS n FROM next_address_offers WHERE project_id = ?', temp.id).n, 0);
});

test('an offer by address is offered, changed and taken back with as many notices to its owner, with an account behind it or none', () => {
  const fay = person('fay', 'fay@example.com');
  const gil = person('gil', 'gil@example.com');
  const board = store.createProject(fay.id, { name: 'Board', next: 'Plan' });
  // Every notice the channel numbers, as its owner's tabs see it: whoever else it went to is not theirs to see.
  const published = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => {
    published.push([...(event.audience ?? [])].filter((id) => id !== gil.id));
    return publish(event);
  };
  const during = (fn) => {
    published.length = 0;
    fn();
    return published.map((audience) => audience.sort((a, b) => a - b).join());
  };
  try {
    const ADDRESSES = ['gil@example.com', 'nadie@example.com'];
    const offers = ADDRESSES.map((email) => during(() => sharing.shareProject(fay.id, board.id, { email, permission: 'view' })));
    assert.deepEqual(offers[0], offers[1], 'offered');
    const idOf = (email) => sharing.sharesOf(fay.id, board.id).shares.find((s) => s.user.email === email).user.id;
    const changes = ADDRESSES.map((email) => during(() => sharing.setSharePermission(fay.id, board.id, idOf(email), 'edit')));
    assert.deepEqual(changes[0], changes[1], 'changed: its owner got one less for an address nobody has');
    const removals = ADDRESSES.map((email) => during(() => sharing.removeShare(fay.id, board.id, idOf(email))));
    assert.deepEqual(removals[0], removals[1], 'taken back');
  } finally {
    suite.live.publish = publish;
  }
});

test('each change to an offer not answered counts as one made again: by address as soon with an account behind it as with none, and by id', () => {
  const [hal, ivy, kai, lia] = ['hal', 'ivy', 'kai', 'lia'].map((name) => person(name, `${name}@example.com`));
  const untilRefused = (fn) => {
    for (let i = 0; i < 40; i++) {
      if (status(() => fn(i % 2 ? 'view' : 'edit')) === 429) return i;
    }
    return null;
  };
  const halsPlan = store.createProject(hal.id, { name: 'Hal', next: 'Go' });
  const ivysPlan = store.createProject(ivy.id, { name: 'Ivy', next: 'Go' });
  sharing.shareProject(hal.id, halsPlan.id, { email: 'kai@example.com' });
  sharing.shareProject(ivy.id, ivysPlan.id, { email: 'nadie-mas@example.com' });
  const rowOf = (owner, plan) => sharing.sharesOf(owner.id, plan.id).shares[0].user.id;
  const withAccount = untilRefused((permission) => sharing.setSharePermission(hal.id, halsPlan.id, rowOf(hal, halsPlan), permission));
  const withNone = untilRefused((permission) => sharing.setSharePermission(ivy.id, ivysPlan.id, rowOf(ivy, ivysPlan), permission));
  assert.ok(withAccount != null && withAccount === withNone, `${withAccount} and ${withNone}`);

  // By id: Kai offered Lia something, so she may pick him; while he hasn't answered, each change tells him.
  sharing.shareProject(kai.id, store.createProject(kai.id, { name: 'Kai', next: 'Go' }).id, { email: 'lia@example.com' });
  const liasPlan = store.createProject(lia.id, { name: 'Lia', next: 'Go' });
  sharing.shareProject(lia.id, liasPlan.id, { user_id: kai.id, permission: 'view' });
  assert.ok(untilRefused((permission) => sharing.setSharePermission(lia.id, liasPlan.id, kai.id, permission)) != null);
  sharing.acceptProject(kai.id, liasPlan.id);
  assert.equal(status(() => sharing.setSharePermission(lia.id, liasPlan.id, kai.id, 'edit')), 200, 'once he accepted, freely');
});

test('typing an address and then picking someone by name shows the same, whoever the address is', () => {
  const answers = [];
  for (const address of ['gus@example.com', 'other@example.com']) {
    const owner = person(`own${answers.length}`, `own${answers.length}@example.com`);
    const gus = get('SELECT * FROM users WHERE email = ?', 'gus@example.com') ?? person('gus', 'gus@example.com');
    // The owner knows Gus by name: they accepted a project of his.
    const his = store.createProject(gus.id, { name: `His ${answers.length}`, next: 'Go' });
    sharing.shareProject(gus.id, his.id, { email: owner.email, permission: 'view' });
    sharing.acceptProject(owner.id, his.id);
    const plan = store.createProject(owner.id, { name: 'Plan', next: 'Begin' });
    sharing.shareProject(owner.id, plan.id, { email: address, permission: 'view' });
    const picked = sharing.shareProject(owner.id, plan.id, { user_id: gus.id, permission: 'edit' });
    answers.push({
      owner, plan, gus, invited: picked.invited, user: picked.share?.user,
      // Sorted: both offers can fall in the same millisecond, and then their order is not the date's.
      list: sharing.sharesOf(owner.id, plan.id).shares.map((s) => [s.user.id > 0 ? s.user.name : 'address', s.accepted]).sort(),
    });
  }
  const [his, other] = answers;
  for (const a of answers) {
    assert.deepEqual([a.invited, a.user, a.list], [true, { id: a.gus.id, name: 'Gus' }, [['Gus', false], ['address', false]].sort()]);
  }
  // Gus accepts: his row by name; the address typed still waits, and taking it back leaves him in.
  sharing.acceptProject(his.gus.id, his.plan.id);
  const rows = sharing.sharesOf(his.owner.id, his.plan.id).shares;
  assert.deepEqual(rows.map((s) => [s.user.name, s.accepted]), [['Gus', true], ['gus@example.com', false]]);
  sharing.removeShare(his.owner.id, his.plan.id, rows[1].user.id);
  assert.equal(store.projectDetail(his.gus.id, his.plan.id).role, 'edit');
  assert.equal(store.listProjects(his.owner.id).find((p) => p.id === his.plan.id).shared, 1);
  assert.equal(store.listProjects(other.owner.id).find((p) => p.id === other.plan.id).shared, 2, 'Gus by name and the address');
});

test('the migration tells offers picked by id from those waiting under an address', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MIGRATIONS } = await import('../server/migrations.js');
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
    CREATE TABLE next_project_shares (project_id INTEGER, user_id INTEGER, permission TEXT, accepted INTEGER, PRIMARY KEY (project_id, user_id));
    CREATE TABLE next_address_offers (id INTEGER PRIMARY KEY, project_id INTEGER, email TEXT COLLATE NOCASE);
    INSERT INTO users VALUES (1, 'a@example.com'), (2, 'b@example.com'), (3, 'c@example.com');
    INSERT INTO next_project_shares VALUES (10, 1, 'view', 0), (10, 2, 'view', 0), (10, 3, 'view', 1);
    INSERT INTO next_address_offers (project_id, email) VALUES (10, 'A@example.com');`);
  const d = {
    exec: (sql) => raw.exec(sql),
    run: (sql, ...params) => raw.prepare(sql).run(...params),
    columnsOf: (table) => raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name),
  };
  MIGRATIONS.find((m) => m.name === 'share-by-id').up(d);
  assert.deepEqual(raw.prepare('SELECT user_id, by_id FROM next_project_shares ORDER BY user_id').all().map((r) => [r.user_id, r.by_id]),
    [[1, 0], [2, 1], [3, 0]], 'behind its address, picked, accepted');
});

test('deleting a project tells whoever was only invited to it, with no project named, so their card goes', () => {
  const [mia, ned] = ['mia', 'ned'].map((name) => person(name, `${name}@example.com`));
  const plan = store.createProject(mia.id, { name: 'Plan', next: 'Start' });
  sharing.shareProject(mia.id, plan.id, { email: 'ned@example.com', permission: 'view' });
  const published = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => {
    published.push(event);
    return publish(event);
  };
  try {
    store.deleteProject(mia.id, plan.id);
  } finally {
    suite.live.publish = publish;
  }
  const toNed = published.filter((event) => event.audience.includes(ned.id));
  assert.equal(toNed.length, 1);
  assert.deepEqual(toNed[0].audience, [ned.id], 'to them alone');
  assert.equal(toNed[0].data.project_id, null, 'no project named: their invitations are asked for again');
});

test('Settings › Sharing has each project one shares with who has it, and what is shared with one, answered or not', () => {
  const plan = store.createProject(carl.id, { name: 'Plan', doneTitle: 'Start', done: 'Started.', next: 'Go on' });
  sharing.shareProject(carl.id, plan.id, { email: 'ana@example.com', permission: 'edit' });
  sharing.shareProject(carl.id, plan.id, { email: 'nobody@example.com', permission: 'view' });
  const mine = sharing.sharingOverview(carl.id).mine.find((p) => p.id === plan.id);
  assert.equal(mine.kind, 'project');
  assert.equal(mine.name, 'Plan');
  assert.equal(mine.people.length, 2, 'Ana, and the address without an account');
  assert.ok(mine.people.every((person) => person.accepted === false));
  assert.ok(mine.people.some((person) => person.user.name === 'nobody@example.com' && person.permission === 'view'));
  const offered = sharing.sharingOverview(ana.id).with_me.find((p) => p.id === plan.id);
  assert.equal(offered.owner.name, 'Carl');
  assert.equal(offered.permission, 'edit');
  assert.equal(offered.accepted, false);
  sharing.acceptProject(ana.id, plan.id);
  assert.equal(sharing.sharingOverview(ana.id).with_me.find((p) => p.id === plan.id).accepted, true);
  assert.equal(sharing.sharingOverview(ana.id).mine.some((p) => p.id === plan.id), false, 'not hers to share');
});
