/**
 * Next as a module of a host (suite-core host.js), the way Cronum Work runs it: scripts/as-module.js
 * mounts it at /next/ in a bare host with the host's database, sign-in and links at the root.
 * Its page, manifest, service worker files and API under /next/, the cards it gives the links, and
 * its rows in the host's database. Moved out of the smoke test (section 17), checks unchanged.
 */
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHarness, startApp, client } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Next as a module of a host, at /next/', async (t) => {
  const { check, assertPassed } = createHarness();
  const app = await startApp(path.join(ROOT, 'scripts', 'as-module.js'), {
    prefix: 'next-host-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(app.stop);
  const hoDir = app.dataDir;
  check('Starts inside a host', !app.down, `${app.down}\n${app.log}`);
  assertPassed('The host did not start');

  const ho = client(app.base, { cookieName: 'host_sid' });
  const home = await ho('GET', '/');
  check('The host opens on Next', home.status === 302 && home.headers.get('location') === '/next/', home.headers.get('location'));
  const page = await ho('GET', '/next/');
  check('…its page, at /next/', page.status === 200 && /data-app="next"/.test(page.data));
  const hoManifest = await ho('GET', '/next/manifest.webmanifest');
  check('…its manifest, at its place (start, scope and icons under /next/)',
    hoManifest.data.start_url === '/next/' && hoManifest.data.scope === '/next/'
    && hoManifest.data.icons.every((i) => i.src.startsWith('/next/icons/')), JSON.stringify(hoManifest.data));
  const shellFiles = [...readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8').matchAll(/^\s+'([^']+)',$/gm)].map(([, url]) => url);
  const missing = [];
  for (const file of ['sw.js', 'suite/sw-core.js', 'suite/base.js', ...shellFiles]) {
    if ((await ho('GET', `/next/${file.replace(/^\.\//, '')}`)).status !== 200) missing.push(file);
  }
  check('…and everything its service worker keeps, the kit included', missing.length === 0, missing.join(', '));
  check('…its texts', (await ho('GET', '/next/i18n/es.json')).status === 200);
  const embeddable = await ho('GET', '/next/shared.html');
  check('Its public page may be embedded by any site, and nothing else of it',
    embeddable.status === 200 && /frame-ancestors \*/.test(embeddable.headers.get('content-security-policy'))
    && embeddable.headers.get('x-frame-options') === null
    && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy')), embeddable.headers.get('content-security-policy'));
  const hoLogin = await ho('POST', '/next/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Signing in from Next signs in to the host', hoLogin.status === 200 && Boolean(ho.cookie));
  const hoMade = await ho('POST', '/next/api/projects', { name: 'In the host', done: 'Mounted', next: 'Use it' });
  const hoList = await ho('GET', '/next/api/projects');
  check('Its API answers under /next/', hoMade.status === 201
    && Array.isArray(hoList.data) && hoList.data.some((p) => p.name === 'In the host'), JSON.stringify(hoList.data).slice(0, 300));
  check('…and the root’s doesn’t have its routes', (await ho('GET', '/api/projects')).status === 404);
  // Its page names what it asks first, so it comes with the code (suite-core page-hints.js):
  // who it is and the board, at the very address the board asks for (api.js, projects()).
  const hints = (await ho('GET', '/next/')).headers.get('link') || '';
  const boardUrl = '/api/projects?status=open&limit=40&days=60';
  const boardAsked = /projects: \(status = 'open', limit = 40, days = 60\) =>\s*GET\(`\/api\/projects\?status=\$\{encodeURIComponent\(status\)\}&limit=\$\{limit\}&days=\$\{days\}`\)/
    .test(readFileSync(path.join(ROOT, 'public', 'js', 'api.js'), 'utf8'));
  const preloaded = await ho('GET', `/next${boardUrl}`);
  check('Its page brings who is signed in and the board with it, at the address the board asks for',
    hints.includes('</next/api/auth/me>; rel=preload; as=fetch') && hints.includes(`</next${boardUrl}>; rel=preload; as=fetch`)
    && boardAsked && preloaded.status === 200 && Array.isArray(preloaded.data), hints);

  // Links (suite-core links.js, Cronum Work): what a step, a branch and a project look like
  // to the other modules. A bare host with Next alone links Next's things with each other,
  // which is enough to try each card.
  const kinds = (await ho('GET', '/api/modules')).data?.modules?.[0]?.links;
  check('Links: the host knows a step can be linked and added, a branch and a project linked',
    kinds?.step?.creates === true && kinds?.branch?.creates === false && kinds?.project?.creates === false, JSON.stringify(kinds));
  const madeId = hoMade.data?.id;
  const mainTip = () => hoMade.data?.branches?.find((b) => b.is_main)?.tip?.id;
  const stepRef = `next:step:${mainTip()}`;
  const toProject = await ho('POST', '/api/links', { from: stepRef, to: `next:project:${madeId}` });
  check('…a step linked with its project shows the project’s card, opening at the project',
    toProject.status === 201 && toProject.data.link.item.title === 'In the host' && toProject.data.link.item.url === `/next/#/p/${madeId}`,
    JSON.stringify(toProject.data));
  const found = await ho('GET', '/api/links/search?module=next&type=step&q=use');
  check('…its search finds the pending steps, and offers the projects to add one to',
    found.data?.items?.some((c) => c.title === 'Use it' && c.state === 'open' && c.where === 'In the host')
    && found.data?.places?.some((p) => p.name === 'In the host'), JSON.stringify(found.data).slice(0, 300));
  const added = await ho('POST', '/api/links/new', {
    from: `next:project:${madeId}`, module: 'next', type: 'step', data: { title: 'Asked from elsewhere', place: String(madeId) },
  });
  const addedId = Number(added.data?.link?.item?.ref?.split(':')[2]);
  const withBranch = (await ho('GET', `/next/api/projects/${madeId}`)).data;
  const addedBranch = withBranch?.branches?.find((b) => b.tip?.id === addedId);
  check('…"Add to Next" opens a branch of the project with it as its step, leaving the main line’s as it was',
    added.status === 201 && added.data.link.item.where === 'In the host › Asked from elsewhere'
    && added.data.link.item.url === `/next/#/p/${madeId}/s/${addedId}` && addedBranch?.status === 'open'
    && withBranch.branches.find((b) => b.is_main)?.tip?.next === 'Use it', JSON.stringify(added.data));
  const logged = await ho('POST', `/next/api/projects/${madeId}/entries`, {
    branch_id: withBranch.branches.find((b) => b.is_main)?.id, done: 'Used', next: 'Use it more',
  });
  const afterLog = (await ho('GET', `/api/links?ref=next:project:${madeId}`)).data?.links;
  check('…logging the step makes it done in its links', (await ho('GET', `/api/links?ref=${stepRef}`)).data?.links?.length === 1
    && (await ho('POST', '/api/links', { from: `next:project:${madeId}`, to: stepRef })).data?.link?.item?.state === 'done',
    JSON.stringify([logged.status, logged.data, afterLog]));
  await ho('PATCH', `/next/api/branches/${addedBranch?.id}`, { status: 'abandoned', note: 'Not needed.' });
  const closed = (await ho('GET', `/api/links?ref=next:project:${madeId}`)).data?.links?.find((l) => l.item.ref === `next:step:${addedId}`);
  check('…a branch abandoned with its step pending shows it cancelled', closed?.item.state === 'cancelled', JSON.stringify(closed));
  // "Done together" both ways: a step completed from the other side of a link is logged, as
  // a task ticked in Tasks logs it, and nothing goes round. Here both sides are Next's steps.
  const mainNow = (await ho('GET', `/next/api/projects/${madeId}`)).data?.branches?.find((b) => b.is_main);
  const twin = await ho('POST', '/api/links/new', {
    from: `next:step:${mainNow?.tip?.id}`, module: 'next', type: 'step', together: true,
    data: { title: 'Logged with it', place: String(madeId) },
  });
  const twinId = Number(twin.data?.link?.item?.ref?.split(':')[2]);
  const loggedMain = await ho('POST', `/next/api/projects/${madeId}/entries`, {
    branch_id: mainNow?.id, done: 'Used more', next: 'Keep using it',
  });
  const twinBranch = (await ho('GET', `/next/api/projects/${madeId}`)).data?.branches?.find((b) => b.name === 'Logged with it');
  check('…a step linked «done together» is logged when the other side is done, once, with its own title',
    twin.status === 201 && loggedMain.status === 201 && twinBranch?.tip?.id !== twinId
    && twinBranch?.tip?.done_title === 'Logged with it' && twinBranch?.tip?.next === ''
    && (await ho('GET', `/api/links?ref=next:step:${twinId}`)).data?.links?.[0]?.item?.state === 'done',
    JSON.stringify([twin.status, twin.data, loggedMain.status, twinBranch]));

  // The host's accounts are every module's, so one users.prefs per person, where Tasks,
  // Projects and Notes keep theirs too. This bare host has Next alone: the other modules' keys
  // are put in the row as they would leave them, and a preference saved from Next keeps them.
  const hoPrefs = (prefs) => {
    const db = new DatabaseSync(path.join(hoDir, 'host.db'));
    try {
      if (prefs !== undefined) db.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
      return JSON.parse(db.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
    } finally {
      db.close();
    }
  };
  hoPrefs({ ...hoPrefs(), default_list_id: 3, default_view: 'gantt', sort: 'title' });
  const hoSaved = await ho('PATCH', '/next/api/me', { prefs: { lang: 'fr' } });
  const hoRow = hoPrefs();
  check('A preference saved from Next keeps the other modules’ in the person’s row of the host',
    hoSaved.status === 200 && hoSaved.data.user?.prefs?.lang === 'fr' && hoRow.lang === 'fr'
    && hoRow.default_list_id === 3 && hoRow.default_view === 'gantt' && hoRow.sort === 'title', JSON.stringify(hoRow));
  const hoDb = new DatabaseSync(path.join(hoDir, 'host.db'));
  const scopes = hoDb.prepare('SELECT DISTINCT scope FROM schema_migrations').all().map((r) => r.scope).sort();
  const hoRows = hoDb.prepare("SELECT COUNT(*) AS n FROM next_projects WHERE name = 'In the host'").get().n;
  hoDb.close();
  check('Its tables and migrations live in the host’s database, under its own scope',
    scopes.join() === 'host,next,suite' && hoRows === 1, scopes.join());
  assertPassed(`checks failed; the server's log:\n${app.log}\n`);
});
