/**
 * Deleting a project asks first, naming as many steps as its line says it has: the steps taken.
 * It counted its entries, which take in the one each branch opens with, carrying only its pending
 * step, so a project of 11 steps and three branches asked to delete its 14. One step and none are
 * said as such, not "its 1 steps". Drawn in the board's fake page (board-dom.js), in Next's
 * catalogs over the suite's, as the browser gets them.
 */
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';

const CATALOGS = catalogsOf(path.resolve(import.meta.dirname, '..', 'public', 'i18n'));

let state;
let renderProject;
let loadLanguage;

before(async () => {
  installBoardDom();
  ({ state } = await import('../public/js/state.js'));
  ({ renderProject } = await import('../public/js/project.js'));
  ({ loadLanguage } = await import('../public/suite/i18n.js'));
});

afterEach(() => {
  for (const dialog of document.body.querySelectorAll('dialog')) dialog.close();
});

/** The app in `lang`, its catalog as the server hands it out. */
async function speak(lang) {
  const server = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const catalog = CATALOGS[/\/i18n\/(\w+)\.json/.exec(String(url))?.[1]];
    return { ok: Boolean(catalog), status: catalog ? 200 : 404, json: async () => catalog };
  };
  try { await loadLanguage(lang, { remember: false }); } finally { globalThis.fetch = server; }
}

/** The project view drawn with `props`: the figures under its name, and the question its «…» › Delete asks. */
function deleting(props) {
  const main = document.createElement('main');
  document.body.append(main);
  let head = null;
  state.project = { ...makeAccount({ projects: 1, steps: 3 })[0], role: 'owner', public_url: null, ...props };
  renderProject(main, (options) => {
    head = options;
    return { element: document.createElement('header') };
  });
  const line = main.querySelector('.project-view__meta').textContent;
  main.remove();
  head.actions.dispatch('click');
  const menu = document.body.querySelector('.kit-menu');
  menu.children.find((item) => item.classList.contains('kit-menu__item--danger')).dispatch('click');
  const dialog = document.body.querySelectorAll('dialog').at(-1);
  return { line, title: dialog.getAttribute('aria-label'), text: dialog.querySelector('.kit-dialog__body').textContent };
}

test('the question names the steps the line counts, not the entries of its branches’ pending steps', async () => {
  await speak('es');
  const asked = deleting({ name: 'Reforma de la cocina', entries_count: 14, steps_count: 11 });
  assert.match(asked.line, / · 11 pasos · /);
  assert.equal(asked.title, '¿Borrar «Reforma de la cocina»?');
  assert.equal(asked.text, 'Se borrarán el proyecto y sus 11 pasos. Esto no se puede deshacer.');
});

test('one step and none, said as such, in Spanish and in English', async () => {
  await speak('es');
  let asked = deleting({ entries_count: 2, steps_count: 1 });
  assert.match(asked.line, / · 1 paso · /);
  assert.equal(asked.text, 'Se borrarán el proyecto y su único paso. Esto no se puede deshacer.');
  asked = deleting({ entries_count: 1, steps_count: 0 });
  // Its one entry only carries the next step: no step taken, so no «last step» either.
  assert.match(asked.line, / · 0 pasos$/);
  assert.equal(asked.text, 'Se borrará el proyecto. Esto no se puede deshacer.');

  await speak('en');
  asked = deleting({ entries_count: 14, steps_count: 11 });
  assert.match(asked.line, / · 11 steps · /);
  assert.equal(asked.text, 'The project and its 11 steps will be deleted. This can’t be undone.');
  asked = deleting({ entries_count: 2, steps_count: 1 });
  assert.match(asked.line, / · 1 step · /);
  assert.equal(asked.text, 'The project and its only step will be deleted. This can’t be undone.');
});

test('a copy kept from before the server counted steps falls back to its entries, in both', async () => {
  await speak('es');
  const asked = deleting({ entries_count: 3, steps_count: undefined });
  assert.match(asked.line, / · 3 pasos · /);
  assert.equal(asked.text, 'Se borrarán el proyecto y sus 3 pasos. Esto no se puede deshacer.');
});
