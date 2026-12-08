/**
 * End-to-end smoke test, no framework.
 * Starts a real server on a temporary database and deletes it at the end, with the suite's test
 * kit (server/suite/tools/test-kit.mjs): the checks, the clients and the report are its. Sections
 * that start a server of their own live in test/*.test.js (env-example, plans, as-module).
 *
 *   npm test
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../server/suite/crypto.js';
import { SUITE_MIGRATIONS } from '../server/suite/schema.js';
import { appChecks } from '../server/suite/tools/i18n.mjs';
import '../server/suite/tools/web-resolve.mjs';
import { totp, base32Decode } from '../server/suite/two-factor.js';
import { checkConformance } from '../server/suite/tools/conformance.js';
import {
  createHarness, startApp, client as kitClient, mcp as kitMcp, rpc as kitRpc,
  NotStarted, sleep,
} from '../server/suite/tools/test-kit.mjs';
import { STANDING_INSTRUCTION } from '../server/mcp-prompts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { check, section, started, fail, finish } = createHarness();

// A port the OS gives out: two runs at once don't collide, and the real install's 3458 is never
// touched. It waits for /health: `down` says why it didn't answer, reported by the try below.
const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
  prefix: 'next-test-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
});
const { base: BASE, dataDir: DATA_DIR } = app;

/* ------------------------------ HTTP clients ------------------------------ */

/** A browser of the test's server, with its session (`.cookie` for requests that aren't JSON). */
const client = () => kitClient(BASE, { cookieName: 'next_sid' });

/** MCP client: calls a tool and returns its text. */
const mcp = (mcpToken) => kitMcp(BASE, mcpToken);

/** Raw JSON-RPC call, for what isn't a tool. */
const rpc = (mcpToken, method, params = {}) => kitRpc(BASE, mcpToken, method, params);

/* ---------------------------------- tests --------------------------------- */

