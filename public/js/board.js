/**
 * The overview's lines (its first tab; the summary is overview.js): every project at a glance,
 * each with its line of steps and, at the end of each open branch, how to go on.
 *
 * They are sorted by last activity. Those idle for a while and paused ones are
 * dimmed: they are still there, but don't compete for attention with what is
 * alive.
 */
import { state, setFilter, FILTERS, allProjects, notify } from './state.js';
import { blank } from '../suite/ui.js';
import { logStepDialog, stepCard, branchCard } from './dialogs.js';
import { drawGraph, zoomControl, IDLE_DAYS } from './graph.js';
import { t, currentLanguage } from '../suite/i18n.js';
import { timeAgo, daysSince, dayKey, recentAgo } from './dates.js';
import { el, projectTitle, stillRow, shortBlank } from './util.js';
import { API } from './api.js';
import { sharedMark } from './sharing.js';
import { overviewTabs } from './overview.js';

function filterBar() {
  return el('div', { class: 'filters', role: 'group', 'aria-label': t('filter.label') },
    ...FILTERS.map((f) => el('button', {
      type: 'button',
      class: 'kit-chip kit-chip--large',
      'aria-pressed': String(state.filter === f),
      text: t(`filter.${f}`),
      onClick: () => { if (state.filter !== f) setFilter(f); },
    })));
}

/**
 * The zoom buttons of the board's bar, made once and moved into each bar drawn again: the board is
 * drawn again on every notice of another assistant (live.js), and its buttons with their icons with
 * it would be made each time.
 */
let zoomButtons = null;

/** The filters and, when there are lines to zoom, the buttons that zoom them all out and in. */
function boardBar(projects) {
  return el('div', { class: 'board__bar' }, filterBar(), projects?.length ? (zoomButtons = zoomControl(zoomButtons)) : null);
}

/**
 * Whether the person has projects the «Open» filter leaves out (every one of them closed), asked
 * once its board comes empty, and for whom: with them, the board says the filter leaves nothing,
 * never «log the first one». Forgotten when a board has projects.
 */
let outOfFilter = null;
let asking = false;
function askOutOfFilter() {
  if (asking) return;
  asking = true;
  const user = state.user?.id ?? null;
  allProjects().then((all) => { outOfFilter = { user, any: all.length > 0 }; }, () => { outOfFilter = { user, any: false }; })
    .finally(() => { asking = false; notify(); });
}

function emptyBoard() {
  const known = outOfFilter && outOfFilter.user === (state.user?.id ?? null) ? outOfFilter : null;
  if (state.filter === 'open' && !known) {
    askOutOfFilter();
    return blank({ page: true, loading: true });
  }
  if (state.filter !== 'all' && (state.filter !== 'open' || known.any)) {
    return shortBlank({ iconName: 'filter', text: t('board.emptyFilter') });
  }
  return blank({
    page: true,
    iconName: 'spark',
    title: t('board.empty.title'),
    text: t('board.empty.text'),
    action: { label: t('actions.logFirst'), iconName: 'plus', onClick: () => logStepDialog() },
    note: t('board.empty.mcp'),
  });
}

export function projectCard(p) {
  const dimmed = p.status !== 'active' || daysSince(p.last_activity_at) >= IDLE_DAYS;
  // Steps taken, like the dots: an entry that only carries the pending step
  // is not one. From the server, because the board only gets the latest entries.
  const steps = t('count.steps', { n: p.steps_count ?? p.entries_count });
  // Made on this device and not sent yet (offline.js): it looks so until the server has it.
  return el('article', { class: `project is-${p.status}${dimmed ? ' is-dimmed' : ''}${p.pending ? ' is-pending' : ''}` },
    // The project as Cronum Work's links name it: another window's things dropped here link with it.
    // A finger across it does nothing (stillRow); across the line under it, the line slides.
    stillRow(el('header', { class: 'project__header', 'data-ref': `next:project:${p.id}`, 'data-title': p.name },
      el('a', { class: 'project__name', href: `#/p/${p.id}`, text: projectTitle(p) }),
      // Whose it is, if someone shared it; how many have it, if it is one's own (sharing.js).
      sharedMark(p),
      p.status !== 'active'
        ? el('span', { class: `kit-chip kit-chip--tint is-${p.status}`, text: t(`status.${p.status}`) })
        : null,
      el('span', { class: 'project__meta' },
        el('a', { href: `#/p/${p.id}`, text: steps }),
        p.entries_count ? ` · ${timeAgo(p.last_activity_at)}` : ''))),
    drawGraph(p, {
      onCard: (branch) => stepCard({ project: p, branch }),
      onChip: (branch) => branchCard({ project: p, branch }),
      // The board comes with the latest entries; sliding back past them, the rest.
      loadAll: () => API.project(p.id),
      // Drawn again (a live notice on it), it stays where it was slid to, with what it had loaded.
      keep: `board:${p.id}`,
    }));
}

