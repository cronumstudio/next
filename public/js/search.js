/**
 * Results of the sidebar's search: the projects, branches and steps whose words have what was
 * typed, by kind. Each one is a link to where it is in Next: a project opens its view, a branch
 * its card and a step its card while it is pending, the entry after (main.js, openFromRoute).
 */
import { state } from './state.js';
import { t } from '../suite/i18n.js';
import { searchTitle, searchResults, highlight } from '../suite/ui.js';
import { el, stillRow, loadingOr } from './util.js';

/**
 * One kind of what was found, under the kit's heading with how many; nothing when none of it was.
 * The words found are marked. A finger across a row does nothing (stillRow).
 */
function group(title, items, query) {
  return {
    title,
    list: el('div', { class: 'found-list' }),
    rows: (items || []).map((item) => stillRow(el('a', { class: `found is-${item.state}`, href: item.url },
      el('span', { class: 'found__title' }, highlight(item.title, query)),
      item.where ? el('span', { class: 'found__where', text: item.where }) : null))),
  };
}

/** `head`: the kit's view head (shell.head), with the view's name and ☰ where it goes. */
export function renderSearch(main, head = null) {
  const top = head?.({ title: searchTitle() }).element;
  // While the results of a new query are on their way, those of the one before stay.
  const found = state.search;
  if (!found) {
    main.replaceChildren(el('section', { class: 'search-view' }, top,
      loadingOr(state.offline)));
    return;
  }
  // The kit's results screen, as in every module.
  main.replaceChildren(el('section', { class: 'search-view' }, top, searchResults({
    query: found.query,
    sections: [
      group(t('search.projects'), found.projects, found.query),
      group(t('search.branches'), found.branches, found.query),
      group(t('search.steps'), found.steps, found.query),
    ],
  })));
}
