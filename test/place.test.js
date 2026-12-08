/**
 * place.js: where Next's routes live. On its own page they are the page's hash, moved with the
 * browser's history as always; in a window of Cronum Work's shell they are the window's, told to
 * and by the shell through its ctx, and the page's address is never touched.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
// place.js is the kit's createPlace, which it imports from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';

/** A page of its own: its address, its history and its listeners, as much as place.js reads. */
function fakePage(hash = '') {
  const listeners = [];
  const page = {
    replaced: [],
    reloaded: 0,
    listeners,
    location: {
      href: `https://next.example/${hash}`,
      get hash() { return hash; },
      set hash(next) {
        hash = next;
        for (const l of listeners.filter((x) => x.type === 'hashchange' && !x.signal?.aborted)) l.fn();
      },
      reload: () => { page.reloaded += 1; },
    },
    history: { replaceState: (state, title, url) => { page.replaced.push(url); } },
    addEventListener: (type, fn, { signal } = {}) => listeners.push({ type, fn, signal }),
  };
  return page;
}

/** The shell's side of a window: what Next tells it, and a way to move the window's route as the shell would. */
function fakeShell(route = '') {
  const routeFns = [];
  const shell = {
    route,
    navigated: [],
    focused: true,
    ctx: {
      embedded: true,
      module: 'next',
      base: '/next/',
      route: () => shell.route,
      navigate: (next, { replace = false } = {}) => {
        shell.navigated.push({ route: next, replace });
        shell.route = next;
      },
      onRoute: (fn, { signal } = {}) => routeFns.push({ fn, signal }),
      active: () => shell.focused,
      services: { theme: { current: () => 'dark', set: () => {} } },
    },
    /** The shell's Back, or a link from another window: the route moves under Next. */
    move(next) {
      shell.route = next;
      for (const r of routeFns.filter((x) => !x.signal?.aborted)) r.fn(next);
    },
  };
  return shell;
}

let place;
let placeIn;
let page;
beforeEach(async () => {
  page = fakePage('#/p/12');
  globalThis.window = page;
  globalThis.document = { body: { tag: 'body' } };
  ({ place, placeIn } = await import('../public/js/place.js'));
});

test('On its own page, the route is the page’s hash, and moving it is the browser’s', () => {
  placeIn(document.body, null);
  assert.equal(place.embedded, false);
  assert.equal(place.root, document.body);
  assert.equal(place.active, true);
  assert.equal(place.services, null);
  assert.equal(place.hash, '#/p/12');
  const seen = [];
  const watching = new AbortController();
  place.watch((route) => seen.push(route), { signal: watching.signal });
  place.hash = '#/overview';
  assert.equal(page.location.hash, '#/overview');
  assert.deepEqual(seen, ['#/overview']);
  // The shell would send it somewhere: on its own it is the same as going there.
  place.open('#/p/3');
  assert.deepEqual(seen, ['#/overview', '#/p/3']);
  // Said again without a step back to it: no `hashchange`, so no new view.
  place.replace('#/p/3');
  assert.deepEqual(page.replaced, ['#/p/3']);
  assert.deepEqual(seen, ['#/overview', '#/p/3']);
  watching.abort();
  place.hash = '#/';
  assert.deepEqual(seen, ['#/overview', '#/p/3']);
  place.reload();
  assert.equal(page.reloaded, 1);
});

test('…and Settings asked for from another module’s (`?settings=`) are read off its address', () => {
  placeIn(document.body, null);
  assert.equal(place.asksSettings, false);
  page.location.href = 'https://next.example/?settings=line#/';
  assert.equal(place.asksSettings, true);
});