/* ------------------------- drawn again, only what changed ------------------------- */

/**
 * What each card on the board was drawn from. When another assistant logs a step (a live notice),
 * the board is drawn again, but only the cards whose project changed are made again: the rest stay
 * as they are on screen, with their lines where the person slid them and the history they loaded.
 */
const drawnFrom = new WeakMap();
/** The text of each project as it came, worked out once per object. */
const texts = new WeakMap();
const textOf = (p) => {
  if (!texts.has(p)) texts.set(p, JSON.stringify(p));
  return texts.get(p);
};

/**
 * What a card shows besides its project: the language and the "how long ago" texts, by the day
 * (and by the minute where someone is on a step).
 */
const clockOf = (p) => [
  currentLanguage(), dayKey(Date.now()),
  ...p.branches.filter((b) => b.working).map((b) => recentAgo(b.working.since)),
].join('|');

/** The card of `p` on screen, if it shows the same as it would drawn now. */
function sameCard(article, p) {
  const was = drawnFrom.get(article);
  if (!was || was.id !== p.id || was.clock !== clockOf(p)) return false;
  return was.project === p || was.text === textOf(p);
}

function card(p) {
  const article = projectCard(p);
  drawnFrom.set(article, { id: p.id, project: p, text: textOf(p), clock: clockOf(p) });
  return article;
}

/** The board on screen in `main`, as the last render left it: its section and its list of projects. */
let drawn = null;

/**
 * The list of projects again, in place: the cards that say the same stay (not even moved, which
 * would take their lines back to their start), the new ones go where they belong, the rest go.
 * The new ones are made while the old ones are still on screen, so their lines take over from them.
 */
function patchProjects(list, projects) {
  const onScreen = new Map();
  for (const article of list.children) {
    const was = drawnFrom.get(article);
    if (was) onScreen.set(was.id, article);
  }
  const wanted = projects.map((p) => {
    const article = onScreen.get(p.id);
    return article && sameCard(article, p) ? article : card(p);
  });
  const keep = new Set(wanted);
  for (const article of [...list.children]) if (!keep.has(article)) article.remove();
  let cursor = list.firstElementChild;
  for (const article of wanted) {
    if (article === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(article, cursor);
  }
}

/** `head`: the kit's view head (shell.head), with the view's name and ☰ where it goes. */
export function renderBoard(main, head = null) {
  const projects = state.board;
  // The tabs and the filters in the head, in sight while the board scrolls.
  const top = head?.({ title: t('nav.overview'), below: el('div', { class: 'head-below' }, overviewTabs('lines'), boardBar(projects)) }).element;
  const tabs = head ? null : el('div', { class: 'head-below' }, overviewTabs('lines'), boardBar(projects));
  if (projects?.length && drawn?.main === main && drawn.section.parentNode === main && drawn.list.parentNode === drawn.section) {
    // The head and the filters again, before the list, which stays where it is.
    for (const node of [...drawn.section.childNodes]) if (node !== drawn.list) node.remove();
    for (const node of [top, tabs]) if (node) drawn.section.insertBefore(node, drawn.list);
    patchProjects(drawn.list, projects);
    return;
  }
  drawn = null;
  const content = [];
  if (projects == null) {
    content.push(blank({ page: true, loading: true }));
  } else if (!projects.length) {
    content.push(emptyBoard());
  } else {
    outOfFilter = null;
    const list = el('div', { class: 'projects' }, ...projects.map(card));
    content.push(list);
    drawn = { main, list };
  }
  const section = el('section', { class: 'board' }, top, tabs, ...content);
  if (drawn) drawn.section = section;
  main.replaceChildren(section);
}
