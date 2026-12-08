/**
 * The rules that let Next live in a window of Cronum Work's one-document shell beside other
 * modules (mount(root, ctx), suite-core's window manager), read off the source: importing it
 * starts nothing, everything it starts on the page goes when it is taken away, it searches its
 * own parts inside its root, and its routes go through place.js. A slip in any of them works on
 * Next's own page and breaks only in the shell, where nobody would see it in a test of the app.
 *
 * boot.js is the standalone page's entry (index.html): what it does is the page's, never the
 * shell's, so these rules leave it alone. So is shared-page.js, the entry of another page, a
 * project's public page (shared.html), which the app never imports nor the shell mounts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS = path.join(ROOT, 'public', 'js');
const read = (file) => readFileSync(path.join(JS, file), 'utf8');
/** Every module main.js may import: boot.js and the public page's shared-page.js are the ones it doesn't. */
const PAGES = ['boot.js', 'shared-page.js', 'app-version.js'];
const MODULES = readdirSync(JS).filter((f) => f.endsWith('.js') && !PAGES.includes(f));

/**
 * The source without its comments (a `//` after code or alone on its line, and every block), its
 * lines where they were so a failure names the right one.
 */
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
  .replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');

/** The call that starts at `open` (the index of its `(`), whole: its arguments until the `)` that closes it. */
function callAt(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** `line` of `file`, numbered, for a failure to say where. */
const where = (file, source, index) => `${file}:${source.slice(0, index).split('\n').length}`;

test('Importing Next does nothing: no statement runs at the top of any module, no effect in an initialiser', () => {
  const STATEMENT = /^(?:import\b|export\b|const\b|let\b|var\b|function\b|async function\b|class\b|[}\])]|$)/;
  const EFFECT = /\b(?:window|document|localStorage|sessionStorage|navigator)\.|addEventListener|setTimeout|setInterval|requestAnimationFrame|\bfetch\(|matchMedia|new (?:Resize|Mutation|Intersection)Observer|^\s*(?:export\s+)?(?:const|let|var)\s+[^=]+=\s*await\b/;
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    const lines = source.split('\n');
    let inTemplate = false;
    lines.forEach((line, i) => {
      // A template literal over several lines: its lines are text, not statements.
      const ticks = (line.match(/`/g) || []).length;
      const starting = inTemplate;
      if (ticks % 2) inTemplate = !inTemplate;
      if (starting || /^\s/.test(line)) return;
      if (!STATEMENT.test(line)) found.push(`${file}:${i + 1} runs on import: ${line.trim()}`);
      // A declaration whose value is worked out by touching the page (or waiting for it).
      else if (/^(?:export\s+)?(?:const|let|var)\b/.test(line) && !/=>|\bfunction\b/.test(line) && EFFECT.test(line)) {
        found.push(`${file}:${i + 1} touches the page on import: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(found, []);
});

test('main.js exports mount() and nothing starts it but boot.js, which index.html loads', () => {
  const main = read('main.js');
  assert.match(main, /^export function mount\(root, ctx = null\)/m);
  assert.doesNotMatch(main, /^(?:mount|start)\(/m);
  const boot = read('boot.js');
  assert.match(boot, /import \{ mount \} from '\.\/main\.js';/);
  assert.match(boot, /^mount\(document\.body, null\);/m);
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /<script type="module" src="js\/boot\.js"><\/script>/);
  assert.doesNotMatch(html, /src="js\/main\.js"|id="bubble"/);
  // The worker keeps both for offline, under a version of its own so the new shell is fetched.
  const sw = readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(sw, /'js\/boot\.js',/);
  assert.match(sw, /'js\/place\.js',/);
});

test('Every listener on the window, the document or a media query goes with the mount (a signal)', () => {
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    for (const m of source.matchAll(/(?:\bwindow|\bdocument|darkScheme\(\)|matchMedia\([^)]*\)|visualViewport)\.addEventListener\(/g)) {
      const call = callAt(source, m.index + m[0].length - 1);
      if (!/\bsignal\b/.test(call)) found.push(`${where(file, source, m.index)} ${call.slice(0, 60)}`);
    }
  }
  assert.deepEqual(found, []);
});

test('Its keyboard shortcuts act only while its window has the focus', () => {
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    for (const m of source.matchAll(/(?:\bwindow|\bdocument)\.addEventListener\(\s*'key(?:down|up|press)'/g)) {
      const call = callAt(source, m.index + m[0].indexOf('('));
      if (!/place\.active/.test(call)) found.push(where(file, source, m.index));
    }
  }
  assert.deepEqual(found, []);
});

test('Its own parts are searched for inside its root, never by id in the page', () => {
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    for (const m of source.matchAll(/getElementById\(|querySelector(?:All)?\(\s*['"`]#|\$\$?\(\s*['"`]#|closest\(\s*['"`]#/g)) {
      found.push(`${where(file, source, m.index)} ${m[0]}`);
    }
  }
  assert.deepEqual(found, []);
});

test('Its dialogs open in its root, not in the page’s body', () => {
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    for (const m of source.matchAll(/document\.body\.(?:append|appendChild|prepend|insertBefore)\(/g)) {
      found.push(where(file, source, m.index));
    }
  }
  assert.deepEqual(found, []);
});

test('Only place.js reads or moves the address: no location or history anywhere else', () => {
  const found = [];
  for (const file of MODULES.filter((f) => f !== 'place.js')) {
    const source = code(read(file));
    for (const m of source.matchAll(/\blocation\.[a-z]|\bhistory\.(?:pushState|replaceState|back|forward|go|state)\b|\bonhashchange\b|'hashchange'|'popstate'/gi)) {
      found.push(`${where(file, source, m.index)} ${m[0]}`);
    }
  }
  assert.deepEqual(found, []);
});

test('What it keeps in the browser is named after it (next.)', () => {
  const found = [];
  for (const file of MODULES) {
    const source = code(read(file));
    // A key written out, or a constant of the same file that holds it (`LINES`).
    for (const m of source.matchAll(/(?:readStored|writeStored|removeStored|localStorage\.(?:getItem|setItem|removeItem))\(\s*(?:'([^']*)'|([A-Z_]+)\b)/g)) {
      const key = m[1] ?? source.match(new RegExp(`const ${m[2]} = '([^']*)'`))?.[1];
      if (!key?.startsWith('next.')) found.push(`${where(file, source, m.index)} ${key ?? m[2]}`);
    }
  }
  assert.deepEqual(found, []);
});

test('Its steps, branches and projects are drop places for Cronum Work’s links, with the refs of server/cards.js', () => {
  const graph = read('graph.js');
  assert.match(graph, /'data-ref': `next:branch:\$\{branch\.id\}`/);
  assert.match(graph, /'data-ref': `next:step:\$\{entry\.id\}`/);
  // The card of a pending step is that step; the dots of a lane are its branch.
  assert.match(graph, /\.\.\.\(branch\.tip\?\.next \? stepRef\(branch\.tip\) : branchRef\(branch, project\)\)/);
  assert.match(graph, /class: `graph__dot[^`]*`,[\s\S]{0,120}\.\.\.branchRef\(branch, project\)/);
  assert.match(read('project.js'), /\.\.\.stepRef\(e\)/);
  assert.match(read('board.js'), /'data-ref': `next:project:\$\{p\.id\}`/);
  // Every kind named here is one the server can read back as a card.
  const cards = readFileSync(path.join(ROOT, 'server', 'cards.js'), 'utf8');
  for (const kind of ['step', 'branch', 'project']) assert.match(cards, new RegExp(`^  ${kind}: \\{`, 'm'));
});

test('What the kit draws for Next (sign-in, Settings, the frame) goes in its root, and the shell’s address is left alone', () => {
  const main = code(read('main.js'));
  assert.match(main, /signIn\(\{[^\n]*\broot: place\.root\b/);
  // Settings hang where the kit puts them, on the page's body: Next's own on its own page; no root of Next's (the kit ignores one).
  assert.doesNotMatch(main.slice(main.indexOf('openNextSettings({'), main.indexOf('});', main.indexOf('openNextSettings({'))), /\broot:/);
  assert.match(main, /createShell\(\{[\s\S]*?\broot: place\.root\b[\s\S]*?\bembedded: place\.embedded\b/);
  // `?verify=` is Next's own page's: in a window the address is the shell's.
  assert.match(main, /if \(!place\.embedded\) await confirmEmailFromLink\(\)/);
  // A window gone before Next was drawn (its signal already aborted) starts nothing.
  assert.match(main, /if \(ctx\?\.signal\?\.aborted\) \{[\s\S]{0,120}unmount\(\);/);
});

test('In a window the account’s theme is the shell’s: Next applies it only on its own page, the person’s choice still goes to the shell', () => {
  const main = code(read('main.js'));
  // The kit's way (app-start.js applyAppTheme), with Next's place: in a window, told to the shell.
  assert.match(main, /const applyTheme = \(theme\) => applyAppTheme\('next', theme, place\);/);
  assert.doesNotMatch(main, /dataset\.theme =|writeStored\('next\.theme'/);
  // The account's, from the server's answer as Next starts and when the account changes: never in a
  // window, where the shell has it already (and follows it on every change).
  const calls = [...main.matchAll(/^.*\bapplyTheme\(user\.theme\).*$/gm)].map((m) => m[0].trim());
  assert.equal(calls.length, 2, calls.join(' | '));
  for (const line of calls) assert.equal(line, 'if (user.theme && !place.embedded) applyTheme(user.theme);');
  // What the person chooses in Settings: applyTheme as Settings' option, which tells the shell.
  assert.match(main, /openNextSettings\(\{\s*app: APP, start, live, updates, applyTheme,/);
});

test('The window’s name is the view’s, in the person’s language: none before the frame, and the shell told when it changes', () => {
  const main = code(read('main.js'));
  // Asked for at mount(), before the dictionary and the project: the shell names the window after Next.
  assert.match(main, /function viewTitle\(\) \{\s*if \(!shell\) return null;/);
  // Every drawing (the frame in its language, a route, a project loaded) ends telling the shell, once per change.
  assert.match(main, /function render\(\) \{[\s\S]*?paintOffline\(\);\s*retitle\(\);\s*\}/);
  assert.match(main, /function retitle\(\) \{\s*const title = viewTitle\(\);\s*if \(title === titled\) return;\s*titled = title;\s*place\.retitle\(\);/);
  // Mounted again, the shell hears the name of the new mount even if it is the same.
  assert.match(main, /export function mount\([\s\S]*?titled = null;[\s\S]*?placeIn\(/);
});