test('In a window of Cronum Work, the route is the window’s and the page’s address is left alone', () => {
  const shell = fakeShell('#/p/7');
  const root = { tag: 'window' };
  const mounted = new AbortController();
  placeIn(root, shell.ctx, { signal: mounted.signal });
  assert.equal(place.embedded, true);
  assert.equal(place.root, root);
  assert.equal(place.hash, '#/p/7');
  assert.equal(place.services, shell.ctx.services);
  page.location.href = 'https://work.example/w/?settings=line';
  assert.equal(place.asksSettings, false, 'the shell’s page asks nothing of Next');

  const seen = [];
  place.watch((route) => seen.push(route), { signal: mounted.signal });
  // Next moves itself: the shell is told, and Next follows at once (the shell doesn't echo it).
  place.hash = '#/overview';
  assert.deepEqual(shell.navigated, [{ route: '#/overview', replace: false }]);
  assert.deepEqual(seen, ['#/overview']);
  assert.equal(place.hash, '#/overview');
  // The shell moves it (Back): told once, even if the shell says it twice.
  shell.move('#/p/7');
  shell.move('#/p/7');
  assert.deepEqual(seen, ['#/overview', '#/p/7']);
  // A route said again without a new view (a card opened from a link, then the project's own).
  place.replace('#/p/7/b/2');
  assert.deepEqual(shell.navigated.at(-1), { route: '#/p/7/b/2', replace: true });
  assert.deepEqual(seen, ['#/overview', '#/p/7']);
  assert.equal(place.hash, '#/p/7/b/2');
  // The handle's open(route): followed, and the shell told only when it doesn't know it yet.
  const told = shell.navigated.length;
  shell.route = '#/p/9';
  place.open('#/p/9');
  assert.equal(shell.navigated.length, told);
  assert.deepEqual(seen, ['#/overview', '#/p/7', '#/p/9']);
  place.open('#/');
  assert.deepEqual(shell.navigated.at(-1), { route: '#/', replace: false });
  assert.deepEqual(seen, ['#/overview', '#/p/7', '#/p/9', '#/']);

  assert.equal(page.location.hash, '#/p/12', 'the page’s hash is never the window’s');
  assert.deepEqual(page.replaced, []);
  assert.equal(page.listeners.length, 0);
});

test('…the keyboard is Next’s only while its window has the focus', () => {
  const shell = fakeShell();
  placeIn({}, shell.ctx);
  assert.equal(place.active, true);
  shell.focused = false;
  assert.equal(place.active, false);
});

test('…its name changed, the shell is told to ask title() again; a shell without retitle, and its own page, hear nothing', () => {
  const shell = fakeShell('#/p/25');
  let asked = 0;
  shell.ctx.retitle = () => { asked += 1; };
  placeIn({}, shell.ctx);
  place.retitle();
  assert.equal(asked, 1);
  // A shell from before retitle: nothing to tell, and nothing breaks.
  placeIn({}, fakeShell('#/').ctx);
  assert.doesNotThrow(() => place.retitle());
  placeIn(document.body, null);
  assert.doesNotThrow(() => place.retitle());
  assert.equal(asked, 1);
});

test('…and once taken away, nothing it watched hears the window move', () => {
  const shell = fakeShell('#/');
  const mounted = new AbortController();
  placeIn({}, shell.ctx, { signal: mounted.signal });
  const seen = [];
  place.watch((route) => seen.push(route), { signal: mounted.signal });
  mounted.abort();
  shell.move('#/p/1');
  place.watch((route) => seen.push(route), { signal: mounted.signal });
  shell.move('#/p/2');
  assert.deepEqual(seen, []);
});

test('Mounted again in another window, it starts from that window’s route with no watcher of before', () => {
  const first = fakeShell('#/p/1');
  placeIn({}, first.ctx);
  const seen = [];
  place.watch((route) => seen.push(`first ${route}`));
  const second = fakeShell('#/overview');
  placeIn({}, second.ctx);
  assert.equal(place.hash, '#/overview');
  place.watch((route) => seen.push(`second ${route}`));
  second.move('#/p/5');
  assert.deepEqual(seen, ['second #/p/5']);
});

test('Newer code took over the page: Next asks the shell before importing late', () => {
  // On its own page there is no shell to ask; a shell from before lateCode() isn't late either.
  placeIn(document.body, null);
  assert.equal(place.lateCode, false);
  placeIn({}, fakeShell('#/').ctx);
  assert.equal(place.lateCode, false);
  // The shell says what it knows, each time it is asked.
  let late = false;
  const shell = fakeShell('#/');
  shell.ctx.lateCode = () => late;
  placeIn({}, shell.ctx);
  assert.equal(place.lateCode, false);
  late = true;
  assert.equal(place.lateCode, true);
});
