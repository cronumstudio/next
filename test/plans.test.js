/**
 * The suite's catalog of plans (PLANS=cronum-work), on an install of its own: the caps Free puts
 * on projects and on the assistant's calls, what the assistant reads at them, the history read
 * further back, the sweep of what is older than the retention, and the usage Cronum Work's /admin
 * reads (createModule().usage). Moved out of the smoke test (section 10c), checks unchanged.
 */
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../server/suite/crypto.js';
import { createHarness, startApp, client, rpc } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('The suite’s plans (cronum-work)', async (t) => {
  const { check, assertPassed } = createHarness();
  // The folder is the test's, not the server's: the sweep below runs on it once the server is gone.
  const cwDir = mkdtempSync(path.join(os.tmpdir(), 'next-cronum-work-'));
  const env = { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work' };
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), { env, dataDir: cwDir });
  const cwEnv = { ...process.env, ...env, DATA_DIR: cwDir };
  const CW = app.base;
  let cwDb = null;
  t.after(async () => {
    cwDb?.close();
    await app.stop();
    rmSync(cwDir, { recursive: true, force: true, maxRetries: 5 });
  });
  check('Starts with PLANS=cronum-work', !app.down, `${app.down}\n${app.log}`);
  assertPassed('The server did not start');

  cwDb = new DatabaseSync(path.join(cwDir, 'next.db'));
  const annId = Number(cwDb.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('ann', 'Ann', ?)")
    .run(hashPassword('ann12345')).lastInsertRowid);
  const ann = client(CW, { cookieName: 'next_sid' });
  await ann('POST', '/api/auth/login', { username: 'ann', password: 'ann12345' });
  const entitled = await ann('GET', '/api/me/entitlements');
  const f = entitled.data?.features || {};
  check('Free, from the suite’s catalog: 10 active projects, 90 days, 100 calls a day',
    entitled.data?.plan?.id === 'free' && f['projects.max'] === 10 && f['retention.days'] === 90
    && f['mcp.calls_per_day'] === 100 && f.mcp === true
    && entitled.data.plans.map((x) => x.id).join() === 'free,pro,team', JSON.stringify(entitled.data));

  const ids = [];
  for (let i = 1; i <= 10; i++) ids.push((await ann('POST', '/api/projects', { name: `Project ${i}`, next: 'Start it' })).data?.id);
  const eleventh = await ann('POST', '/api/projects', { name: 'Project 11' });
  check('The eleventh active project is refused with plan_limit',
    ids.every(Boolean) && eleventh.status === 402 && eleventh.data.error === 'plan_limit'
    && eleventh.data.limit === 10 && eleventh.data.current === 10, JSON.stringify(eleventh.data));
  await ann('PATCH', `/api/projects/${ids[1]}`, { status: 'paused' });
  check('A paused project still counts', (await ann('POST', '/api/projects', { name: 'Project 11' })).status === 402);
  const closed = await ann('PATCH', `/api/projects/${ids[0]}`, { status: 'closed' });
  const room = await ann('POST', '/api/projects', { name: 'Project 11', next: 'Start it' });
  check('Closing one makes room, and the closing date is kept',
    closed.status === 200 && room.status === 201
    && cwDb.prepare('SELECT closed_at FROM next_projects WHERE id = ?').get(ids[0]).closed_at, JSON.stringify(room.data));
  const reopened = await ann('PATCH', `/api/projects/${ids[0]}`, { status: 'active' });
  const logged = await ann('POST', `/api/projects/${ids[0]}/entries`, { done: 'More', next: 'Go on' });
  check('Bringing a closed project back needs room too: by its status or by logging on it',
    reopened.status === 402 && logged.status === 402 && reopened.data.error === 'plan_limit'
    && cwDb.prepare('SELECT status FROM next_projects WHERE id = ?').get(ids[0]).status === 'closed', JSON.stringify(logged.data));

  // The public page (public-page.js): free; embedded in another site, Pro's. As the catalog says it.
  check('The catalog: public pages on Free, embedding them off', f.publish === true && f.embed === false, JSON.stringify(f));
  const opened = await ann('POST', `/api/projects/${ids[3]}/public`, {});
  const annPage = `/api/public/${new URL(opened.data?.url || 'http://x/').searchParams.get('p')}`;
  const shown = await ann('GET', annPage);
  const framed = await ann('GET', `${annPage}?embed=1`);
  check('On Free the public page shows, but not embedded (embed is Pro’s)',
    opened.status === 200 && opened.data?.embed === false && shown.status === 200 && shown.data.project
    && framed.status === 403 && framed.data?.error === 'embed_not_allowed', JSON.stringify([opened.data, framed.status, framed.data]));
  // Someone else on Pro, so Ann's plan (and the sweep below, which counts from when Pro ended) stays as it is.
  const cidId = Number(cwDb.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('cid', 'Cid', ?)")
    .run(hashPassword('cid12345')).lastInsertRowid);
  const cid = client(CW, { cookieName: 'next_sid' });
  await cid('POST', '/api/auth/login', { username: 'cid', password: 'cid12345' });
  const admin = client(CW, { cookieName: 'next_sid' });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const granted = await admin('POST', '/api/admin/grants', { subject_id: cidId, plan: 'pro' });
  const cidProject = (await cid('POST', '/api/projects', { name: 'Cid’s', next: 'Start it' })).data?.id;
  const asPro = await cid('POST', `/api/projects/${cidProject}/public`, {});
  const framedPro = await cid('GET', `/api/public/${new URL(asPro.data?.url || 'http://x/').searchParams.get('p')}?embed=1`);
  const proFeatures = (await cid('GET', '/api/me/entitlements')).data?.features || {};
  check('…on Pro it shows embedded too', granted.status === 201 && asPro.data?.embed === true
    && proFeatures.publish === true && proFeatures.embed === true
    && framedPro.status === 200 && framedPro.data?.project?.name === 'Cid’s', JSON.stringify([asPro.data, framedPro.status]));

  const annToken = (await ann('POST', '/api/me/tokens', { name: 'Claude' })).data?.token;
  const tool = async (name, args = {}) => (await rpc(CW, annToken, 'tools/call', { name, arguments: args }, { id: 1 })).json?.result;
  const full = await tool('log_progress', { project: 'A new one', done_title: 'Started', done: 'Started', next: 'Go on' });
  check('The assistant reads what to do at the cap, not a bare code',
    full?.isError === true && /Free plan allows 10 active projects/.test(full.content[0].text)
    && /set_status/.test(full.content[0].text), JSON.stringify(full));

  for (let i = 0; i < 12; i++) await ann('POST', `/api/projects/${ids[2]}/entries`, { done: `Step ${i}`, next: `After ${i}` });
  const page = await tool('project_history', { project: 'Project 3', limit: 5, offset: 10 });
  check('The history reads further back with offset',
    /13 entries, numbers 11 to 13/.test(page?.content[0].text) && !/Older entries/.test(page.content[0].text)
    && /Older entries: call again with offset 5/.test((await tool('project_history', { project: 'Project 3', limit: 5 })).content[0].text),
    page?.content[0].text);

  const today = new Date().toISOString().slice(0, 10);
  cwDb.prepare(`INSERT INTO entitlement_usage (user_id, feature, day, used) VALUES (?, 'mcp.calls_per_day', ?, 100)
    ON CONFLICT (user_id, feature, day) DO UPDATE SET used = 100`).run(annId, today);
  const spent = await tool('list_projects');
  check('Past the calls of the day, a sentence the assistant can pass on',
    spent?.isError === true && /the Free plan includes 100 calls a day from an assistant to Next/.test(spent.content[0].text)
    && /The Pro plan includes 1,000 a day/.test(spent.content[0].text), JSON.stringify(spent));
  cwDb.prepare('DELETE FROM entitlement_usage').run();

  // The sweep, run apart on the stopped install, on what is older than 90 days.
  // stop() waits until the process is gone (it used to be a kill and 300 ms), and leaves the folder.
  await app.stop();
  const old = new Date(Date.now() - 100 * 86400000).toISOString();
  const older = new Date(Date.now() - 120 * 86400000).toISOString();
  cwDb.prepare('UPDATE next_projects SET closed_at = ? WHERE id = ?').run(old, ids[0]);
  // Project 4: an old checkpoint, old fork points, and branches closed long ago and lately.
  const p4 = ids[3];
  const main4 = cwDb.prepare('SELECT id FROM branches WHERE project_id = ? AND is_main = 1').get(p4).id;
  const add = (branch, date) => Number(cwDb.prepare(`INSERT INTO entries (project_id, branch_id, date, done, next, created_at)
    VALUES (?, ?, ?, 'done', 'next', ?)`).run(p4, branch, date, date).lastInsertRowid);
  const lately = new Date(Date.now() - 30 * 86400000).toISOString();
  const plain = add(main4, older);
  // An open branch comes from it: a node.
  const forkPoint = add(main4, older);
  // Only branches the sweep takes come from it: once they go, it is an old checkpoint like any other.
  const lonelyFork = add(main4, older);
  let made = 0;
  const branch = (status, at, fork, parent = main4) => Number(cwDb.prepare(`INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, closed_at, created_at)
    VALUES (?, ?, 0, ?, ?, ?, ?, ?)`).run(p4, `b${++made}-${status}`, status, parent, fork, at, older).lastInsertRowid);
  const keptOpen = branch('open', null, forkPoint);
  add(keptOpen, older);
  const abandoned = branch('abandoned', old, lonelyFork);
  const abandonedTip = add(abandoned, older);
  const done = branch('done', old, lonelyFork);
  const doneEarlier = add(done, older);
  const doneTip = add(done, old);
  // A chain of closed ones: the one that came from the done branch goes first, then that one.
  const chained = branch('done', old, doneEarlier, done);
  const chainedTip = add(chained, old);
  // A done branch an open one comes from stays as long as that one does, with the step it forks at.
  const holding = branch('done', old, forkPoint);
  const holdingFork = add(holding, older);
  const holdingTip = add(holding, old);
  const openChild = branch('open', null, holdingFork, holding);
  add(openChild, older);
  // Done 30 days ago: not yet.
  const recent = branch('done', lately, forkPoint);
  const recentTip = add(recent, lately);
  const tip = add(main4, new Date().toISOString());
  const swept = spawnSync(process.execPath, ['--input-type=module', '-e',
    "const { sweep } = await import('./server/store.js'); console.log(JSON.stringify(sweep()));"],
  { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
  const removed = JSON.parse(swept.stdout.trim().split('\n').pop() || '{}');
  const exists = (table, id) => Boolean(cwDb.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
  // On Free, what was closed 90 days ago goes, projects and branches.
  check('The sweep takes the project closed 100 days ago, and the branches done or abandoned then, with their steps',
    removed.projects === 1 && removed.branches === 3 && !exists('next_projects', ids[0])
    && !exists('branches', abandoned) && !exists('branches', done) && !exists('branches', chained)
    && !exists('entries', abandonedTip) && !exists('entries', doneEarlier) && !exists('entries', doneTip)
    && !exists('entries', chainedTip), swept.stdout + swept.stderr);
  check('…but not one an open branch comes from, nor one done 30 days ago, nor the open ones',
    exists('branches', holding) && exists('entries', holdingFork) && exists('entries', holdingTip)
    && exists('branches', openChild) && exists('branches', recent) && exists('entries', recentTip)
    && exists('branches', keptOpen), JSON.stringify(removed));
  check('…and the old checkpoints that are no node, the fork point of what it took among them',
    !exists('entries', plain) && !exists('entries', lonelyFork) && exists('entries', forkPoint) && exists('entries', tip)
    && cwDb.prepare('SELECT COUNT(*) AS n FROM entries WHERE branch_id = ?').get(keptOpen).n === 1, JSON.stringify(removed));
  // A branch closed some other way than its own write, with no date: it starts counting now.
  const undated = branch('done', null, forkPoint);
  add(undated, older);
  spawnSync(process.execPath, ['--input-type=module', '-e', "const { sweep } = await import('./server/store.js'); sweep();"],
    { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
  check('A branch closed without its date gets one at the sweep, and stays',
    Boolean(cwDb.prepare('SELECT closed_at FROM branches WHERE id = ?').get(undated)?.closed_at));
  cwDb.prepare("UPDATE next_projects SET status = 'closed', closed_at = NULL WHERE id = ?").run(ids[4]);
  spawnSync(process.execPath, ['--input-type=module', '-e', "const { sweep } = await import('./server/store.js'); sweep();"],
    { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
  check('A project closed without its date gets one at the sweep, and stays',
    Boolean(cwDb.prepare('SELECT closed_at FROM next_projects WHERE id = ?').get(ids[4])?.closed_at));
  check('…and leaves alone what isn’t old',
    exists('next_projects', ids[4]) && cwDb.prepare("SELECT COUNT(*) AS n FROM entries WHERE project_id = ?").get(ids[2]).n === 13);

  // The Usage of /admin in Cronum Work (createModule().usage): what Ann has, read as the host reads it.
  const adminId = cwDb.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  const usage = spawnSync(process.execPath, ['--input-type=module', '-e',
    "const { createModule } = await import('./server/module.js'); const { activeProjectsOf } = await import('./server/store.js'); "
    + `const m = createModule(); console.log(JSON.stringify({ ann: m.usage(${annId}), cap: activeProjectsOf(${annId}), `
    + `admin: m.usage(${adminId}), unknown: m.usage(999999), bad: m.usage(undefined) }));`],
  { cwd: ROOT, env: { ...cwEnv, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
  const used = (() => { try { return JSON.parse(usage.stdout.trim().split('\n').pop()); } catch { return {}; } })();
  const annRows = cwDb.prepare(`SELECT e.done, e.done_title, e.created_at FROM entries e
    JOIN next_projects p ON p.id = e.project_id WHERE p.owner_id = ?`).all(annId);
  const steps = annRows.filter((e) => e.done.trim() || e.done_title.trim()).length;
  const counted = Object.fromEntries((used.ann?.counts || []).map((c) => [c.id, c]));
  check('Usage counts the projects the cap counts, with the feature it meets',
    counted.projects?.count === used.cap && counted.projects.feature === 'projects.max'
    && cwDb.prepare("SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ? AND status <> 'closed'").get(annId).n === used.cap
    && used.cap === 9,
    usage.stdout + usage.stderr);
  check('…and the steps taken in all of one’s projects, not the entries a branch opens with',
    counted.entries?.count === steps && steps > 12 && steps < annRows.length && !('feature' in counted.entries)
    && Object.keys(counted).join() === 'projects,entries', JSON.stringify(used.ann));
  const latest = [
    ...annRows.map((e) => e.created_at),
    ...cwDb.prepare('SELECT created_at, closed_at FROM next_projects WHERE owner_id = ?').all(annId).flatMap((p) => [p.created_at, p.closed_at]),
    ...cwDb.prepare('SELECT b.closed_at FROM branches b JOIN next_projects p ON p.id = b.project_id WHERE p.owner_id = ?').all(annId).map((b) => b.closed_at),
  ].filter(Boolean).sort().pop();
  check('…and when they last wrote something, as an ISO date', used.ann?.active_at === latest && /Z$/.test(latest), used.ann?.active_at);
  const nothing = (u) => u?.active_at === null && u.counts.map((c) => `${c.id}:${c.count}`).join() === 'projects:0,entries:0';
  check('Someone with nothing in Next, or nobody, has zeros, without an error',
    nothing(used.admin) && nothing(used.unknown) && nothing(used.bad), JSON.stringify(used));
  assertPassed(`checks failed; the server's log:\n${app.log}\n`);
});