try {
  if (app.down) throw new Error(`The server did not start: ${app.down}.\n${app.log}`);

  /* --- The suite's conformance checks --- */
  // What every app inherits from suite-core (tools/conformance.js), on the fresh install and
  // before anything below changes the admin: headers, health, discovery, MCP, catalogs,
  // sign-in, CSRF and the brake (failed with a made-up user, so the admin still signs in).
  section('0. Conformance with the suite');
  for (const r of await checkConformance({ baseUrl: BASE, username: 'admin', password: 'admin12345' })) {
    if (!r.skipped) check(`Suite: ${r.name}`, r.ok, r.detail);
  }

  const admin = client();

  /* --- Authentication --- */
  section('1. Authentication');

  const badLogin = await admin('POST', '/api/auth/login', { username: 'admin', password: 'wrong' });
  check('Rejects a wrong password', badLogin.status === 401
    && badLogin.data.error === 'bad_credentials', JSON.stringify(badLogin.data));

  const login = await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('The administrator gets in', login.status === 200 && login.data.user.role === 'admin');
  check('The response never carries the password hash',
    login.data.user.password_hash === undefined);
  check('Language starts as automatic, with nothing seen yet', login.data.user.prefs?.lang === 'auto' && login.data.user.prefs?.lang_seen === null);
  check('The account says where it signs in (here: local passwords)', login.data.user.auth_provider === 'local');

  const noSession = await fetch(`${BASE}/api/me/tokens`);
  check('Without a session there is no API access', noSession.status === 401);

  const language = await admin('PATCH', '/api/me', { prefs: { lang: 'de' } });
  check('A language can be chosen', language.data.user?.prefs.lang === 'de');
  const oddLanguage = await admin('PATCH', '/api/me', { prefs: { lang: 'xx' } });
  check('An unknown language is refused with a code (field_invalid, lang), and the choice stays',
    oddLanguage.status === 400 && oddLanguage.data.error === 'field_invalid' && oddLanguage.data.field === 'lang'
    && (await admin('GET', '/api/auth/me')).data.user?.prefs.lang === 'de', JSON.stringify(oddLanguage.data));
  const seen = await admin('PATCH', '/api/me', { prefs: { lang: 'auto', lang_seen: 'fr' } });
  check('The language the browser last used (lang_seen) is stored too, beside the choice',
    seen.data.user?.prefs.lang === 'auto' && seen.data.user?.prefs.lang_seen === 'fr', JSON.stringify(seen.data.user?.prefs));
  const oddSeen = await admin('PATCH', '/api/me', { prefs: { lang_seen: 'xx' } });
  check('…and "xx" is not a language it can be either (field_invalid, lang_seen)',
    oddSeen.status === 400 && oddSeen.data.field === 'lang_seen'
    && (await admin('GET', '/api/auth/me')).data.user?.prefs.lang_seen === 'fr', JSON.stringify(oddSeen.data));
  check('Next keeps no preference of its own: only the shared ones',
    Object.keys(seen.data.user?.prefs || {}).every((k) => ['lang', 'lang_seen', 'tz'].includes(k)), JSON.stringify(seen.data.user?.prefs));
  // The kit's report (i18n.js reportLanguage), as every app of the suite does.
  check('The web app tells the server the language its browser resolved while it follows "auto" (prefs.lang_seen), as every app of the suite does',
    /reportLanguage\(user, language, \{ send: \(body\) => API\.updateProfile\(body\) \}\);/.test(readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8'))
    && /lang_seen/.test(readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'i18n.js'), 'utf8'))
    && /lang_seen/.test(readFileSync(path.join(ROOT, 'server', 'suite', 'prefs.js'), 'utf8')));

  // In Cronum Work the modules share one database, so one users.prefs per person: Tasks, Projects
  // and Notes keep theirs in the same row as Next. Saving Next's own leaves theirs as they are
  // (here put straight into the row), and /api/me still shows only Next's own.
  const rowPrefs = (prefs) => {
    const db = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
    try {
      if (prefs !== undefined) db.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
      return JSON.parse(db.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
    } finally {
      db.close();
    }
  };
  const adminsBefore = rowPrefs();
  rowPrefs({ ...adminsBefore, elsewhere: { x: 1 }, gantt_zoom: 'month' });
  const ownSaved = await admin('PATCH', '/api/me', { prefs: { lang: 'it' } });
  const keptRow = rowPrefs();
  check('Saving a preference keeps the ones other modules keep in the same row (Cronum Work), and applies its own',
    ownSaved.status === 200 && ownSaved.data.user?.prefs.lang === 'it' && keptRow.lang === 'it'
    && keptRow.elsewhere?.x === 1 && keptRow.gantt_zoom === 'month'
    && !('elsewhere' in ownSaved.data.user.prefs) && !('gantt_zoom' in ownSaved.data.user.prefs),
    JSON.stringify([ownSaved.data.user?.prefs, keptRow]));
  rowPrefs(adminsBefore);

  const theme = await admin('PATCH', '/api/me', { theme: 'violet' });
  check('An unknown theme is rejected with a code', theme.status === 400
    && theme.data.error === 'field_invalid' && theme.data.field === 'theme');

  // The password is changed at the suite's route, as the kit's Settings does.
  const wrongPassword = await admin('POST', '/api/me/password', { password: 'new-password-1', current_password: 'no' });
  check('Changing the password requires the current one', wrongPassword.status === 403);

  // Sessions (suite/sessions.js): where someone is signed in, and signing one device out.
  const phone = client();
  await phone('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' },
    { 'User-Agent': 'Test phone' });
  const signedIn = await admin('GET', '/api/me/sessions');
  const other = signedIn.data.find?.((s) => !s.current && s.user_agent === 'Test phone');
  check('Lists where the person is signed in, marking this browser', signedIn.status === 200
    && signedIn.data.filter((s) => s.current).length === 1 && Boolean(other), JSON.stringify(signedIn.data));
  const revoked = await admin('DELETE', `/api/me/sessions/${other?.key}`);
  check('…and signs one device out', revoked.status === 200
    && (await phone('GET', '/api/me/tokens')).status === 401);
  check('A session that is not there is a clean 404',
    (await admin('DELETE', '/api/me/sessions/0000000000000000')).data.error === 'session_not_found');
  const rotated = client();
  await rotated('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const sessionsBefore = (await rotated('GET', '/api/me/sessions')).data.length;
  await rotated('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Signing in again in the same browser replaces its session instead of piling one up',
    (await rotated('GET', '/api/me/sessions')).data.length === sessionsBefore);

  /* --- Brute-force brake --- */
  section('2. Brute-force brake');
  // A non-existent account is attacked: the limit is per account, so the
  // administrator used by the rest of the test is not locked out.
  const attacker = client();
  let blocked = false;
  for (let i = 0; i < 12; i++) {
    const r = await attacker('POST', '/api/auth/login', { username: 'decoy', password: 'no' });
    if (r.status === 429) { blocked = true; break; }
  }
  check('After several failures in a row, attempts are slowed down', blocked);
  const stillIn = await client()('POST', '/api/auth/login',
    { username: 'admin', password: 'admin12345' });
  check('…without blocking other accounts', stillIn.status === 200);

  /* --- Connector tokens --- */
  section('3. MCP connector tokens');
  const token = await admin('POST', '/api/me/tokens', { name: 'Claude' });
  check('Creates a token and shows it once', token.status === 201
    && String(token.data.token).startsWith('mcp_'));
  const tokens = await admin('GET', '/api/me/tokens');
  check('The list never shows the token', tokens.data.length === 1 && !tokens.data[0].token
    && !tokens.data[0].token_hash);
  check('Each token says what it is for, and the old path is gone',
    JSON.stringify(tokens.data[0].scopes) === '["mcp"]' && (await admin('GET', '/api/mcp-tokens')).status === 404);

  /* --- Projects and entries --- */
  section('4. Projects and entries');

  const created = await admin('POST', '/api/projects', {
    name: 'Next PWA', done: 'Server skeleton', next: 'Data model',
  });
  const p1 = created.data;
  check('Creates a project with its first entry', created.status === 201
    && p1.entries.length === 1 && p1.branches.length === 1, JSON.stringify(created.data));
  const main = p1.branches[0];
  check('…and with its main branch, without a name of its own', main.is_main && main.name === null);
  check('The current next step is the one of the latest entry', main.tip?.next === 'Data model');

  const duplicate = await admin('POST', '/api/projects', { name: 'next pwa' });
  check('Two projects with the same name are not allowed', duplicate.status === 409
    && duplicate.data.error === 'project_exists' && duplicate.data.id === p1.id);

  const empty = await admin('POST', `/api/projects/${p1.id}/entries`, { done: ' ', next: '' });
  check('Rejects an empty entry', empty.status === 400 && empty.data.error === 'entry_empty');

  const future = await admin('POST', `/api/projects/${p1.id}/entries`,
    { done: 'x', next: 'y', date: '2999-01-01' });
  check('Rejects an entry dated in the future', future.status === 400
    && future.data.error === 'date_in_future');

  const before = p1.last_activity_at;
  await sleep(15);
  const second = await admin('POST', `/api/projects/${p1.id}/entries`,
    { done: 'Data model', next: 'REST API' });
  check('Logs a step without a branch when there is only one', second.status === 201
    && second.data.entry.branch_id === main.id);
  let d1 = (await admin('GET', `/api/projects/${p1.id}`)).data;
  check('Last activity moves forward with every step', d1.last_activity_at > before);
  check('The next step becomes the one of the new entry', d1.branches[0].tip.next === 'REST API');

  const edited = await admin('PATCH', `/api/entries/${second.data.entry.id}`,
    { next: 'REST API and tests' });
  check('An entry can be corrected', edited.status === 200 && edited.data.next === 'REST API and tests');

  const withDetail = await admin('PATCH', `/api/entries/${second.data.entry.id}`,
    { next_detail: 'Entry and branch endpoints.\nWith a smoke test.' });
  check('The next step takes a detail without touching the title', withDetail.status === 200
    && withDetail.data.next === 'REST API and tests'
    && withDetail.data.next_detail.includes('\nWith a smoke test'));

  const detailOnly = await admin('POST', `/api/projects/${p1.id}/entries`,
    { done: 'x', next: '', next_detail: 'only detail' });
  check('A detail without a title is rejected', detailOnly.status === 400
    && detailOnly.data.error === 'field_required' && detailOnly.data.field === 'next');

  const withSummary = await admin('PATCH', `/api/entries/${second.data.entry.id}`,
    { next_summary: 'Expose entries and branches.\n  Nothing else yet.' });
  check('The next step takes a summary, in a single paragraph, without touching the rest',
    withSummary.status === 200 && withSummary.data.next === 'REST API and tests'
    && withSummary.data.next_summary === 'Expose entries and branches. Nothing else yet.'
    && withSummary.data.next_detail.includes('\nWith a smoke test'), JSON.stringify(withSummary.data));
  const longSummary = await admin('PATCH', `/api/entries/${second.data.entry.id}`,
    { next_summary: 'x'.repeat(301) });
  check('A summary over 300 characters is rejected with a code', longSummary.status === 400
    && longSummary.data.error === 'field_too_long' && longSummary.data.field === 'next_summary'
    && longSummary.data.max === 300);
  const summaryOnly = await admin('POST', `/api/projects/${p1.id}/entries`,
    { done: 'x', next: '', next_summary: 'only a summary' });
  check('A summary without a title is rejected too', summaryOnly.status === 400
    && summaryOnly.data.field === 'next');

  // What was done has its own title, which is what a dot of the line shows.
  const titledStep = await admin('POST', `/api/projects/${p1.id}/entries`,
    { done_title: '  Database   ready ', done: 'Schema and migrations.', next: 'Seed data' });
  check('What was done takes a short title, in one line', titledStep.status === 201
    && titledStep.data.entry.done_title === 'Database ready'
    && titledStep.data.entry.done === 'Schema and migrations.', JSON.stringify(titledStep.data));
  const titleOnly = await admin('POST', `/api/projects/${p1.id}/entries`, { done_title: 'Only a title' });
  check('A title alone is a step', titleOnly.status === 201 && titleOnly.data.entry.done === '');
  const retitled = await admin('PATCH', `/api/entries/${titledStep.data.entry.id}`, { done_title: 'DB ready' });
  check('The title is corrected without touching the rest', retitled.status === 200
    && retitled.data.done_title === 'DB ready' && retitled.data.done === 'Schema and migrations.'
    && retitled.data.next === 'Seed data');
  const longTitle = await admin('POST', `/api/projects/${p1.id}/entries`, { done_title: 'x'.repeat(161) });
  check('A title over 160 characters is rejected with a code', longTitle.status === 400
    && longTitle.data.error === 'field_too_long' && longTitle.data.field === 'done_title');
  await admin('DELETE', `/api/entries/${titleOnly.data.entry.id}`);
  await admin('DELETE', `/api/entries/${titledStep.data.entry.id}`);

  // A project's look: a colour by name and one emoji.
  check('A project starts with neither colour nor icon: the interface picks the colour',
    d1.color === null && d1.icon === null, JSON.stringify({ color: d1.color, icon: d1.icon }));
  let look = await admin('PATCH', `/api/projects/${p1.id}`, { color: 'magenta', icon: '👩‍💻' });
  check('It takes a colour from the palette and an emoji, even one of several code points',
    look.status === 200 && look.data.color === 'magenta' && look.data.icon === '👩‍💻', JSON.stringify(look.data));
  check('…and answers with the project without its history: only its branches’ pending steps',
    look.data.entries?.length <= look.data.branches?.length && look.data.entries_count > look.data.entries.length,
    JSON.stringify(look.data).slice(0, 300));
  look = await admin('PATCH', `/api/projects/${p1.id}`, { color: 'green' });
  check('A colour outside the palette is refused (green, a branch that moves), naming the options', look.status === 400
    && look.data.error === 'field_invalid' && look.data.field === 'color' && look.data.options?.includes('olive'));
  for (const icon of ['ab', '🚀🚀', '7']) {
    look = await admin('PATCH', `/api/projects/${p1.id}`, { icon });
    check(`An icon that is not one emoji is refused (${icon})`, look.status === 400
      && look.data.field === 'icon');
  }
  look = await admin('PATCH', `/api/projects/${p1.id}`, { name: '', color: 'olive' });
  d1 = (await admin('GET', `/api/projects/${p1.id}`)).data;
  check('A change with one wrong value is saved whole or not at all', look.status === 400
    && d1.color === 'magenta' && d1.name === 'Next PWA');
  look = await admin('PATCH', `/api/projects/${p1.id}`, { color: null, icon: '' });
  check('Both go back to none', look.status === 200 && look.data.color === null && look.data.icon === null);

  /* --- Branches --- */
  section('5. Branches');

  // Branch names with accents on purpose: they check the Unicode handling.
  const fork = await admin('POST', `/api/projects/${p1.id}/branches`,
    { name: 'Diseño', next: 'Try colours on mobile' });
  check('Opens a branch from the tip of the main one', fork.status === 201);
  d1 = (await admin('GET', `/api/projects/${p1.id}`)).data;
  const design = d1.branches.find((b) => b.name === 'Diseño');
  check('The branch knows where it comes from', design?.parent_id === main.id
    && design.fork_entry_id === second.data.entry.id);
  check('The main branch keeps its pending step',
    d1.branches.find((b) => b.is_main).tip.next === 'REST API and tests');
  check('The new branch has its own next step', design?.tip.next === 'Try colours on mobile');

  const noBranch = await admin('POST', `/api/projects/${p1.id}/entries`, { done: 'a', next: 'b' });
  check('With several open branches it does not guess: it asks which one', noBranch.status === 400
    && noBranch.data.error === 'branch_required' && noBranch.data.branches.length === 2);

  const onBranch = await admin('POST', `/api/projects/${p1.id}/entries`,
    { branch_id: design.id, done: 'Colours tried', next: 'Choose typography' });
  check('Logs a step on the given branch', onBranch.status === 201
    && onBranch.data.entry.branch_id === design.id);

  const duplicateBranch = await admin('POST', `/api/projects/${p1.id}/branches`,
    { from_branch_id: main.id, name: 'DISEÑO', next: 'z' });
  check('Two open branches with the same name are not allowed', duplicateBranch.status === 409);

  // Branches are not merged: a finished one stays where it ended, done with its last step.
  const lastOnDesign = await admin('POST', `/api/projects/${p1.id}/entries`,
    { branch_id: design.id, done_title: 'Design integrated', done: 'Palette and type are in.', close_branch: true });
  check('A branch’s last step closes it as done, with nothing next', lastOnDesign.status === 201
    && lastOnDesign.data.entry.branch_id === design.id && !lastOnDesign.data.entry.next, JSON.stringify(lastOnDesign.data));
  d1 = (await admin('GET', `/api/projects/${p1.id}`)).data;
  check('The done branch stays, no longer open, and the main branch keeps its pending step',
    d1.branches.find((b) => b.id === design.id).status === 'done'
    && d1.branches.find((b) => b.is_main).tip.next === 'REST API and tests');

  const onDone = await admin('POST', `/api/projects/${p1.id}/entries`,
    { branch_id: design.id, done: 'x', next: 'y' });
  check('Nothing is logged on a done branch', onDone.status === 409
    && onDone.data.error === 'branch_done');
  const lastOnMain = await admin('POST', `/api/projects/${p1.id}/entries`,
    { branch_id: main.id, done: 'x', close_branch: true });
  check('The main branch is not closed with a last step: it ends with the project', lastOnMain.status === 400
    && lastOnMain.data.error === 'cannot_close_main');

  const reopen = await admin('PATCH', `/api/branches/${design.id}`, { status: 'open' });
  check('A done branch can be reopened', reopen.status === 200 && reopen.data.status === 'open');
  const close = await admin('PATCH', `/api/branches/${design.id}`, { status: 'abandoned', note: 'Went with the stock theme.' });
  check('A branch can be abandoned, saying why', close.status === 200 && close.data.status === 'abandoned'
    && close.data.close_note === 'Went with the stock theme.', JSON.stringify(close.data));
  const closeMain = await admin('PATCH', `/api/branches/${main.id}`, { status: 'abandoned' });
  check('The main branch cannot be closed', closeMain.status === 400);

  const shortLived = await admin('POST', `/api/projects/${p1.id}/branches`,
    { name: 'Test', next: 'Explore' });
  await admin('DELETE', `/api/entries/${shortLived.data.entry.id}`);
  d1 = (await admin('GET', `/api/projects/${p1.id}`)).data;
  check('Deleting the only entry of a branch removes it',
    !d1.branches.some((b) => b.id === shortLived.data.branch_id));

  /* --- Statuses, order and filters --- */
  section('6. Statuses, order and filters');

  const p2 = (await admin('POST', '/api/projects',
    { name: 'Shop refurbishment', done: 'Quotes requested', next: 'Compare quotes' })).data;
  let list = (await admin('GET', '/api/projects')).data;
  check('Projects come by last activity', list[0].id === p2.id && list[1].id === p1.id);

  await admin('PATCH', `/api/projects/${p2.id}`, { status: 'paused' });
  list = (await admin('GET', '/api/projects?status=active')).data;
  check('The "active" filter leaves paused ones out', !list.some((p) => p.id === p2.id));
  list = (await admin('GET', '/api/projects?status=paused')).data;
  check('…and the "paused" one shows them', list.length === 1 && list[0].id === p2.id);
  list = (await admin('GET', '/api/projects')).data;
  check('By default the open ones come: active and paused', list.length === 2);

  const reactivate = await admin('POST', `/api/projects/${p2.id}/entries`,
    { done: 'Quotes compared', next: 'Choose a builder' });
  check('Logging a step reactivates a paused project', reactivate.data.reactivated === true);

  for (let i = 0; i < 42; i++) {
    await admin('POST', `/api/projects/${p2.id}/entries`, { done: `Step ${i}`, next: `Step ${i + 1}` });
  }
  list = (await admin('GET', '/api/projects?limit=10')).data;
  const trimmed = list.find((p) => p.id === p2.id);
  check('The list trims entries but counts them all',
    trimmed.entries.length === 10 && trimmed.entries_count === 44);
  check('…in chronological order and with the tip last',
    trimmed.entries.at(-1).id === trimmed.branches[0].tip.id);
  check('Steps taken are counted over all entries too', trimmed.steps_count === 44);
  await admin('POST', `/api/projects/${p2.id}/branches`, { name: 'Permits', next: 'Ask the council' });
  const withFork = (await admin('GET', '/api/projects?limit=10')).data.find((p) => p.id === p2.id);
  check('A branch opened with nothing done is an entry but not a step taken',
    withFork.entries_count === 45 && withFork.steps_count === 44);
  // Left out by the trim, an open branch's tip comes back to the line, and a
  // done one's doesn't: alone, without its steps, it was a loose stub on the
  // board. Both keep it as their tip.
  const p2mainId = withFork.branches.find((b) => b.is_main).id;
  const survey = (await admin('POST', `/api/projects/${p2.id}/branches`,
    { from_branch_id: p2mainId, name: 'Survey', next: 'Measure the plot' })).data;
  await admin('POST', `/api/projects/${p2.id}/entries`, { branch_id: survey.branch_id, done: 'Plot measured', next: 'Draw it' });
  await admin('POST', `/api/projects/${p2.id}/entries`, { branch_id: survey.branch_id, done: 'Survey in', close_branch: true });
  for (let i = 0; i < 11; i++) {
    await admin('POST', `/api/projects/${p2.id}/entries`, { branch_id: p2mainId, done: `Later ${i}`, next: `Later ${i + 1}` });
  }
  const later = (await admin('GET', '/api/projects?limit=10')).data.find((p) => p.id === p2.id);
  const permits = later.branches.find((b) => b.name === 'Permits');
  const surveyed = later.branches.find((b) => b.id === survey.branch_id);
  check('The board brings back an open branch’s tip left out, not a done one’s',
    later.entries.length === 11 && later.entries[0].id === permits.tip.id
    && !later.entries.some((e) => e.branch_id === surveyed.id) && surveyed.status === 'done'
    && surveyed.tip?.done === 'Survey in' && !surveyed.tip.next, JSON.stringify(surveyed));
  // A live notice on the board asks only for the project it names, as the board has it (state.js).
  const one = await admin('GET', `/api/projects/${p2.id}?limit=10`);
  const whole = await admin('GET', `/api/projects/${p2.id}`);
  check('One project as the board has it: the same as in the board’s list, and whole without a limit',
    one.status === 200 && JSON.stringify(one.data) === JSON.stringify(later)
    && whole.data.entries.length === whole.data.entries_count && whole.data.entries_count > 11,
    JSON.stringify(one.data).slice(0, 200));
  check('…with the board’s bounds for the limit',
    (await admin('GET', `/api/projects/${p2.id}?limit=101`)).status === 400
    && (await admin('GET', `/api/projects/${p2.id}?limit=x`)).status === 400);

  const overview = await admin('GET', '/api/overview?days=7');
  check('The overview brings open projects with what is recent',
    overview.status === 200 && overview.data.projects.length === 2
    && overview.data.projects.every((p) => p.entries.length > 0));

  // The sidebar's search (cards.js searchNext): projects by name, branches by their own name, steps
  // by what was done or what comes next, each with the address that opens it.
  const search = async (q) => (await admin('GET', `/api/projects/search?q=${encodeURIComponent(q)}`)).data;
  const byName = await search('REFURB');
  check('The search finds a project by its name, whatever the case',
    byName.projects.length === 1 && byName.projects[0].url === `#/p/${p2.id}` && byName.projects[0].state === 'open'
    && !byName.branches.length, JSON.stringify(byName));
  const byBranch = await search('permit');
  check('…a branch by its own name, with the project it is in and the address of its card',
    byBranch.branches.length === 1 && byBranch.branches[0].title === 'Permits'
    && byBranch.branches[0].where === 'Shop refurbishment' && byBranch.branches[0].url === `#/p/${p2.id}/b/${permits.id}`,
    JSON.stringify(byBranch.branches));
  const pending = await search('the council');
  const done = await search('plot measured');
  const plotted = whole.data.entries.find((e) => e.done === 'Plot measured');
  check('…a step by the next step it proposed, pending, or by what was done, with the entry’s address',
    pending.steps.length === 1 && pending.steps[0].title === 'Ask the council' && pending.steps[0].state === 'open'
    && pending.steps[0].url === `#/p/${p2.id}/s/${permits.tip.id}` && pending.steps[0].where === 'Shop refurbishment › Permits'
    && done.steps.length === 1 && done.steps[0].title === 'Plot measured' && done.steps[0].state === 'done'
    && done.steps[0].url === `#/p/${p2.id}/s/${plotted.id}`, JSON.stringify([pending.steps, done.steps]));
  const nothing = await search('%');
  const blank = await search('  ');
  check('…and nothing for what nobody wrote (LIKE’s wildcards are text) or for an empty query',
    [nothing, blank].every((r) => !r.projects.length && !r.branches.length && !r.steps.length)
    && (await admin('GET', `/api/projects/${p2.id}`)).status === 200);

  /* --- Everyone sees only their own --- */
  section('7. Everyone sees only their own');
  const database = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
  database.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('eva', 'Eva', ?)")
    .run(hashPassword('eva12345'));
  database.close();
  const eva = client();
  await eva('POST', '/api/auth/login', { username: 'eva', password: 'eva12345' });
  check("Another person doesn't see someone else's projects",
    (await eva('GET', '/api/projects?status=all')).data.length === 0);
  check('…nor can open them', (await eva('GET', `/api/projects/${p1.id}`)).status === 404);
  check('…nor log steps in them',
    (await eva('POST', `/api/projects/${p1.id}/entries`, { done: 'x', next: 'y' })).status === 404);
  check('…nor touch their entries',
    (await eva('DELETE', `/api/entries/${second.data.entry.id}`)).status === 404);
  const theirSearch = (await eva('GET', '/api/projects/search?q=e')).data;
  check('…nor find them with the search',
    !theirSearch.projects.length && !theirSearch.branches.length && !theirSearch.steps.length, JSON.stringify(theirSearch));
  check('They can have a project with the same name as another person',
    (await eva('POST', '/api/projects', { name: 'Next PWA' })).status === 201);

  // Finishing a project from its last step: the step is logged and the project closed together.
  const p2main = withFork.branches.find((b) => b.is_main);
  const last = await admin('POST', `/api/projects/${p2.id}/entries`,
    { branch_id: p2main.id, done_title: 'Builder chosen', close_project: true });
  const finished = (await admin('GET', `/api/projects/${p2.id}`)).data;
  const closedAt = (() => {
    const db = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
    try { return db.prepare('SELECT closed_at FROM next_projects WHERE id = ?').get(p2.id).closed_at; } finally { db.close(); }
  })();
  check('A last step closes the project with it, dated for the sweep', last.status === 201 && last.data.reactivated === false
    && finished.status === 'closed' && finished.branches.find((b) => b.is_main).tip.done_title === 'Builder chosen'
    && !finished.branches.find((b) => b.is_main).tip.next && Boolean(closedAt), JSON.stringify({ ...last.data, closedAt }));

  const remove = await admin('DELETE', `/api/projects/${p2.id}`);
  check('A project can be deleted', remove.status === 200
    && (await admin('GET', `/api/projects/${p2.id}`)).status === 404);

  /* --- The sidebar (groups.js) --- */
  section('7a. The sidebar: groups of projects, each person’s own');
  {
    const open = (await admin('GET', '/api/projects?limit=0')).data[0];
    const made = await admin('POST', '/api/project-groups', { name: '  Side   Work ', color: 'blue' });
    check('A group is made with a name and one of the projects’ colours', made.status === 201
      && made.data.name === 'Side Work' && made.data.color === 'blue', JSON.stringify(made.data));
    check('…not with a colour of its own, nor without a name',
      (await admin('POST', '/api/project-groups', { name: 'x', color: '#ff0000' })).status === 400
      && (await admin('POST', '/api/project-groups', { name: '  ' })).status === 400);
    const second = (await admin('POST', '/api/project-groups', { name: 'Home' })).data;
    let nav = (await admin('GET', '/api/project-groups')).data;
    check('The sidebar has the groups in order and every open project, loose until placed',
      nav.groups.map((g) => g.name).join() === 'Side Work,Home'
      && nav.projects.some((p) => p.id === open.id && p.group_id === null && p.open_paths >= 1)
      && nav.projects.every((p) => p.status !== 'closed'), JSON.stringify(nav));
    const placed = await admin('PUT', `/api/projects/${open.id}/place`, { group_id: made.data.id });
    nav = (await admin('GET', '/api/project-groups')).data;
    check('A project goes into a group', placed.status === 200
      && nav.projects.find((p) => p.id === open.id).group_id === made.data.id, JSON.stringify(placed.data));
    check('…not into someone else’s group, nor someone else’s project anywhere; and nobody sees another’s groups',
      (await eva('PUT', `/api/projects/${open.id}/place`, { group_id: null })).status === 404
      && (await eva('PATCH', `/api/project-groups/${made.data.id}`, { name: 'Mine' })).status === 404
      && (await eva('DELETE', `/api/project-groups/${made.data.id}`)).status === 404
      && (await eva('GET', '/api/project-groups')).data.groups.length === 0);
    await admin('POST', '/api/project-groups/order', { ids: [second.id, made.data.id] });
    nav = (await admin('GET', '/api/project-groups')).data;
    check('Groups are put in order', nav.groups.map((g) => g.id).join() === `${second.id},${made.data.id}`);
    const renamed = await admin('PATCH', `/api/project-groups/${second.id}`, { name: 'Cronum', color: null });
    check('A group is renamed and its colour taken away', renamed.status === 200
      && renamed.data.name === 'Cronum' && renamed.data.color === null, JSON.stringify(renamed.data));
    await admin('DELETE', `/api/project-groups/${made.data.id}`);
    nav = (await admin('GET', '/api/project-groups')).data;
    check('Deleting a group leaves its projects loose, and nothing else changes', nav.groups.length === 1
      && nav.projects.find((p) => p.id === open.id)?.group_id === null
      && (await admin('GET', `/api/projects/${open.id}`)).status === 200, JSON.stringify(nav));
  }

  /* --- What the screens learn of accounts (suite/api.js) --- */
  // The admin panel, invitations, a forgotten password and confirming an email by its link are the
  // suite's, with its own tests; here, Next's settings as the screens see them, and an email that
  // its owner can't vouch for.
  section('7d. What the screens learn of accounts');
  {
    const config = (await client()('GET', '/api/auth/config')).data;
    check('The screens learn who may sign up and what the app has on',
      config.signup === 'admin' && config.app?.id === 'next' && config.app.modules?.organizations === false,
      JSON.stringify(config));
    check('…that no mail leaves this server (only its log), and the shortest password',
      config.mail === false && config.password_min === 10, JSON.stringify(config));

    const kimMade = await admin('POST', '/api/admin/users', { username: 'kim', display_name: 'Kim', password: 'kim-secret-1' });
    const kim = client();
    await kim('POST', '/api/auth/login', { username: 'kim', password: 'kim-secret-1' });
    await kim('PATCH', '/api/me', { email: 'kim@example.com' });
    check('Nobody confirms their own email by saying so',
      (await kim('PATCH', '/api/me', { email_verified: true })).data.user?.email_verified === false);
    await admin('DELETE', `/api/admin/users/${kimMade.data.id}`);
  }

  /* --- Two-step verification (suite/two-factor.js) --- */
  // Setting it up, signing in in two steps, recovery codes, the admin turning it off and the consent
  // screen asking for the code are suite-core's (test/two-factor.test.js); here, that Next turns it
  // on, names itself in the authenticator app and its account says so to the interface.
  section('7e. Two-step verification');
  {
    check('The screens learn that people can add a code to their password',
      (await client()('GET', '/api/auth/config')).data.two_factor === true);
    const made = await admin('POST', '/api/admin/users', { username: 'tess', display_name: 'Tess', password: 'tess-secret-1' });
    const tess = client();
    await tess('POST', '/api/auth/login', { username: 'tess', password: 'tess-secret-1' });
    const setup = await tess('POST', '/api/me/two-factor/setup', { password: 'tess-secret-1' });
    check('…named after Next in the authenticator app',
      setup.data.uri?.startsWith('otpauth://totp/Next%3Atess?secret='), JSON.stringify(setup.data));
    const code = totp(base32Decode(setup.data.secret || ''), Math.floor(Date.now() / 30000));
    const enabled = await tess('POST', '/api/me/two-factor/enable', { code });
    check('The account says so to the interface', enabled.data.enabled === true
      && (await tess('GET', '/api/auth/me')).data.user?.two_factor === true, JSON.stringify(enabled.data));
    await admin('DELETE', `/api/admin/users/${made.data.id}`);
  }

  /* --- MCP server --- */
  /* --- Copies of the data (suite/portability.js with server/portable.js) --- */
  section('7f. Copies of the data');
  {
    const out = await fetch(`${BASE}/api/me/export`, { headers: { Cookie: admin.cookie } });
    const zip = Buffer.from(await out.arrayBuffer());
    check('Each person downloads their data as a zip', out.status === 200 && zip.subarray(0, 2).toString() === 'PK');
    const up = await fetch(`${BASE}/api/me/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip', Cookie: eva.cookie }, body: zip,
    });
    const plan = await up.json();
    check('Uploading it says what it would bring', up.status === 200 && plan.copy.tables.next_projects >= 1
      && plan.copy.tables.branches >= 2, JSON.stringify(plan.copy?.tables));
    const applied = await eva('POST', `/api/me/import/${plan.import_id}`, { replace: false });
    check('Importing it brings the projects into the account that imports it', applied.status === 200
      && applied.data.imported.tables.entries === plan.copy.tables.entries, JSON.stringify(applied.data?.imported));
    // Eva already has a project of that name (section 7): the copy is the one with the branches.
    let copy = null;
    for (const p of (await eva('GET', '/api/projects?status=all')).data.filter((x) => x.name === p1.name)) {
      const full = (await eva('GET', `/api/projects/${p.id}`)).data;
      if (full.branches.some((b) => b.name === 'Diseño')) copy = full;
    }
    const copied = copy?.branches.find((b) => b.name === 'Diseño');
    const mainCopy = copy?.branches.find((b) => b.is_main);
    // Compared with the source as it is now: earlier checks closed the branch, reopened it and dropped it.
    const source = (await admin('GET', `/api/projects/${p1.id}`)).data;
    const sourceDesign = source.branches.find((b) => b.name === 'Diseño');
    const sourceMain = source.branches.find((b) => b.is_main);
    check('Branches that point at each other come out whole: where they forked, their state, their steps',
      copied && mainCopy && copied.parent_id === mainCopy.id && copied.fork_entry_id != null
      && copied.status === sourceDesign.status && copied.close_note === sourceDesign.close_note
      && copied.entries_count === sourceDesign.entries_count && copied.tip.next === sourceDesign.tip.next
      && mainCopy.tip.next === sourceMain.tip.next && copied.id !== sourceDesign.id, JSON.stringify(copied));
    check('The whole installation is only the admin’s', (await eva('GET', '/api/admin/export')).status === 403);

    // A copy is a file anyone can write: what it brings stays within what the app accepts.
    // Written straight into the database, as a crafted copy would carry it.
    const person = async (username) => {
      await admin('POST', '/api/admin/users', { username, display_name: username, password: `${username}-secret-1` });
      const who = client();
      await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
      return who;
    };
    const crafter = await person('crafter');
    const into = await person('craftedinto');
    const craftDb = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
    const crafterId = craftDb.prepare("SELECT id FROM users WHERE username = 'crafter'").get().id;
    const now = new Date().toISOString();
    const project = craftDb.prepare(`INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at, color, icon)
      VALUES (?, ?, 'hacked', ?, ?, 'url(x)', ?)`).run(crafterId, `Crafted ${'x'.repeat(5000)}`, now, now, '🚀'.repeat(50)).lastInsertRowid;
    const branch = craftDb.prepare(`INSERT INTO branches (project_id, name, is_main, status, created_at, working_by)
      VALUES (?, NULL, 1, 'open', ?, ?)`).run(project, now, 'w'.repeat(500)).lastInsertRowid;
    craftDb.prepare(`INSERT INTO entries (project_id, branch_id, date, done, next, created_at)
      VALUES (?, ?, ?, ?, 'Go on', ?)`).run(project, branch, now.slice(0, 10), 'd'.repeat(50000), now);
    craftDb.close();
    const craftedZip = Buffer.from(await (await fetch(`${BASE}/api/me/export`, { headers: { Cookie: crafter.cookie } })).arrayBuffer());
    const craftedPlan = await (await fetch(`${BASE}/api/me/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip', Cookie: into.cookie }, body: craftedZip,
    })).json();
    const craftedApplied = await into('POST', `/api/me/import/${craftedPlan.import_id}`, { replace: false });
    const landedDb = new DatabaseSync(path.join(DATA_DIR, 'next.db'), { readOnly: true });
    const landed = landedDb.prepare(`SELECT p.name, p.status, p.color, p.icon, b.working_by, e.done FROM next_projects p
      JOIN users u ON u.id = p.owner_id JOIN branches b ON b.project_id = p.id JOIN entries e ON e.branch_id = b.id
      WHERE u.username = 'craftedinto'`).get();
    landedDb.close();
    check('An imported copy is cut to the app’s limits, and a status or colour that isn’t the app’s is left out',
      craftedApplied.status === 200 && landed?.name.length === 120 && landed.status === 'active' && landed.color === null
      && landed.icon.length === 16 && landed.working_by.length === 60 && landed.done.length === 4000,
      `${craftedApplied.status} ${JSON.stringify(landed)?.slice(0, 160)}`);
  }

  section('8. MCP server');
  const ai = mcp(token.data.token);

  const noToken = await rpc(null, 'tools/list');
  check('No token, no MCP', noToken.status === 401);

  const init = await rpc(token.data.token, 'initialize', { protocolVersion: '2025-06-18' });
  check('It introduces itself with usage instructions', init.json?.result?.serverInfo?.name === 'next'
    && init.json.result.instructions.includes('log_progress'));
  check('…and offers, once and with permission, to remember to use Next',
    init.json?.result?.instructions.includes('setup_next')
    && init.json.result.instructions.includes('At every milestone')
    && init.json.result.capabilities?.prompts);
  // Directories review connectors that steer the model past what the user asked: logging is
  // offered unless the user said otherwise, and only the instruction the user saves says more.
  const ownWords = (init.json?.result?.instructions || '').split(STANDING_INSTRUCTION)[0];
  check('…and logging is offered, unless the user said to log without asking',
    ownWords.includes('offer to log it') && ownWords.includes('if the user said so')
    && !/do not ask|without (asking|waiting)/i.test(ownWords), ownWords);
  // Claude Code cuts the instructions at 2048 characters, without a sign: what
  // comes after is never read.
  const instructions = init.json?.result?.instructions || '';
  check('The instructions fit whole where clients cut them (2048 characters)',
    instructions.length <= 2048 && instructions.trimEnd().endsWith('ask me which one.'),
    String(instructions.length));
  check('…and say how to take a step and when to open a branch',
    instructions.includes('start_step') && instructions.includes('separate line of work'));
  check('…how to tell the user, in two lines, what was closed and who does what comes next',
    instructions.includes('"Closed:"') && instructions.includes('whose it is')
    && instructions.includes('in two lines what was closed and what is next'));
  check('…and to close the branches that are finished',
    instructions.includes('Close what is finished') && instructions.includes('branches that are finished'));

  const prompts = await rpc(token.data.token, 'prompts/list');
  const promptNames = prompts.json?.result?.prompts?.map((p) => p.name).sort().join(',');
  check('Offers the close_session, update_next and setup_next prompts',
    promptNames === 'close_session,setup_next,update_next', promptNames);
  const update = await rpc(token.data.token, 'prompts/get',
    { name: 'update_next', arguments: { project: 'Online shop' } });
  const updateText = update.json?.result?.messages?.[0]?.content?.text || '';
  check('update_next names the project and asks before changing anything',
    updateText.includes('"Online shop"') && updateText.includes('Apply only what I approve'));
  const noProject = await rpc(token.data.token, 'prompts/get', { name: 'update_next' });
  check('…and without a project, it reviews the one being worked on',
    (noProject.json?.result?.messages?.[0]?.content?.text || '').includes('we are working on'));
  const setup = await rpc(token.data.token, 'prompts/get', { name: 'setup_next', arguments: {} });
  check('setup_next carries the instruction to save, after confirming',
    (setup.json?.result?.messages?.[0]?.content?.text || '').includes('only when I confirm'));
  const closing = await rpc(token.data.token, 'prompts/get', { name: 'close_session', arguments: {} });
  const closingText = closing.json?.result?.messages?.[0]?.content?.text || '';
  check('close_session checks the session with session_review and what only the assistant sees',
    closingText.includes('session_review') && closingText.includes('commits not pushed'), closingText);
  check('…shows what it would close and acts on an OK, and ends saying whether it can be archived',
    closingText.includes('Before closing anything') && !closingText.includes('without asking')
    && closingText.includes('do only') && closingText.includes('what I approve')
    && closingText.includes('You can archive this session') && closingText.includes('Not yet:')
    && closingText.includes('that is up to me'), closingText);
  const closingShop = await rpc(token.data.token, 'prompts/get',
    { name: 'close_session', arguments: { project: 'Online shop' } });
  check('…and can keep to one project',
    (closingShop.json?.result?.messages?.[0]?.content?.text || '').includes('"project" "Online shop"'));
  const unknownPrompt = await rpc(token.data.token, 'prompts/get', { name: 'nope' });
  check('An unknown prompt is a JSON-RPC error', unknownPrompt.json?.error?.code === -32602);

  const tools = await rpc(token.data.token, 'tools/list');
  const names = tools.json?.result?.tools?.map((t) => t.name).sort().join(',');
  check('Offers the nine tools, named in English', names
    === 'edit_step,fork_branch,list_projects,log_progress,project_history,session_review,set_status,share_project,start_step', names);
  const longest = Math.max(...(tools.json?.result?.tools || []).map((t) => t.description.length));
  check('No tool description is cut by clients (2048 characters)', longest <= 2048, String(longest));
  {
    // Read from the tool list itself: the suite announces annotations from the version that
    // passes them on, and until then tools/list leaves them out. Importing it opens a database,
    // so it goes in a process of its own, on a folder of its own.
    const listed = spawnSync(process.execPath, ['--input-type=module', '-e',
      "const { TOOLS } = await import('./server/mcp-tools.js'); "
        + 'console.log(JSON.stringify(Object.fromEntries(TOOLS.map((t) => [t.name, t.annotations]))));'],
    { cwd: ROOT, env: { ...process.env, DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'next-hints-')), PORT: '0' },
      encoding: 'utf8', timeout: 30000 });
    let hints = {};
    try { hints = JSON.parse(listed.stdout.trim().split('\n').pop() || '{}'); } catch { /* checked below */ }
    const all = Object.values(hints);
    const others = Object.entries(hints).filter(([n]) => n !== 'share_project').map(([, a]) => a);
    check('Every tool says what it does to the data (annotations), and only sharing leaves Cronum Work',
      all.length === 9 && all.every((a) => a && typeof a.readOnlyHint === 'boolean')
      && others.every((a) => a.openWorldHint === false) && hints.share_project?.openWorldHint === true,
      listed.stdout + listed.stderr);
    check('…reading the board and reviewing the session only read, and only giving access, rewriting a step and setting a status are destructive',
      ['list_projects', 'project_history', 'session_review'].every((n) => hints[n]?.readOnlyHint === true)
      && all.filter((a) => a?.readOnlyHint).length === 3
      && Object.entries(hints).filter(([n]) => !['share_project', 'edit_step', 'set_status'].includes(n))
        .every(([, a]) => a?.readOnlyHint || a?.destructiveHint === false)
      && ['share_project', 'edit_step', 'set_status'].every((n) => hints[n]?.destructiveHint === true),
      JSON.stringify(hints));
    check('…and taking a step, rewriting it or setting a status gives the same result twice (idempotent)',
      hints.start_step?.idempotentHint === true && hints.set_status?.idempotentHint === true
      && hints.edit_step?.idempotentHint === true
      && ['log_progress', 'fork_branch'].every((n) => hints[n]?.idempotentHint === false));
  }
  const logDef = tools.json?.result?.tools?.find((t) => t.name === 'log_progress');
  const params = Object.keys(logDef?.inputSchema?.properties || {}).sort().join(',');
  check('Parameters are in English', params === 'agent,branch,close_branch,detail,done,done_title,group,new,next,project,summary', params);
  check('…and the description explains that "next" is a short title',
    /very short title/i.test(logDef?.inputSchema?.properties?.next?.description || ''));
  check('…and asks for a title of what was done', logDef?.inputSchema?.required?.includes('done_title'));
  check('…and has logging offered, or done when the user asked for it',
    logDef?.description.includes('offer to log it') && !/without asking|permission/.test(logDef.description),
    logDef?.description);

  let titled = await ai('log_progress', { project: 'Titled steps', done_title: 'Repository created',
    done: 'Created the repository with a README.', next: 'Write the first test' });
  check('log_progress saves the title of what was done, and asks for nothing more', !titled.isError
    && !titled.text.includes('done_title'), titled.text);
  titled = await ai('log_progress', { project: 'Titled steps', done: 'Wrote it.', next: 'Make it pass' });
  check('Without it, the step is saved anyway and the answer asks for it next time', !titled.isError
    && titled.text.includes('done_title'), titled.text);
  titled = await ai('log_progress', { project: 'Titled steps', done_title: 'x'.repeat(61), done: 'y', next: 'z' });
  check('A long title of what was done is rejected, explaining how to fix it', titled.isError
    && titled.text.includes('"done_title" must be a very short title'), titled.text);
  titled = await ai('project_history', { project: 'Titled steps' });
  check('project_history shows the title before what was done',
    titled.text.includes('Done: Repository created — Created the repository'), titled.text);

  let r = await ai('log_progress', { project: 'Online shop', done: 'Domain bought', next: 'Choose a platform' });
  check('log_progress creates the project if it does not exist', !r.isError
    && r.text.includes('New project'), r.text);

  r = await ai('log_progress', { project: 'the shop', done: 'Platform chosen', next: 'Set up the catalogue' });
  check('…and recognises an approximate name', !r.isError && r.text.includes('"Online shop"'), r.text);

  r = await ai('log_progress', { project: 'Corner shop', done: 'x', next: 'y' });
  check('With only one word in common it asks instead of assuming',
    r.isError && r.text.includes('Online shop') && r.text.includes('new=true'), r.text);

  r = await ai('log_progress', { project: 'Corner shop', done: 'Premises seen', next: 'Request a licence', new: true });
  check('…and with new=true it creates it', !r.isError && r.text.includes('New project'), r.text);

  // The sidebar's groups (groups.js; section 7a left the admin one, "Cronum"): a project the
  // assistant creates goes into the group named; groups themselves are made in the app.
  r = await ai('log_progress', { project: 'Garden', done_title: 'Seeds bought', done: 'Bought the seeds.',
    next: 'Plant them', group: 'cronum' });
  check('log_progress puts a project it creates into the group named, approximately', !r.isError
    && r.text.includes('in the group "Cronum"'), r.text);
  r = await ai('log_progress', { project: 'Shed', done_title: 'Wood bought', done: 'Bought wood.', next: 'Build it', group: 'Nowhere' });
  const unplaced = await ai('list_projects', {});
  check('…a group that matches none gives the options back, and creates nothing', r.isError
    && r.text.includes('Cronum') && !unplaced.text.includes('Shed'), r.text);
  r = await ai('list_projects', { group: 'Cronum' });
  check('list_projects says each project’s group, and lists one group alone', !r.isError
    && r.text.includes('Garden (#') && r.text.includes('group "Cronum"') && !r.text.includes('Online shop'), r.text);
  r = await ai('log_progress', { project: 'Garden', done_title: 'Planted', done: 'Planted them.', next: 'Water them', group: 'other' });
  check('…and logging on an existing project leaves it where the user keeps it', !r.isError
    && r.text.includes('stays in the group'), r.text);

  r = await ai('log_progress', { project: 'shop', done: 'x', next: 'y' });
  check('When two projects fit equally, it gives the options', r.isError
    && r.text.includes('Online shop') && r.text.includes('Corner shop'), r.text);

  r = await ai('fork_branch', { project: 'online shop', branch: 'Diseño', next: 'Choose colours' });
  check('fork_branch opens a branch and the main one keeps its step', !r.isError
    && r.text.includes('Set up the catalogue'), r.text);
  check('…and says how to hand the new branch to a new session',
    r.text.includes('new session') && r.text.includes('Continue the "Diseño" branch of "Online shop" in Next.'), r.text);

  r = await ai('log_progress', { project: 'online shop', done: 'a', next: 'b' });
  check('With several open branches, log_progress asks which one and shows its pending step', r.isError
    && r.text.includes('main (next: Set up the catalogue)')
    && r.text.includes('Diseño (next: Choose colours)'), r.text);

  r = await ai('log_progress', { project: 'online shop', branch: 'diseno', done: 'Colours chosen', next: 'Logo' });
  check('…and logs on the given branch, even written without the accent', !r.isError
    && r.text.includes('branch Diseño') && r.text.includes('Set up the catalogue'), r.text);
  check('…offering to close the other branches if they are finished: done with their last step, or abandoned',
    r.text.includes('If one of them is finished') && r.text.includes('offer to close it')
    && r.text.includes('close_branch') && r.text.includes('"abandoned"'), r.text);

  r = await ai('log_progress', {
    project: 'online shop', branch: 'main', done: 'Catalogue half done',
    next: 'Finish the catalogue with the missing product photos and review the prices',
  });
  check('A long next-step title is rejected, explaining how to fix it', r.isError
    && r.text.includes('very short title') && r.text.includes('"detail"')
    && r.text.includes('Nothing was saved'), r.text);

  r = await ai('log_progress', { project: 'online shop', branch: 'main', done: 'x', next: '', detail: 'only this' });
  check('A detail without a title is rejected too', r.isError && r.text.includes('Missing "next"'), r.text);

  r = await ai('log_progress', {
    project: 'online shop', branch: 'main', done: 'x', next: 'Set up the catalogue',
    summary: 'A long summary. '.repeat(20),
  });
  check('A summary that is not one or two sentences is rejected, explaining how to fix it',
    r.isError && r.text.includes('"summary" must be one or two sentences')
    && r.text.includes('Nothing was saved'), r.text);

  r = await ai('log_progress', {
    project: 'online shop', branch: 'main', done: 'Catalogue half done',
    next: 'Set up the catalogue', summary: 'Load the products and review their prices.',
    detail: 'Product photos are missing.\nReview prices with VAT.',
  });
  check('With a short title, a summary and a detail it is saved',
    !r.isError && r.text.includes('(with summary and detail)'), r.text);
  check('…and says how to tell the user: closed, next and whose it is, nothing more',
    r.text.includes('"Closed:"') && r.text.includes('"your turn"')
    && r.text.includes('offer to mark it done too'), r.text);

  r = await ai('list_projects');
  check('list_projects shows the summary and says there is a detail',
    r.text.includes('Set up the catalogue — Load the products and review their prices. '
      + '(+ detail in project_history)'), r.text);
  check('list_projects shows the next step of every open branch',
    r.text.includes('main: Set up the catalogue') && r.text.includes('Diseño: Logo'), r.text);
  check('…and that of single-branch projects', r.text.includes('Next: Request a licence'), r.text);
  check('…and ends saying to take a step and to offer to log each milestone',
    r.text.trimEnd().endsWith('At every milestone, offer to log it with log_progress, or log it if the user asked you to.'), r.text);

  // Taking a step, so that no other session or person starts it too.
  r = await ai('start_step', { project: 'online shop', agent: 'Claude Code' });
  check('start_step with several open branches asks which one', r.isError
    && r.text.includes('Diseño'), r.text);
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'Claude Code' });
  check('start_step takes the step and hands over its summary and detail', !r.isError
    && r.text.includes('Step taken on "Online shop", branch main: Set up the catalogue')
    && r.text.includes('Summary: Load the products') && r.text.includes('Detail: Product photos are missing.'), r.text);
  r = await ai('list_projects');
  check('…list_projects says who has it', r.text.includes('Set up the catalogue')
    && r.text.includes('[taken by Claude Code just now]'), r.text);
  let shopBoard = (await admin('GET', '/api/projects')).data.find((p) => p.name === 'Online shop');
  let shopMain = shopBoard?.branches.find((b) => b.is_main);
  check('…and so does the board', shopMain?.working?.by === 'Claude Code'
    && !shopBoard.branches.find((b) => !b.is_main).working, JSON.stringify(shopMain?.working));

  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT' });
  check('Someone else trying to take it is told who has it, and nothing changes', !r.isError
    && r.text.includes('Claude Code has this step') && r.text.includes('take_over: true'), r.text);
  r = await ai('project_history', { project: 'online shop', limit: 1 });
  check('…it stays with the first', r.text.includes('[taken by Claude Code'), r.text);
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', take_over: true });
  check('With take_over it changes hands, saying from whom', !r.isError
    && r.text.includes('It was taken by Claude Code'), r.text);
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', stop: true });
  check('stop frees it without logging anything', !r.isError
    && r.text.includes('Step freed') && r.text.includes('Nothing was logged'), r.text);
  check('…and nobody has it any more', !(await ai('list_projects')).text.includes('[taken by'));

  // A yes/no sent as the word "false" is a no: it used to count as true.
  await ai('start_step', { project: 'online shop', branch: 'main', agent: 'Claude Code' });
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', take_over: 'false' });
  check('take_over: "false" does not take the step from whoever has it', !r.isError
    && r.text.includes('Claude Code has this step') && !r.text.includes('It was taken by'), r.text);
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', stop: 'false' });
  check('stop: "false" does not free the step', !r.text.includes('Step freed')
    && (await ai('list_projects')).text.includes('[taken by Claude Code'), r.text);
  r = await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', take_over: 'true' });
  check('The word "true" still means yes', !r.isError && r.text.includes('It was taken by Claude Code'), r.text);
  await ai('start_step', { project: 'online shop', branch: 'main', agent: 'ChatGPT', stop: true });
  const projectsBefore = (await admin('GET', '/api/projects')).data.length;
  await ai('log_progress', { project: 'Boolean probe', done: 'Started', next: 'Probe it', new: true });
  await ai('log_progress', { project: 'Boolean probe', done: 'Again', next: 'Probe it more', new: 'false' });
  check('new: "false" logs on the project that matches instead of creating another',
    (await admin('GET', '/api/projects')).data.filter((p) => p.name === 'Boolean probe').length === 1
    && (await admin('GET', '/api/projects')).data.length === projectsBefore + 1);
  const probe = (await admin('GET', '/api/projects')).data.find((p) => p.name === 'Boolean probe');
  if (probe) await admin('DELETE', `/api/projects/${probe.id}`);

  await ai('start_step', { project: 'online shop', branch: 'diseño', agent: 'Codex' });
  shopBoard = (await admin('GET', '/api/projects')).data.find((p) => p.name === 'Online shop');
  const designBranch = shopBoard.branches.find((b) => !b.is_main);
  const freed = await admin('DELETE', `/api/branches/${designBranch.id}/working`);
  shopBoard = (await admin('GET', '/api/projects')).data.find((p) => p.name === 'Online shop');
  check('A step left taken is freed from the app', freed.status === 200 && designBranch.working?.by === 'Codex'
    && !shopBoard.branches.find((b) => !b.is_main).working);
  check('…but not from someone else’s account',
    (await eva('DELETE', `/api/branches/${designBranch.id}/working`)).status === 404);

  // The Spanish names of before the move to English are gone: tools/list never announced them.
  r = await ai('historial', { proyecto: 'online shop', limite: 1 });
  check('Old tool names, in Spanish, are no longer understood', r.isError && /Unknown tool/.test(r.text), r.text);

  r = await ai('log_progress', { project: 'online shop', branch: 'diseño', done_title: 'Design ready', done: 'Colours and logo done.', close_branch: true });
  check('log_progress with close_branch logs the branch’s last step and closes it as done', !r.isError
    && r.text.includes('Logged the last step of branch "Diseño" in "Online shop": it is done ✓ — Design ready'), r.text);

  r = await ai('project_history', { project: 'online shop', limit: 3 });
  const blocks = r.text.split('\n• ');
  check('project_history goes from the most recent to the oldest',
    blocks[1]?.includes('Diseño (closes the branch: done ✓)') && blocks[2]?.includes('Catalogue half done')
    && blocks[3]?.includes('Colours chosen'), r.text);
  check('…and says how each closed branch ended', r.text.includes('Closed branches:\n  · Diseño: done ✓ — Design ready'), r.text);
  check('…with the summary and the detail of each step',
    blocks[2]?.includes('Summary: Load the products and review their prices.')
    && blocks[2]?.includes('Detail: Product photos are missing.\n    Review prices with VAT.'), r.text);
  check('…says how many there are and what is pending',
    r.text.includes('6 entries, the 3 most recent') && r.text.includes('Pending now: Set up the catalogue'), r.text);

  r = await ai('project_history', { project: 'online shop', branch: 'Diseño' });
  check('…and one branch can be shown on its own, even when done',
    !r.isError && r.text.includes('opens the branch from "main"') && r.text.includes('· Diseño: done ✓'), r.text);

  r = await ai('set_status', { project: 'corner shop', status: 'paused' });
  check('set_status pauses a project', !r.isError && r.text.includes('paused'), r.text);
  r = await ai('list_projects', { status: 'paused' });
  check('list_projects filters by status', r.text.includes('Corner shop')
    && !r.text.includes('Online shop'), r.text);
  r = await ai('log_progress', { project: 'corner shop', done: 'Licence requested', next: 'Wait' });
  check('Logging on a paused project reactivates it and says so',
    r.text.includes('is active again'), r.text);

  r = await ai('set_status', { project: 'corner shop', status: 'somewhere' });
  check('An unknown status gives the options', r.isError && r.text.includes('paused'), r.text);
  r = await ai('set_status', { project: 'corner shop', status: 'pausado' });
  check('…and statuses are also understood in Spanish', !r.isError && r.text.includes('paused'), r.text);

  r = await ai('fork_branch', { project: 'corner shop', branch: 'Works', next: 'Ask for a quote' });
  r = await ai('set_status', { project: 'corner shop', branch: 'works', status: 'abandoned', note: 'The landlord said no.' });
  check('set_status abandons a branch, saying why', !r.isError && r.text.includes('abandoned ✕ — The landlord said no.'), r.text);
  r = await ai('log_progress', { project: 'corner shop', done: 'Waited', next: 'Open' });
  check('…and with it closed there is a single branch to log on again', !r.isError, r.text);
  r = await ai('set_status', { project: 'corner shop', branch: 'main', status: 'closed' });
  check('The main branch is not closed, and it explains why', r.isError
    && r.text.includes('close the project'), r.text);

  r = await ai('start_step', { project: 'corner shop', agent: 'Codex' });
  check('start_step says how to keep the step while going on, and how to free it',
    r.text.includes('pass agent when you log') && r.text.includes('stop: true'), r.text);
  r = await ai('list_projects');
  check('On a single-branch project, list_projects says who has the step',
    r.text.includes('Next: Open [taken by Codex just now]'), r.text);

  // Whoever goes on working keeps the new step, and each milestone is news.
  const cornerDb = () => new DatabaseSync(path.join(DATA_DIR, 'next.db'));
  const backdate = (hours) => {
    const db = cornerDb();
    db.prepare("UPDATE branches SET working_since = ? WHERE working_by = 'Codex'")
      .run(new Date(Date.now() - hours * 3600 * 1000).toISOString());
    db.close();
  };
  backdate(3);
  r = await ai('log_progress', { project: 'corner shop', done: 'Opened', next: 'Hire staff', agent: 'Codex' });
  check('Logging with agent keeps the new step taken, and says so', !r.isError
    && r.text.includes('It stays taken by Codex.'), r.text);
  check('…renewing it: the milestone is the latest news',
    (await ai('list_projects')).text.includes('Next: Hire staff [taken by Codex just now]'));
  r = await ai('log_progress', { project: 'corner shop', done: 'Staff hired', next: 'Celebrate' });
  check('Logging without agent frees it, and says how to keep it next time', !r.isError
    && r.text.includes('The step is free for others') && r.text.includes('call start_step now')
    && !(await ai('list_projects')).text.includes('[taken by Codex'), r.text);

  // A session that ends without logging or freeing: the step goes quiet, it doesn't vanish.
  await ai('start_step', { project: 'corner shop', agent: 'Codex' });
  backdate(9);
  r = await ai('list_projects');
  check('After a working day without news, the step shows as quiet, not gone',
    r.text.includes('[taken by Codex 9 h ago, no news since]'), r.text);
  const cornerBoard = (await admin('GET', '/api/projects')).data.find((p) => p.name === 'Corner shop');
  check('…on the board too', cornerBoard?.branches.find((b) => b.is_main)?.working?.quiet === true,
    JSON.stringify(cornerBoard?.branches.find((b) => b.is_main)?.working));
  r = await ai('start_step', { project: 'corner shop', agent: 'Claude Code' });
  check('A quiet step is taken without asking, saying from whom, to tell the user', !r.isError
    && r.text.includes('Step taken') && r.text.includes('It was taken by Codex 9 h ago and gave no news since')
    && r.text.includes('Tell the user'), r.text);
  await ai('start_step', { project: 'corner shop', agent: 'Claude Code', stop: true });

  r = await ai('fork_branch', { project: 'corner shop', branch: 'Party', next: 'Book a place', agent: 'Claude Code' });
  check('Opening a branch with agent takes it, with no hand-over to a new session', !r.isError
    && r.text.includes('"Party" is taken by Claude Code') && !r.text.includes('new session'), r.text);
  r = await ai('log_progress', { project: 'corner shop', branch: 'party', done_title: 'Place booked', done: 'Booked the hall.', close_branch: true, agent: 'Claude Code' });
  check('Closing a branch with its last step frees it, agent or not, and says how to tell the user', !r.isError
    && !r.text.includes('It stays taken') && r.text.includes('"Closed:"')
    && !(await ai('list_projects')).text.includes('[taken by Claude Code'), r.text);
  await ai('start_step', { project: 'corner shop', agent: 'Claude Code', stop: true });

  // Closing a session: what it leaves open, so that no step stays taken nor half logged.
  await ai('start_step', { project: 'online shop', agent: 'Claude Code' });
  await ai('start_step', { project: 'corner shop', agent: 'Codex' });
  r = await ai('session_review', { agent: 'claude code' });
  const [takenPart = '', touchedPart = ''] = r.text.split('Branches touched in this time:');
  check('session_review lists the steps the assistant has taken, not those of others', !r.isError
    && takenPart.includes('Online shop, branch main: Set up the catalogue [taken by Claude Code just now]')
    && !takenPart.includes('Corner shop'), r.text);
  check('…every branch touched lately, with what was logged and how it stands now',
    touchedPart.includes('Online shop, branch Diseño (opened in this time) — logged "Colours chosen", "Design ready" — done ✓ — Design ready')
    && touchedPart.includes('Corner shop, branch Works (opened in this time) — abandoned ✕ — The landlord said no.')
    && touchedPart.includes('Corner shop, branch Party (opened in this time) — logged "Place booked" — done ✓ — Place booked')
    && touchedPart.includes('Corner shop, branch main — logged 5 steps, the latest "Waited", "Opened", "Staff hired"')
    && touchedPart.includes('[taken by Codex just now]'), r.text);
  check('…and how to leave nothing taken, touching only this conversation’s steps',
    r.text.includes('start_step with stop: true') && r.text.includes('only the steps you took in this conversation')
    && r.text.includes('the session can be archived'), r.text);
  r = await ai('session_review', {});
  check('Without agent, every taken step is listed',
    r.text.split('Branches touched')[0].includes('Online shop') && r.text.split('Branches touched')[0].includes('Corner shop'), r.text);
  await ai('start_step', { project: 'online shop', agent: 'Claude Code', stop: true });
  await ai('start_step', { project: 'corner shop', agent: 'Codex', stop: true });
  r = await ai('session_review', { agent: 'Claude Code', project: 'titled' });
  check('With nothing taken it says so, and keeps to one project when asked', !r.isError
    && r.text.includes('No step is taken by Claude Code.') && !r.text.includes('only the steps you took')
    && r.text.includes('Titled steps, branch main') && !r.text.includes('Online shop'), r.text);
  const aged = cornerDb();
  aged.prepare("UPDATE entries SET created_at = ? WHERE project_id = (SELECT id FROM next_projects WHERE name = 'Titled steps')")
    .run(new Date(Date.now() - 30 * 3600 * 1000).toISOString());
  aged.prepare("UPDATE branches SET created_at = ? WHERE project_id = (SELECT id FROM next_projects WHERE name = 'Titled steps')")
    .run(new Date(Date.now() - 30 * 3600 * 1000).toISOString());
  aged.close();
  r = await ai('session_review', { project: 'titled', hours: 12 });
  check('What was logged before the session is left out', r.text.includes('Nothing was logged, opened or closed'), r.text);
  r = await ai('session_review', { project: 'titled', hours: 48 });
  check('…and comes back by looking further back', r.text.includes('Titled steps, branch main — logged "Repository created"'), r.text);

  // Writing on the wrong project changes a step nobody touched: the tools that
  // write only take a clear match, and ask about everything else.
  await admin('POST', '/api/admin/users', { username: 'ines', display_name: 'Inés', password: 'ines-secret-1' });
  const ines = client();
  await ines('POST', '/api/auth/login', { username: 'ines', password: 'ines-secret-1' });
  const inesAi = mcp((await ines('POST', '/api/me/tokens', { name: 'Claude' })).data.token);
  // Made from the app, where "Cafe" and "Café" can both exist (the assistant can't make the second).
  for (const name of ['UX', 'Go', 'Cafe', 'Café', 'Cronum Studio']) await ines('POST', '/api/projects', { name });
  const nextOf = async (project) => (await inesAi('project_history', { project })).text;
  r = await inesAi('log_progress', { project: 'Linux server', done: 'x', next: 'Harden SSH' });
  check('An old name inside a new one is not taken for it ("UX" in "Linux server"): it asks',
    r.isError && r.text.includes('new=true') && !(await nextOf('#' + (await ines('GET', '/api/projects?status=all&limit=0')).data.find((p) => p.name === 'UX').id)).includes('Harden SSH'), r.text);
  r = await inesAi('log_progress', { project: 'Google Ads campaign', done: 'x', next: 'Launch ads' });
  check('…nor "Go" in "Google Ads campaign"', r.isError && r.text.includes('new=true'), r.text);
  r = await inesAi('log_progress', { project: 'Cafe', done: 'x', next: 'Roast' });
  check('Two names that read the same ("Cafe", "Café") are asked about, each with its #id',
    r.isError && /Cafe \(#\d+\)/.test(r.text) && /Café \(#\d+\)/.test(r.text), r.text);
  const cafeId = r.text.match(/Café \(#(\d+)\)/)?.[1];
  r = await inesAi('log_progress', { project: `#${cafeId}`, done: 'Beans bought', next: 'Roast' });
  check('…and the #id settles it', !r.isError && r.text.includes('"Café"'), r.text);
  for (const [tool, args] of [
    ['set_status', { project: 'Cronum web', status: 'closed' }],
    ['start_step', { project: 'cronum-web', agent: 'Claude Code' }],
    ['fork_branch', { project: 'cronum-web', branch: 'SEO', next: 'Audit pages' }],
  ]) {
    r = await inesAi(tool, args);
    check(`${tool} with one word in common acts on nothing and asks ("${args.project}" → "Cronum Studio")`,
      r.isError && r.text.includes('Cronum Studio'), r.text);
  }
  const studio = (await ines('GET', '/api/projects?status=all&limit=0')).data.find((p) => p.name === 'Cronum Studio');
  check('…and the project is left as it was', studio.status === 'active' && studio.branches.length === 1 && !studio.branches[0].working,
    JSON.stringify({ status: studio.status, branches: studio.branches.length }));
  r = await inesAi('start_step', { project: 'cronum', agent: 'Claude Code' });
  check('A reference at the start of the name is still clear ("cronum" → "Cronum Studio")', !r.isError && r.text.includes('Cronum Studio'), r.text);
  check('Reading stays tolerant: project_history finds it by one word', !(await inesAi('project_history', { project: 'studio web' })).isError);
  // Names with no Latin letters came out empty, and an empty name matched every reference.
  for (const name of ['Магазин 2024', 'Склад 2024']) await ines('POST', '/api/projects', { name });
  r = await inesAi('log_progress', { project: 'склад', done: 'Inventario hecho', next: 'Pedir cajas' });
  const shop = (await ines('GET', '/api/projects?status=all&limit=0')).data.find((p) => p.name === 'Магазин 2024');
  check('Names in other alphabets are told apart: "склад" is "Склад 2024", never "Магазин 2024"',
    !r.isError && r.text.includes('Склад 2024') && shop.steps_count === 0, r.text);
  // A bare number ("#12", "12") is the #id the tools show and nothing else: when no project had it,
  // it was looked for inside the names, where "#5" found "5. Web…" and "12" found "Phase 1".
  {
    for (const name of ['5. Web, billing and legal', 'Phase 1', 'Listings in 5 languages', '2026']) {
      await ines('POST', '/api/projects', { name });
    }
    const inesProjects = async () => (await ines('GET', '/api/projects?status=all&limit=0')).data;
    const named = async (name) => (await inesProjects()).find((p) => p.name === name);
    const phase = await named('Phase 1');
    r = await inesAi('log_progress', { project: `#${phase.id}`, done: 'Kick-off', next: 'Plan phase 2' });
    check('"#N" logs on the project with that number', !r.isError && (await named('Phase 1')).steps_count === 1, r.text);
    r = await inesAi('log_progress', { project: String(phase.id), done: 'Plan written', next: 'Start phase 2' });
    check('…and so does the bare number', !r.isError && (await named('Phase 1')).steps_count === 2, r.text);

    const missing = Math.max(...(await inesProjects()).map((p) => p.id)) + 100;
    const before = (await inesProjects()).map((p) => p.steps_count).join();
    for (const project of [`#${missing}`, String(missing), '5', '1']) {
      r = await inesAi('log_progress', { project, done: 'x', next: 'Wrong place' });
      check(`log_progress with a number no project has ("${project}") logs nothing and lists the projects with their #id`,
        r.isError && /Can't find the project #\d+/.test(r.text) && r.text.includes(`Phase 1 (#${phase.id})`)
        && (await inesProjects()).map((p) => p.steps_count).join() === before, r.text);
    }
    r = await inesAi('project_history', { project: `#${missing}` });
    check('…nor does reading find one inside the names', r.isError && /Nothing is #\d+ \(the project\)/.test(r.text), r.text);

    r = await inesAi('log_progress', { project: '2026', done: 'Budget closed', next: 'Plan 2027' });
    check('A project whose whole name is the number is still found by it',
      !r.isError && (await named('2026')).steps_count === 1, r.text);
    r = await inesAi('log_progress', { project: '2026', done: 'x', next: 'y', new: true });
    check('…and new=true does not make a second one', r.isError && /already exists/.test(r.text), r.text);
    r = await inesAi('log_progress', { project: '2027', done: 'Started', next: 'Budget', new: true });
    check('…while new=true makes a project named with a number nobody has', !r.isError && Boolean(await named('2027')), r.text);

    await inesAi('fork_branch', { project: `#${phase.id}`, branch: 'Stage 2', next: 'Hire' });
    const forked = (await named('Phase 1')).steps_count;
    r = await inesAi('log_progress', { project: `#${phase.id}`, branch: '2', done: 'x', next: 'Wrong branch' });
    check('A number is not looked for inside a branch name either ("2" → "Stage 2")',
      r.isError && /Nothing is #2 \(the branch/.test(r.text) && (await named('Phase 1')).steps_count === forked, r.text);
    r = await inesAi('log_progress', { project: 'listings', done: 'Texts written', next: 'Translate' });
    check('Approximate names with digits still work ("listings" → "Listings in 5 languages")',
      !r.isError && (await named('Listings in 5 languages')).steps_count === 1, r.text);
  }
  check('The board takes at most 100 entries per project, and the overview a year',
    (await ines('GET', '/api/projects?limit=101')).status === 400 && (await ines('GET', '/api/projects?limit=100')).status === 200
    && (await ines('GET', '/api/overview?days=367')).status === 400 && (await ines('GET', '/api/overview?days=365')).status === 200);

  /* --- Languages --- */
  section('9. Languages: nothing untranslated');
  const LANGUAGES = ['en', 'es', 'fr', 'de', 'it'];
  // The suite's checks of an app's texts, the same in every app: flat catalogs that agree, the keys
  // in use, nothing written in the code nor in another language on the server.
  for (const { name, problems } of appChecks(ROOT)) check(name, !problems.length, problems.slice(0, 8).join(' · '));

  // The suite's sentences (its errors and fields) live in suite-core, once: the
  // server hands them to the browser merged with Next's own.
  const english = await (await fetch(`${BASE}/i18n/en.json`)).json();
  const englishKeys = new Set(Object.keys(english));
  const ownCatalog = (l) => JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', `${l}.json`), 'utf8'));
  const ownEnglish = ownCatalog('en');
  check('The suite’s sentences arrive merged with Next’s',
    englishKeys.has('errors.username_taken') && !ownEnglish['errors.username_taken']
    && englishKeys.has('errors.project_exists'));

  // Settings shows the standing instruction to paste: in English, the very one
  // the server offers, naming Next and not its tools (their descriptions say when each is used,
  // and the four modules' instructions together have to fit in what ChatGPT keeps); in every
  // language, a point per line.
  check('Settings offers the same standing instruction the server does',
    ownEnglish['settings.standing.text'] === STANDING_INSTRUCTION, ownEnglish['settings.standing.text']);
  check('…naming Next and none of its tools', /\bNext\b/.test(STANDING_INSTRUCTION)
    && !/\b[a-z]+_[a-z_]+\b/.test(STANDING_INSTRUCTION), STANDING_INSTRUCTION);
  const standingOff = LANGUAGES.filter((l) => {
    const lines = (ownCatalog(l)['settings.standing.text'] || '').split('\n');
    return lines.length < 3 || !lines.every((line) => line.startsWith('- ')) || !lines.some((line) => /\bNext\b/.test(line));
  });
  check('…in every language, a point per line, naming Next', !standingOff.length, standingOff.join(', '));

  const readFolder = (folder) => readdirSync(path.join(ROOT, folder))
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(path.join(ROOT, folder, f), 'utf8')).join('\n');
  // A syntax error in a browser module leaves the app blank, and nothing on
  // the server would notice: each one is parsed here.
  const unparsed = readdirSync(path.join(ROOT, 'public', 'js')).filter((f) => f.endsWith('.js'))
    .filter((f) => spawnSync(process.execPath, ['--check', path.join(ROOT, 'public', 'js', f)]).status !== 0);
  check('Every module of the interface parses', !unparsed.length, unparsed.join(', '));
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

  // The error codes the server can send, each with its sentence.
  // Next's code and the suite's modules it runs on: both can send an error code.
  const serverCode = readFolder('server') + readFolder('server/suite');
  const codes = new Set([
    ...[...serverCode.matchAll(/(?:badRequest|conflict|notFound|forbidden|unauthorized)\(\s*'([a-z_]+)'/g)].map((m) => m[1]),
    ...[...serverCode.matchAll(/new HttpError\(\d+,\s*'([a-z_]+)'/g)].map((m) => m[1]),
    'branch_done', 'branch_abandoned',
  ]);
  const noSentence = [...codes].filter((c) => !englishKeys.has(`errors.${c}`));
  check('Every server error has its sentence', !noSentence.length, noSentence.join(', '));
  const fields = new Set([...serverCode.matchAll(/field: '([a-z_]+)'/g)].map((m) => m[1]));
  const unnamedFields = [...fields].filter((c) => !englishKeys.has(`fields.${c}`));
  check('Every field an error names has a translated name', !unnamedFields.length,
    unnamedFields.join(', '));

  // The frame, sign-in (with "by Cronum Studio" under it), Settings and the notices are the suite's.
  const mainSource = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  check('…the interface is the suite’s web kit: its tokens and styles before Next’s, its frame, sign-in and Settings',
    /data-app="next"/.test(html)
    && html.indexOf('"suite/tokens.css"') > 0 && html.indexOf('"suite/tokens.css"') < html.indexOf('"suite/kit.css"')
    && html.indexOf('"suite/kit.css"') < html.indexOf('"css/styles.css"')
    // The notice of a new version is the kit's page start's (app-start.js watchAppVersion, over update.js).
    && ['../suite/shell.js', '../suite/signin.js', '../suite/live.js', '../suite/app-start.js'].every((m) => mainSource.includes(m))
    && /from '\.\.\/suite\/settings\.js'/.test(readFileSync(path.join(ROOT, 'public', 'js', 'settings.js'), 'utf8')));
  // Its dialogs are the kit's form dialogs (error inside, one send at a time, the sheet on a phone):
  // no dialog of its own to drift from the other modules', nor its CSS.
  const dialogsSource = readFileSync(path.join(ROOT, 'public', 'js', 'dialogs.js'), 'utf8');
  const nextStyles = readFileSync(path.join(ROOT, 'public', 'css', 'styles.css'), 'utf8');
  const projectSource = readFileSync(path.join(ROOT, 'public', 'js', 'project.js'), 'utf8');
  check('…its dialogs and questions are the kit’s formDialog and deleteDialog, in Next’s root',
    /import \{ formDialog, deleteDialog, moreButton \} from '\.\.\/suite\/ui\.js';/.test(dialogsSource)
    && !/function (?:openDialog|confirmDialog|deleteDialog)\b|el\('dialog'/.test(dialogsSource)
    && /formDialog\(\{ parent: place\.root/.test(dialogsSource)
    && /from '\.\.\/suite\/ui\.js'/.test(projectSource)
    && !/^\.dialog(?:\[|::|__(?!text)| \{)/m.test(nextStyles));
  // Next has no trash: deleting a project or a step is for good, so it asks as every module does,
  // with the kit's "Delete “X”?" and its red Delete, in Next's root (the step named as the lists
  // name it). And its dialogs take the kit's widths, a form's 560 px and a question's 420: none of
  // their own (the branch card's side panel on a wide screen, panel.css, is the one left).
  check('…what it deletes for good asks with the kit’s deleteDialog, and its dialogs have the kit’s widths',
    /await deleteDialog\(p\.name, \{\n\s+text: `\$\{t\('detail\.deleteText', \{ n: stepsOf\(p\) \}\)\} \$\{t\('kit\.cantUndo'\)\}`,\n\s+parent: place\.root,/.test(projectSource)
    && /const name = stepTitle\(entry\);\n\s+const yes = await deleteDialog\(name \|\| null, \{\n\s+title: name \? null : t\('editEntry\.deleteTitle'\),\n\s+text: `\$\{t\('editEntry\.deleteText'\)\} \$\{t\('kit\.cantUndo'\)\}`,\n\s+parent: place\.root,/.test(dialogsSource)
    && !/confirmDialog|\bask\(/.test(dialogsSource + projectSource)
    && !/--kit-dialog-width/.test(nextStyles)
    && !/\bwidth: '\d+px'/.test(dialogsSource + projectSource));
  // A card and a step's dialog as every module's detail (the kit's rule 5): they stay dialogs, with
  // their ×, Escape and the backdrop, and their header holds the kit's «…», with no pencil of their
  // own; a step's Delete is in its dialog's «…» alone, last and in red, for whoever may write on the
  // project (test/cards-and-rows.test.js).
  check('…its cards and a step’s dialog have the kit’s «…» in their header, and a step’s Delete is in it alone, in red',
    (dialogsSource.match(/\n {4}tools: readOnly \? null : cardMenu,\n/g) || []).length === 2
    && /\n {4}tools: !readOnlyIn\(project\) \? moreButton\(\[\n {6}\{ label: t\('editEntry\.delete'\), iconName: 'trash', danger: true, onClick: remove \},\n {4}\]\) : null,\n/.test(dialogsSource)
    && !/icon\('edit'\)|kit-link--danger|\n\s+extra: /.test(dialogsSource));
  // A row of Next's has nothing to do on it (the kit's rule 6): a finger across it keeps to it and
  // does nothing, and in Cronum Work it doesn't switch module. The line slides sideways itself.
  const [boardRows, projectRows, overviewRows, searchRows, lineRows, utilSource] = ['board', 'project', 'overview', 'search', 'graph', 'util']
    .map((f) => readFileSync(path.join(ROOT, 'public', 'js', `${f}.js`), 'utf8'));
  check('…a finger across one of its rows does nothing (the kit’s keepSwipe), and its line keeps sliding sideways',
    /import \{ keepSwipe \} from '\.\.\/suite\/swipe\.js';/.test(utilSource)
    && /export function stillRow\(row\) \{\n {2}keepSwipe\(row\);\n {2}return row;\n\}/.test(utilSource)
    && /stillRow\(el\('header', \{ class: 'project__header'/.test(boardRows)
    && (projectRows.match(/stillRow\(el\('(?:div|button)', \{/g) || []).length === 3
    && (overviewRows.match(/stillRow\(el\('a', \{/g) || []).length === 2
    && /stillRow\(el\('a', \{ class: `found/.test(searchRows)
    && !/stillRow|keepSwipe|rowSwipe/.test(lineRows));
  // The sidebar and a view's head as in every module: a step is logged with the kit's floating +,
  // at every width, and never from the sidebar; a project or a group, Next's collections (as
  // Notes' notebooks), is made at the sidebar's foot, which has no trash (Next has none); the views
  // keep the button's room at their foot on a computer too; and a project's head holds only «…»
  // (test/project-head.test.js).
  const frameCall = mainSource.match(/createShell\(\{[\s\S]*?\n {2}\}\);/)?.[0] || '';
  check('…a step is logged with the kit’s floating +, a project or a group at the sidebar’s foot, the views keep its room at every width, and a project’s head is one «…»',
    /\n {4}create: \{ label: t\('actions\.log'\), onClick: newStep \},\n/.test(frameCall)
    && /\n {4}foot: \{\n {6}create: \{\n {8}items: \(\) => \[/.test(frameCall) && !/\btrash\b/.test(frameCall)
    && /label: t\('project\.new'\)/.test(frameCall) && /label: t\('kit\.group\.new'\)/.test(frameCall)
    && /^\.main-area \{[^}]*\n {2}padding: 0 var\(--look-gutter\) calc\(88px \+ var\(--kit-safe-bottom\)\);\n\}/m.test(nextStyles)
    && (nextStyles.match(/\.main-area \{/g) || []).length === 1
    && /import \{ deleteDialog, moreButton(, blank)? \} from '\.\.\/suite\/ui\.js';/.test(projectSource)
    // Its name and, loose before it, its emoji, and its "…".
    && /top\(p\.name, headMenu\(p\), \{\n\s*icon: p\.icon \|\| null,/.test(projectSource)
    && !/\bactions: \[/.test(projectSource));
  // A step done, a branch done or a project finished celebrates as the person chose for every module.
  check('…a step logged done, a branch done or the project finished celebrates with the suite’s confetti and ding, as Save is pressed',
    /import \{ celebrate \} from '\.\.\/suite\/celebrate\.js';/.test(dialogsSource)
    && /celebrate\(dialog\.querySelector\('\.kit-dialog__footer button\[type="submit"\]'\) \|\| dialog, \{ root: place\.root \}\);/.test(dialogsSource)
    // As Save is pressed, before the write: first in the card's Done and Finish, before sending in Log.
    && (dialogsSource.match(/async submit\(\) \{\n\s+celebrateFrom\(card\.dialog\);/g) || []).length === 2
    && (dialogsSource.match(/if \(finished\) celebrateFrom\(dialog\);\n\s+(const res = )?(if \()?await sent/g) || []).length === 2);
  // Next also runs as a module of a host, at /next/: its pages name no path of the site as it is.
  const browserCode = [html, readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'),
    ...readdirSync(path.join(ROOT, 'public', 'js')).map((f) => readFileSync(path.join(ROOT, 'public', 'js', f), 'utf8'))].join('\n');
  const absolute = [...browserCode.matchAll(/(?:href|src)="\/[^"]*"|from '\/[^']*'|import\('\/[^']*'\)|fetch\('\/[^']*'|register\('\/[^']*'\)|importScripts\('\/[^']*'\)/g)].map((m) => m[0]);
  check('…with every path relative to its base, so it works at /next/ in a host too', absolute.length === 0, absolute.join(', '));

  /* --- Icons --- */
  section('9b. Icons: everything declared is there, with the type it claims');
  const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
  check('The manifest wears the brand: cyan theme, ink background',
    manifest.theme_color === '#0A8FB8' && manifest.background_color === '#16130E',
    `${manifest.theme_color} ${manifest.background_color}`);
  const styles = readFileSync(path.join(ROOT, 'public', 'css', 'styles.css'), 'utf8');
  const kitTokens = readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'tokens.css'), 'utf8');
  check('…and so does the interface: the kit’s cyan accent, the old indigo and graphite gone',
    /var\(--kit-accent\)/.test(styles) && !/--accent:/.test(styles)
    && /:root\[data-app="next"\][^{]*\{[^}]*--app: #0A8FB8;[^}]*--app-accent: #0A789E;/.test(kitTokens)
    && !/#3A4660/i.test(styles) && !/#4f5bd5|#8d95ff/i.test(styles));
  // Work and mobile: opened again with the app open, its window comes to the front
  // instead of another one, as Tasks' does, and a place it was opened on is followed.
  const bootCode = readFileSync(path.join(ROOT, 'public', 'js', 'boot.js'), 'utf8');
  check('The manifest brings an open window to the front, and the page follows a place it was opened on',
    JSON.stringify(manifest.launch_handler?.client_mode) === '["focus-existing","auto"]'
    && /window\.launchQueue\?\.setConsumer\(\(params\) => \{[\s\S]{0,200}if \(hash && hash !== place\.hash\) place\.open\(hash\);/.test(bootCode));
  // On a phone the project's name takes two lines in a narrow head.
  check('A narrow head gives the view\'s name two lines',
    /@container kit-head \(max-width: 419px\) \{\s*\.kit-head\[data-pane="list"\] \.kit-head__title \{[^}]*-webkit-line-clamp: 2;/.test(styles));
  // Newer code took over the page in Cronum Work: Settings are not imported from it.
  const startCode = readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const settingsCode = startCode.slice(startCode.indexOf('async function settings('), startCode.indexOf('async function settings(') + 500);
  check('Settings are not imported once newer code took over the page',
    settingsCode.indexOf('if (place.lateCode) return;') > 0
    && settingsCode.indexOf('if (place.lateCode) return;') < settingsCode.indexOf("import('./settings.js')"));
  // Buttons, fields, chips, swatches, empty views and the Clean sidebar are the kit's, as in every
  // module, and Next names the kit's variables as they are: no copy of its own to drift.
  const kitSheet = readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'kit.css'), 'utf8');
  check('…its buttons, fields, chips and empty views are the kit’s, by the kit’s variables',
    !/^\.(?:btn|icon-btn|link-btn|field|check|chip|status-chip|swatch|swatches|segmented|empty|section)(?![\w-])/m.test(styles)
    && !/--(?:bg|panel|hover|text|text-muted|border|shadow|radius|now|accent-soft|accent-text|safe-top|safe-bottom):/.test(styles)
    && !/\.kit-nav__item|::selection|box-sizing/.test(styles)
    && /^\.kit-chip--large \{/m.test(kitSheet) && /^:root\[data-look="clean"\] \.kit-nav__item \{[^}]*min-height: 40px/m.test(kitSheet));
  const declared = new Map([
    ...manifest.icons.map((i) => [i.src, i.type || 'image/png']),
    ...[...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g)].map(([tag]) => [
      tag.match(/href="([^"]+)"/)[1],
      tag.match(/type="([^"]+)"/)?.[1] || 'image/png',
    ]),
    ...[...readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8').matchAll(/'((?:\/)?icons\/[^']+)'/g)]
      .map(([, src]) => [src, /\.svg(\?|$)/.test(src) ? 'image/svg+xml' : 'image/png']),
  ].map(([src, type]) => [new URL(src, `${BASE}/`).pathname + new URL(src, `${BASE}/`).search, type]));
  const wrongIcons = [];
  for (const [src, type] of declared) {
    const res = await fetch(`${BASE}${src}`);
    if (!res.ok || !(res.headers.get('content-type') || '').includes(type)) wrongIcons.push(`${src} (${type})`);
  }
  check('Every icon of the manifest, index.html and sw.js answers with its declared type',
    wrongIcons.length === 0, wrongIcons.join(', '));
  check('…among them the SVG favicon and a maskable icon',
    [...declared].some(([src, type]) => src.startsWith('/icons/favicon.svg') && type === 'image/svg+xml')
    && manifest.icons.some((i) => i.purpose === 'maskable'));
  // Icons are kept a day by the server and the CDN: only a new URL makes
  // browsers and installed apps fetch a new icon.
  const iconUrls = [...declared.keys(), (await import('../server/suite.config.js')).default.app.icon];
  const unversioned = iconUrls.filter((src) => !/\?v=\d+$/.test(src));
  check('…and every icon URL carries a version (?v=N), the config’s app.icon included',
    unversioned.length === 0, unversioned.join(', '));

  /* --- The copy on the device (public/js/device.js) --- */
  section('9c. The copy on the device: drawn at once, and only for its person');
  {
    const { createDevice, viewKey } = await import(new URL('../public/js/device.js', import.meta.url));
    const { memoryLocal } = await import(new URL('../server/suite/web/local.js', import.meta.url));
    const store = memoryLocal();
    const device = createDevice(() => store, { max: 3 });
    const ana = { id: 1, display_name: 'Ana', prefs: { lang: 'es' } };
    const bob = { id: 2, display_name: 'Bob', prefs: { lang: 'auto' } };
    const board = [{ id: 7, name: 'Kept', entries: [{ id: 70, next: 'Go on' }] }];
    check('Each view has its key: the board by its filter, the overview by its period, a project by its id',
      viewKey({ view: 'board' }, { filter: 'open', days: 30 }) === 'board:open'
      && viewKey({ view: 'overview' }, { filter: 'open', days: 90 }) === 'overview:90'
      && viewKey({ view: 'project', id: 12 }, {}) === 'project:12');
    check('With nothing kept, start draws nothing (as before: the frame waits for the server)',
      (await device.start('board:open')) === null);
    await device.save(ana, 'board:open', board);
    const first = await device.start('board:open');
    check('A board seen is drawn on the next start, with its person, before asking the server',
      first?.user?.id === 1 && first.user.display_name === 'Ana' && first.data?.[0]?.name === 'Kept', JSON.stringify(first));
    const unseen = await device.start('project:9');
    check('…a view never seen gives its person and no data (the frame, loading the view)',
      unseen?.user?.id === 1 && unseen.data === null, JSON.stringify(unseen));
    check('…and is read for that person only', (await device.read('board:open', 2)) === null
      && (await device.read('board:open', null)) === null && (await device.read('board:open', 1))?.[0]?.id === 7);
    await device.remember({ ...ana, prefs: { lang: 'fr' } });
    await device.remember({ ...bob });
    check('The account changed in Settings goes with the copy; someone else’s account doesn’t take it',
      (await device.user())?.prefs?.lang === 'fr' && (await device.user())?.id === 1);
    for (const id of [1, 2, 3]) await device.save(ana, `project:${id}`, { id });
    check('Only the views seen last are kept', (await device.read('board:open', 1)) === null
      && (await device.read('project:1', 1))?.id === 1 && (await device.read('project:3', 1))?.id === 3);
    await device.save(bob, 'board:open', [{ id: 8, name: 'Bob’s' }]);
    check('A copy saved for someone else wipes the previous person’s first',
      (await device.user())?.id === 2 && (await device.read('project:3', 1)) === null && (await device.read('project:3', 2)) === null
      && (await device.read('board:open', 2))?.[0]?.id === 8);
    const saving = device.save(bob, 'overview:30', { since: 'x' });
    await device.forget({ close: true });
    await saving;
    await device.save(bob, 'board:open', board);
    check('Signing out forgets whose it was and what was seen, and nothing is kept after it',
      (await device.start('board:open')) === null && (await device.user()) === null
      && (await store.get('views', 'board:open')) === undefined && (await store.get('views', 'overview:30')) === undefined);
    const refused = createDevice(() => { throw new Error('no IndexedDB'); });
    let threw = '';
    try {
      await refused.save(ana, 'board:open', board);
      check('Without a store (a private window), there is no copy and nothing breaks',
        (await refused.start('board:open')) === null && (await refused.read('board:open', 1)) === null);
    } catch (err) { threw = err.message; }
    check('…not even saving', !threw, threw);

    // How start-up uses it (main.js): the copy is drawn before the server is asked who it is, and
    // what it answers decides whether it stays; signing out forgets the device before leaving.
    const startCode = mainSource.slice(mainSource.indexOf('async function start()'));
    check('Start-up draws from the device copy before asking the server who is signed in',
      /drawFromDevice\(kept, route\);\s*await join\(kept\);/.test(startCode)
      && startCode.indexOf('device.start(') < startCode.indexOf('drawFromDevice(')
      && !/API\.me\(\)/.test(startCode.slice(0, startCode.indexOf('drawFromDevice('))));
    const joinCode = mainSource.slice(mainSource.indexOf('function join('), mainSource.indexOf('function refresh('));
    check('…someone else or nobody signed in: the device forgets, and what was drawn goes before sign-in',
      /user\?\.id !== kept\?\.user\.id\)\s*\{[^}]*await forgetDevice\(\);\s*undraw\(\);/.test(joinCode)
      && joinCode.indexOf('undraw()') < joinCode.indexOf('signInScreen()'));
    const leaveCode = mainSource.slice(mainSource.indexOf('async function leave()'));
    check('…and signing out forgets it before leaving', leaveCode.indexOf('forgetDevice({ close: true })') > 0
      && leaveCode.indexOf('await signOut({') < leaveCode.indexOf('forgetDevice({ close: true })'));
    const stateSource = readFileSync(path.join(ROOT, 'public', 'js', 'state.js'), 'utf8');
    check('…which keeps nothing of anyone until the server has said who it is',
      /if \(state\.confirmed\) device\.save\(/.test(stateSource));
    // The server's answer right after the copy is most often the same: drawing 23 projects again
    // for nothing took a fifth of a second. The copy is kept as the text the server sent.
    const reloadCode = stateSource.slice(stateSource.indexOf('export async function reload()'));
    check('…and an answer that says the same as what is on screen is not drawn again',
      /shown\?\.text === text && shown\.data === slotOf\(view\)\) \{[^}]*return;/.test(reloadCode)
      && reloadCode.indexOf('shown?.text === text') < reloadCode.indexOf('place(view, data')
      && /device\.save\(state\.user, key, text \?\? data\)/.test(reloadCode)
      && /texts\.set\(data, text\)/.test(readFileSync(path.join(ROOT, 'public', 'js', 'api.js'), 'utf8')));
    // A line per project measured its cards and slid to its end on its own, each right after the
    // one before had changed the page: the board was laid out again once per project, twice.
    const graphSource = readFileSync(path.join(ROOT, 'public', 'js', 'graph.js'), 'utf8');
    const buildCode = graphSource.slice(graphSource.indexOf('function buildGraph('), graphSource.indexOf('function watchSlots('));
    check('The lines of a board share their observers and read every size before any of them moves',
      (graphSource.match(/new ResizeObserver\(/g) || []).length === 2
      && /slotObserver \?\?= new ResizeObserver/.test(graphSource) && /boxObserver \?\?= new ResizeObserver/.test(graphSource)
      && !/getBoundingClientRect|new ResizeObserver|requestAnimationFrame/.test(buildCode)
      && !/requestAnimationFrame\(\(\) => toEnd\(\)\)/.test(graphSource)
      && /borderBoxSize/.test(graphSource));
  }

  /* --- Headers and version --- */
  section('10. Security and version');
  // A setting documented in .env.example that the compose file doesn't pass on
  // never reaches the container (it happened with the mail settings).
  const documented = [...readFileSync(path.join(ROOT, '.env.example'), 'utf8').matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gm)]
    .map((m) => m[1]);
  for (const [file, skip] of [['docker-compose.dev.yml', []]]) {
    const compose = readFileSync(path.join(ROOT, file), 'utf8');
    const missing = [...new Set(documented)].filter((name) => !skip.includes(name) && !compose.includes(`\${${name}`));
    check(`Every setting in .env.example reaches the container (${file})`, missing.length === 0, missing.join(', '));
  }
  const pageHtml = await (await fetch(BASE)).text();
  check('The HTML carries no inline script',
    !/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/i.test(pageHtml));

  const oauthMetadata = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
  check('OAuth discovery paths answer JSON, never the app', oauthMetadata.status === 200
    && (oauthMetadata.headers.get('content-type') || '').includes('json'));

  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const serverVersion = await (await fetch(`${BASE}/version`)).json();
  check('version.js and package.json agree on the version',
    serverVersion.app === pkg.version, `${serverVersion.app} vs ${pkg.version}`);

  const versionModule = await fetch(`${BASE}/js/app-version.js`);
  // Writes that ride on the session cookie must come from the app itself (suite/http.js).
  const crossSite = await admin('POST', '/api/projects', { name: 'From elsewhere' }, { Origin: 'https://evil.example' });
  check('A write with the session cookie from another site is refused',
    crossSite.status === 403 && crossSite.data.error === 'cross_site_request', JSON.stringify(crossSite.data));
  const sameSite = await admin('POST', '/api/projects', { name: 'From the app' }, { Origin: BASE });
  check('…and accepted from the app’s own pages', sameSite.status === 201);
  await admin('DELETE', `/api/projects/${sameSite.data.id}`);
  const migrations = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
  const recorded = migrations.prepare('SELECT scope, version, name FROM schema_migrations').all();
  const tableNames = migrations.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  const indexNames = migrations.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  // Deleting a branch makes SQLite look for the rows whose foreign keys point at it (the merge
  // columns of before, and their indexes, went in migration 18).
  const deletePlans = ['entries WHERE branch_id', 'branches WHERE parent_id', 'branches WHERE fork_entry_id']
    .map((q) => migrations.prepare(`EXPLAIN QUERY PLAN SELECT id FROM ${q} = 1`).all().map((r) => r.detail).join(' '));
  migrations.close();
  check('The columns a delete looks through are indexed: deleting a branch no longer reads every entry',
    ['idx_branches_parent', 'idx_branches_fork'].every((n) => indexNames.includes(n))
    && deletePlans.every((plan) => /USING (COVERING )?INDEX/.test(plan)), deletePlans.join(' · '));
  const renamed = new DatabaseSync(path.join(DATA_DIR, 'next.db'), { readOnly: true });
  const branchRefs = renamed.prepare('PRAGMA foreign_key_list(branches)').all().map((r) => r.table);
  const entryRefs = renamed.prepare('PRAGMA foreign_key_list(entries)').all().map((r) => r.table);
  renamed.close();
  check('Next’s projects have a name of their own (next_projects), and branches and entries point at it',
    tableNames.includes('next_projects') && !tableNames.includes('projects')
    && branchRefs.includes('next_projects') && entryRefs.includes('next_projects'), `${branchRefs} ${entryRefs}`);
  check('The schema is recorded as numbered migrations',
    recorded.some((m) => m.scope === 'app' && m.version === 1 && m.name === 'baseline'), JSON.stringify(recorded));
  check('…the suite’s too, with the old mcp_tokens now its api_tokens',
    SUITE_MIGRATIONS.every(({ version }) => recorded.some((m) => m.scope === 'suite' && m.version === version))
    && tableNames.includes('api_tokens') && !tableNames.includes('mcp_tokens'), tableNames.join());

  check('The version module is served as JavaScript without cache',
    versionModule.ok && (await versionModule.text()).includes('export const APP_VERSION')
    && (versionModule.headers.get('cache-control') || '').includes('no-cache'));

  // Offline, the app starts from the service worker's copy: every module some
  // script imports has to be in it, the one the server writes included.
  const swSource = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  // Paths relative to the worker, which is at the app's base.
  const shell = new Set([...swSource.matchAll(/^\s+'([^']+)',$/gm)].map(([, url]) => new URL(url, 'http://app/').pathname));
  const imported = new Set();
  for (const file of readdirSync(path.join(ROOT, 'public', 'js')).filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(path.join(ROOT, 'public', 'js', file), 'utf8');
    for (const [, name] of source.matchAll(/^import\s[^;]*?from\s+'\.\/([\w-]+\.js)'/gm)) imported.add(`/js/${name}`);
  }
  const notInShell = [...imported].filter((url) => !shell.has(url));
  // The kit's new-version notice imports the module the server writes: offline it must be in the copy too.
  check('Every module the scripts import is in the service worker’s copy (app-version.js too)',
    shell.has('/js/app-version.js') && notInShell.length === 0, notInShell.join(', '));
  check('…and the copy is the suite’s service worker, which brings the kit’s files itself',
    swSource.includes("importScripts('suite/sw-core.js')") && /suiteWorker\(/.test(swSource));

  // The suite keeps a token's last use in ISO and OAuth grants in SQLite's format:
  // read as the other, the date was invalid and the whole list of tokens came out empty.
  // (SQLite's format and ISO reading the same is the kit's instant(), checked in suite-core.)
  const dates = await import(new URL('../public/js/dates.js', import.meta.url));
  let timeAgoThrew = '';
  try { dates.timeAgo('not a date'); dates.recentAgo('not a date'); } catch (err) { timeAgoThrew = err.message; }
  check('A date that isn’t one never throws in the middle of a list', !timeAgoThrew, timeAgoThrew);

  // No secret or password known in advance: without SESSION_SECRET one is
  // generated and kept; example values count as not set.
  const metaDb = new DatabaseSync(path.join(DATA_DIR, 'next.db'));
  const storedSecret = metaDb.prepare("SELECT value FROM app_meta WHERE key = 'session_secret'").get()?.value;
  metaDb.close();
  check('Without SESSION_SECRET, one is generated and kept in the database',
    typeof storedSecret === 'string' && storedSecret.length >= 40);
  // …and the example values of .env.example are ignored: test/env-example.test.js, on an install of its own.

  /* --- Plans (suite/entitlements.js) --- */
  section('10b. Plans');
  const mine = await admin('GET', '/api/me/entitlements');
  check('Without PLANS there is one plan and nothing to choose',
    mine.status === 200 && mine.data.plan?.id === 'free' && mine.data.plans.length === 0, JSON.stringify(mine.data));
  check('…and the administrator is never limited', mine.data.unlimited === true
    && mine.data.features['projects.max'] === null && mine.data.features.mcp === true);
  {
    // A catalog that leaves the assistant out stops every tool of Next's (the suite says so to the
    // assistant: test/entitlements.test.js); a typo in PLANS stopping the start is the suite's too.
    // Importing the MCP opens a database, so it goes in a process of its own, on a folder of its own.
    const listed = spawnSync(process.execPath, ['--input-type=module', '-e',
      "const { mcp } = await import('./server/mcp.js'); console.log(JSON.stringify(mcp.tools.map((t) => t.feature)));"],
    { cwd: ROOT, env: { ...process.env, DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'next-features-')), PORT: '0' },
      encoding: 'utf8', timeout: 30000 });
    let features = [];
    try { features = JSON.parse(listed.stdout.trim().split('\n').pop() || '[]'); } catch { /* checked below */ }
    check('Every tool is something a plan may leave out (feature mcp)',
      features.length === 9 && features.every((f) => f === 'mcp'), listed.stdout + listed.stderr);
  }

  /* --- The suite's catalog, PLANS=cronum-work (10c): test/plans.test.js, an install of its own. --- */

  /* --- Built-in OAuth for the MCP --- */
  // Claude connects by pasting the URL. The protocol (discovery, registration, the consent screen,
  // codes and PKCE, refresh, CSRF, CIMD, confidential clients, MCP_OAUTH=off) is suite-core's,
  // proven in its test/oauth.test.js and test/oauth-app.test.js and by the conformance checks of
  // section 0. What stays here is Next's wiring: its colour and sentence on the screen, its tool
  // behind the token, and the path its Settings uses for the connected applications.
  section('11. Built-in OAuth for the MCP');
  {
    const crypto = await import('node:crypto');
    const oauthApp = await startApp(path.join(ROOT, 'server', 'index.js'), {
      prefix: 'next-oauth-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
    });
    const O = oauthApp.base;

    try {
      started('Starts with the built-in OAuth', oauthApp.down, oauthApp.log);

      const pkce = () => {
        const verifier = crypto.randomBytes(32).toString('base64url');
        return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
      };
      const form = (data) => new URLSearchParams(Object.entries(data).filter(([, v]) => v != null)).toString();
      const postForm = (route, data, headers = {}) => fetch(`${O}${route}`, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
        body: form(data),
      });
      const call = (tokenValue) => fetch(`${O}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} },
        }),
      });

      // Dynamic registration, as Claude does it.
      const register = (data) => fetch(`${O}/oauth/register`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
      const reg = await register({
        client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
      });
      const client = await reg.json();

      const authorizeWith = (clientId, extra = {}) => {
        const { verifier, challenge } = pkce();
        const params = {
          response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'xyz',
          code_challenge: challenge, code_challenge_method: 'S256', resource: `${O}/mcp`, ...extra,
        };
        return { verifier, params };
      };

      const { verifier, params } = authorizeWith(client.client_id);
      const consent = await fetch(`${O}/oauth/authorize?${form(params)}`);
      const html = await consent.text();
      check('On the suite’s page in Next’s colour, saying what it may do with the projects',
        html.includes('/suite/oauth.css') && html.includes('--app: #0A8FB8') && html.includes('data-app="next"')
        && html.includes('wants to use your projects'));

      const allowed = await postForm('/oauth/authorize',
        { ...params, username: 'admin', password: 'admin12345', decision: 'allow' });
      const back = new URL(allowed.headers.get('location') || 'http://x');
      const sessionCookie = (allowed.headers.getSetCookie?.() || [])
        .find((c) => c.startsWith('next_sid='))?.split(';')[0];
      const code = back.searchParams.get('code');

      const exchange = (extra = {}) => postForm('/oauth/token', {
        grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id,
        code_verifier: verifier, resource: `${O}/mcp`, ...extra,
      });
      const tokens = await (await exchange()).json();
      const withAccess = await call(tokens.access_token);
      const answer = await withAccess.json();
      check('The token opens the MCP as that user',
        withAccess.status === 200 && !answer.result?.isError && !!answer.result?.content?.[0]?.text,
        JSON.stringify(answer).slice(0, 200));

      // Settings → MCP connector: the connected applications, at the path Next's Settings calls.
      const api = (method, route, body) => fetch(`${O}${route}`, {
        method,
        headers: { Cookie: sessionCookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (r) => ({ status: r.status, data: await r.json() }));
      const connected = await api('GET', '/api/me/apps');
      const claude = connected.data.grants?.find((g) => g.client_name === 'Claude');
      check('Settings sees the connected applications', connected.status === 200
        && connected.data.enabled === true && claude?.redirect_host === 'claude.ai', JSON.stringify(connected.data));
      await api('DELETE', `/api/me/apps/${claude.id}`);
      check('Disconnecting one takes its access away at once', (await call(tokens.access_token)).status === 401);
    } catch (err) {
      if (!(err instanceof NotStarted)) throw err;
    } finally {
      await oauthApp.stop();
    }
  }

  /* --- Accounts with WorkOS or an OpenID Connect provider --- */
  // Signing in at the provider, its tokens on the MCP, the state cookie, ADMIN_EMAIL, unverified
  // emails, signing out and a half set-up that doesn't start are suite-core's, and its own tests go
  // through them with fake providers (test/workos.test.js, test/oidc.test.js). What is Next's own, the
  // provider in the account it shows (serializeUser), is checked in section 1.

  /* --- Live notices: the suite's channel (suite/live.js) --- */
  // Who gets a channel and the account's own notices are suite-core's (test/live.test.js); here,
  // that a change in Next reaches the open tab naming its project.
  section('14. Live notices');
  {
    const signIn = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin12345' }),
    });
    const cookie = signIn.headers.getSetCookie().find((c) => c.startsWith('next_sid=')).split(';')[0];
    const controller = new AbortController();
    const stream = await fetch(`${BASE}/api/events`, { headers: { Cookie: cookie }, signal: controller.signal });
    check('The channel opens for whoever is signed in',
      stream.status === 200 && /^text\/event-stream/.test(stream.headers.get('content-type') || ''));
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const until = (pattern) => Promise.race([
      (async () => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
        return pattern.test(text);
      })(),
      sleep(5000).then(() => false),
    ]);
    check('It says hello', await until(/event: hello/));
    const made = await admin('POST', '/api/projects', { name: 'Live notices', done: 'Opened the channel', next: 'See it arrive' });
    check('A change reaches the open tab as a numbered notice of its project',
      await until(/event: change/) && new RegExp(`id: [\\w-]+\\.\\d+\\nevent: change\\ndata: \\{"project_id":${made.data.id},`).test(text), text);
    controller.abort();
  }

  /* --- As a module of a host (suite-core host.js): test/as-module.test.js, a host of its own. --- */
} catch (err) {
  fail(err);
} finally {
  await finish({ log: app.log, root: ROOT, cleanup: app.stop });
}
