/**
 * A project's and a group's colour and a project's icon are the kit's, the same as in every
 * module, Next keeping names; and how long a branch has gone still,
 * said in words, reads: the vivid --fresh, --stalled and --stuck stay for lines, dots
 * and borders, the words take the kit's tokens, which suite-core's web-kit.test.js measures.
 *
 *   node --test test/palette.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../server/suite/tools/web-resolve.mjs';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-palette-'));
const read = (...parts) => fs.readFileSync(new URL(`../${parts.join('/')}`, import.meta.url), 'utf8');
const { KIT_COLOR_NAMES } = await import('../server/suite/web/palette.js');
const util = await import('../public/js/util.js');
const { PROJECT_COLORS } = await import('../server/store.js');

test('the colours are the kit\'s names but green, and magenta from before; the server takes the same', () => {
  assert.deepEqual(util.LEFT_OUT, ['green']);
  assert.deepEqual(util.PROJECT_COLORS, [...KIT_COLOR_NAMES.filter((n) => n !== 'green'), 'magenta']);
  assert.deepEqual(PROJECT_COLORS, util.PROJECT_COLORS, 'util.js and store.js agree');
});

test('each name is painted by the theme: the kit\'s token, magenta its own in light and dark', () => {
  const css = read('public', 'css', 'styles.css');
  const root = /^:root \{([\s\S]*?)\n\}/m.exec(css)[1];
  const dark = /^:root\[data-theme="dark"\] \{([\s\S]*?)\n\}/m.exec(css)[1];
  for (const name of util.PROJECT_COLORS.filter((n) => n !== 'magenta')) {
    assert.match(root, new RegExp(`--hue-${name}: var\\(--kit-color-${name}\\);`), name);
    assert.doesNotMatch(dark, new RegExp(`--hue-${name}:`), `${name}: its dark step is the kit's`);
  }
  assert.match(root, /--hue-magenta: #b8457a;/);
  assert.match(dark, /--hue-magenta: #e8799f;/);
});

test('a project without a colour, and its branches, keep the eight of before; a new colour gives the rest from the id', () => {
  const eight = ['cyan', 'blue', 'violet', 'plum', 'magenta', 'brown', 'olive', 'slate'];
  // Ids 1 to 8 visit the eight, three apart, as before.
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((id) => util.projectColor({ id })),
    ['cyan', 'plum', 'olive', 'blue', 'magenta', 'slate', 'violet', 'brown']);
  const project = (color) => ({ id: 1, color, branches: [{ id: 10, is_main: true }, { id: 11 }, { id: 12 }] });
  assert.equal(util.branchColor({ id: 10, is_main: true }, project('teal')), 'var(--hue-teal)');
  for (const color of ['cyan', 'teal', 'magenta']) {
    const others = [11, 12].map((id) => util.branchColor({ id }, project(color)));
    assert.ok(others.every((c) => eight.some((n) => c === `var(--hue-${n})`)), `${color}: ${others}`);
    assert.ok(!others.includes(`var(--hue-${color})`), `${color}: no branch takes the main line's`);
    assert.notEqual(others[0], others[1]);
  }
});

test('the project and group dialogs take the kit\'s pickers, by name, with no palette of their own', () => {
  const dialogs = read('public', 'js', 'dialogs.js');
  const sidebar = read('public', 'js', 'sidebar.js');
  assert.match(dialogs, /colorPicker\(\{[\s\S]*?as: 'name', except: LEFT_OUT/);
  assert.match(dialogs, /iconPicker\(\{[\s\S]*?typed: true, maxLength: 16/);
  assert.match(sidebar, /colorPicker\(\{[\s\S]*?as: 'name', except: LEFT_OUT/);
  assert.doesNotMatch(dialogs + sidebar, /COMMON_ICONS|swatch-auto|icon-pick/);
  assert.doesNotMatch(read('public', 'css', 'styles.css'), /\.swatch-auto|\.icon-pick|\.project-swatches/);
});

test('how long a branch has gone still, in words, takes the kit\'s tokens', () => {
  const css = read('public', 'css', 'styles.css') + read('public', 'css', 'panel.css');
  assert.match(css, /--fresh-text: var\(--kit-ok\);/);
  assert.match(css, /--stalled-text: var\(--kit-warn\);/);
  assert.match(css, /--stuck-text: var\(--kit-danger\);/);
  // No words in the vivid amber or red (a border keeps them; --fresh only paints icons).
  assert.doesNotMatch(css, /(?:^|[;{\s])color:\s*var\(--(?:stalled|stuck)\)/m);
  // The kit draws a dialog's error in its own colour.
  assert.doesNotMatch(css, /\.kit-dialog__error \{/);
  // The overview's legend: its words in the kit's tokens, its dotted lines in the vivid ones.
  const overview = read('public', 'js', 'overview.js');
  assert.doesNotMatch(overview, /el\('span', \{ style: \{ color: 'var\(--(?:fresh|stalled|stuck)\)' \} \}/);
  for (const state of ['fresh', 'stalled', 'stuck']) {
    assert.match(overview, new RegExp(`color: 'var\\(--${state}-text\\)' \\} \\}, el\\('i', \\{ style: \\{ color: 'var\\(--${state}\\)' \\} \\}\\)`), state);
  }
});
