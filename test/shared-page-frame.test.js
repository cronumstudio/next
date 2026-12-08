/**
 * A project's public page (public/js/shared-page.js) as a visitor sees it, in every state, drawn in
 * the board's fake page (board-dom.js) with no catalog (each text shows its key): the bar over it
 * with the way to start one's own (where the install names one: its config's signup_url), the
 * foot with Cronum's brand, the page that isn't there, the
 * page that couldn't load with its retry, a frame its owner's plan doesn't allow, and the page
 * embedded, without the bar and the foot, its links opening outside the frame. What it asks the
 * server, and what each answer draws. (Reading it again every minute: shared-page.test.js.)
 *
 *   node --test test/shared-page-frame.test.js
 */
import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { drawn } from '../server/suite/test/public-page-dom.js';

const SCRIPT = new URL('../public/js/shared-page.js', import.meta.url);
const ORIGIN = 'https://work.example';
const PATH = '/next/shared.html';
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

let board;
let opened = 0;

/**
 * The page opened afresh at its address, its server answering `answer` and naming `signup` as the
 * install's sign-up address (null: none): → what it drew.
 */
async function open({ answer, embed = false, framed = false, token = 'a-page-link', signup = WORK } = {}) {
  opened += 1;
  const search = `?p=${encodeURIComponent(token)}${embed ? '&embed=1' : ''}`;
  Object.assign(globalThis.location, { href: `${ORIGIN}${PATH}${search}`, origin: ORIGIN, pathname: PATH, search });
  window.self = window;
  window.top = framed ? {} : window;
  window.scrollY = 0;
  const page = document.createElement('main');
  page.setAttribute('class', 'sp');
  page.setAttribute('aria-busy', 'true');
  document.body.replaceChildren(page);
  document.getElementById = (id) => (id === 'page' ? page : null);
  document.head = document.createElement('head');
  document.documentElement.removeAttribute('class');
  document.title = 'Next';
  const asked = [];
  board.routes.clear();
  board.routes.set('/next/api/auth/config', { signup_url: signup });
  board.routes.set(/^\/next\/api\/public\//, (route, request) => {
    asked.push({ route, ...request });
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    return answer;
  });
  await import(`${SCRIPT.href}?open=${opened}`);
  await settle();
  return {
    page,
    parts: page.children.map(drawn),
    html: page.children.map(drawn).join(''),
    title: document.title,
    htmlClass: document.documentElement.getAttribute('class') || '',
    head: drawn(document.head),
    busy: page.hasAttribute('aria-busy'),
    asked,
  };
}

const WORK = 'https://cronumstudio.com/work';
const BAR = '<header class="sp-bar">'
  + `<a aria-label="shared.bar.brand" class="sp-bar__brand" href="${WORK}" rel="noopener">`
  + '<img alt="" height="22" src="icons/favicon.svg?v=2" width="22"></img><span class="sp-bar__name">shared.bar.brand</span></a>'
  + '<span class="sp-bar__pitch">shared.bar.pitch</span>'
  + `<a class="sp-bar__cta" href="${WORK}" rel="noopener">kit.public.startFree</a></header>`;
const FOOT = '<footer class="sp-foot">'
  + '<span class="sp-foot__made"><img alt="" height="18" src="icons/favicon.svg?v=2" width="18"></img>shared.made</span>'
  + `<a class="sp-foot__link" href="${WORK}" rel="noopener">shared.makeYours</a></footer>`;
const GONE = '<div class="sp-gone"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<h1>kit.public.goneTitle</h1><p>errors.public_not_found</p></div>';
const FAILED = '<div class="sp-gone"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<h1>shared.failedTitle</h1><p>shared.failedText</p>'
  + '<button class="kit-btn kit-btn--primary" on="click" type="button">kit.retry</button></div>';
const REFUSED = '<div class="sp-gone sp-not-here"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<p>kit.public.cantEmbed</p>'
  + `<a class="kit-btn kit-btn--primary" href="${ORIGIN}${PATH}?p=a-page-link" rel="noopener" target="_blank">kit.public.openPage</a></div>`;

const PROJECT = {
  project: { id: 1, name: 'Garden', icon: '🌱', color: 'olive', status: 'active', created_at: '2026-10-01T10:00:00.000Z', last_activity_at: '2026-11-01T10:00:00.000Z', owner: 'Ana', entries_count: 1, steps_count: 1 },
  branches: [{ id: 10, name: null, is_main: true, status: 'open', parent_id: null, fork_entry_id: null, entries_count: 1, created_at: '2026-10-01T10:00:00.000Z', closed_at: null, last_at: '2026-11-01T10:00:00.000Z', next: 'Plant the beans', next_summary: null, tip: { id: 100, branch_id: 10, date: '2026-11-01T10:00:00.000Z', done_title: 'Beds dug', done: '', next: 'Plant the beans', next_summary: '' } }],
  entries: [{ id: 100, branch_id: 10, date: '2026-11-01T10:00:00.000Z', done_title: 'Beds dug', done: '', next: 'Plant the beans', next_summary: '' }],
};
const opensOutside = (shown) => shown.htmlClass === 'sp-embedded' && shown.head === '<head><base target="_blank"></base></head>';

