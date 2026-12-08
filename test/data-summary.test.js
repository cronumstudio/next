/**
 * Settings › Next › Your data › Import: what a copy holds, said before anything changes
 * (public/js/settings.js dataSummary). The server counts a copy by today's table names
 * (suite-core portability.js reads an older copy's under the names they had, `was`), and the
 * summary still read the old ones: a copy with 2 projects said "no projects". The counts here have the shape POST /api/me/import answers in copy.tables.
 * Its parts are joined as in every module (the kit's summaryOf): as the language joins
 * quantities, so in Spanish two of them take a «y».
 * The browser's code run in Node over the kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/data-summary.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { NEXT_DATA } from '../server/portable.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
installFakeDom();
globalThis.window = globalThis;
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
globalThis.fetch = async (url) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  return catalogs[lang]
    ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });
};

const { dataSummary } = await import('../public/js/settings.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');
/** Every table the app declares, with as many rows as given: what a full copy counts. */
const every = (n) => Object.fromEntries(Object.keys(NEXT_DATA.tables).map((name) => [name, n]));

test('a copy counted by today’s names says its projects', async () => {
  await loadLanguage('es', { remember: false });
  assert.match(dataSummary({ next_projects: 2, branches: 3, entries: 9 }), /^2 proyectos y 9 /);
  // Every part, read from a table the app still declares.
  const full = dataSummary(every(7));
  assert.ok(full.split(/, | y /).every((part) => part.startsWith('7 ')), full);
});

test('counts by the name the table had still read', async () => {
  await loadLanguage('es', { remember: false });
  assert.match(dataSummary({ projects: 2, entries: 9 }), /^2 proyectos y 9 /);
  assert.doesNotMatch(dataSummary({}), /\d/);
});