before(() => {
  // Its reading every minute never runs here: each open starts the page again.
  mock.timers.enable({ apis: ['setInterval'] });
  board = installBoardDom();
  document.addEventListener = () => {};
});

test('it asks the project by the token of its address, without cookies or a cache', async () => {
  const shown = await open({ answer: PROJECT, token: 'the token' });
  assert.deepEqual(shown.asked.map((a) => a.route), ['/next/api/public/the%20token']);
  assert.equal(shown.busy, false, 'no longer loading');
});

test('there: the bar, the project and its views, the foot; the tab says the project, in its hue', async () => {
  const shown = await open({ answer: PROJECT });
  assert.equal(shown.parts.length, 4);
  assert.equal(shown.parts[0], BAR);
  assert.match(shown.parts[1], /^<header class="sp-hero">/);
  assert.match(shown.parts[2], /^<div class="sp-views" data-view="steps">/);
  assert.equal(shown.parts[3], FOOT);
  assert.equal(shown.title, '🌱 Garden');
  assert.equal(shown.page.style.getPropertyValue('--project'), 'var(--hue-olive)');
  assert.equal(shown.htmlClass, '');
  assert.equal(shown.head, '<head></head>');
});

test('embedded (`embed=1`, or framed without it): the project alone, asked with embed=1, its links outside the frame', async () => {
  for (const how of [{ embed: true }, { framed: true }]) {
    const shown = await open({ answer: PROJECT, ...how });
    assert.deepEqual(shown.asked.map((a) => a.route), ['/next/api/public/a-page-link?embed=1']);
    assert.equal(shown.parts.length, 2);
    assert.match(shown.parts[0], /^<header class="sp-hero">/);
    assert.ok(!shown.html.includes('sp-bar') && !shown.html.includes('sp-foot'), 'no bar, no foot');
    assert.ok(opensOutside(shown));
  }
});

test('not there (404, another 403, an answer without the project): said as a page that isn’t there', async () => {
  for (const answer of [{ httpStatus: 404, body: { error: 'public_not_found' } }, { httpStatus: 403, body: { error: 'forbidden' } }, { nothing: true }]) {
    const shown = await open({ answer });
    assert.deepEqual(shown.parts, [BAR, GONE, FOOT], JSON.stringify(answer));
    assert.equal(shown.title, 'kit.public.goneTitle');
  }
  const framed = await open({ embed: true, answer: { httpStatus: 404, body: {} } });
  assert.deepEqual(framed.parts, [GONE], 'embedded: no bar, no foot');
});

test('no network, a 5xx, a 429: it couldn’t load, with a retry that reads it again; never that it is gone', async () => {
  for (const answer of ['offline', { httpStatus: 503, body: { error: 'unavailable' } }, { httpStatus: 429, body: { error: 'rate_limited' } }]) {
    const shown = await open({ answer });
    assert.deepEqual(shown.parts, [BAR, FAILED, FOOT], JSON.stringify(answer));
    assert.equal(shown.title, 'Next', 'the tab keeps its title');
  }
  const framed = await open({ embed: true, answer: 'offline' });
  assert.deepEqual(framed.parts, [FAILED], 'embedded: no bar, no foot');
  board.routes.clear();
  board.routes.set(/^\/next\/api\/public\//, () => PROJECT);
  framed.page.querySelector('button').dispatch('click');
  await settle();
  assert.match(drawn(framed.page.children[0]), /^<header class="sp-hero">/, 'the retry draws the project');
});

test('framed where the owner’s plan doesn’t embed: only the way to the page itself, and the foot', async () => {
  const shown = await open({ embed: true, answer: { httpStatus: 403, body: { error: 'embed_not_allowed' } } });
  assert.deepEqual(shown.parts, [REFUSED, FOOT]);
  assert.equal(shown.title, 'Next', 'the tab keeps its title');
  assert.ok(opensOutside(shown));
});

test('an install that names no sign-up address: the bar and the foot invite no one', async () => {
  const shown = await open({ answer: PROJECT, signup: null });
  assert.equal(shown.parts[0], BAR.replace(/<a class="sp-bar__cta"[^]*?<\/a>/, ''));
  assert.equal(shown.parts[3], FOOT.replace(/<a class="sp-foot__link"[^]*?<\/a>/, ''));
});
