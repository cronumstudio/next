/**
 * A project's public page (shared.html): what its owner's link shows to anyone, without an
 * account and read only (server/public-page.js says what the server gives it, and what never).
 *
 * For someone looking from outside: the project and where it stands (its name, whose it is, how
 * far it has come); then two views of the same steps. The steps: what comes next on each open path,
 * with the yolk dot that marks "now" everywhere in Cronum, and the road so far, every step taken,
 * newest first, grouped by month. The lines: the project's line as the board draws it (graph.js),
 * its branches with their dots and, at their ends, their next step. On a wide screen both side by
 * side; on a narrow one, a switch between them, the choice kept in this browser.
 *
 * It needs nothing of the app: no session, no service worker, no device copy. Its texts are Next's
 * (public/i18n, `shared.*`), in the visitor's language.
 *
 * The page around the project is the kit's (suite/public-frame.js): reading it by its token, the
 * bar over it and the foot under it, a page that isn't there or couldn't load, and embedded in
 * another site (`&embed=1`, the code its owner copies from sharing.js, or framed at all) the project
 * without the bar and the foot when its owner's plan has `embed` (Pro). Without it the server
 * refuses (public-page.js), and the frame shows only a link to open the page on its own, with the
 * Cronum Work mark under it: short, so it is in sight in any frame (the one the dialog gives is
 * 640 px tall).
 */
import { el } from '../suite/dom.js';
import { t, dateFormat, capitalize, shortDate } from '../suite/i18n.js';
import { startPublicPage } from '../suite/public-frame.js';
import { timeAgo } from './dates.js';
import { projectColor, branchColor, readStored, writeStored } from './util.js';
import { drawGraph, attachGraph, zoomControl, isStep } from './graph.js';
import { segmented } from '../suite/ui.js';

/** Both views side by side from this width (shared.css says the same); under it, one at a time. */
const WIDE = window.matchMedia('(min-width: 1024px)');
const VIEWS = ['steps', 'lines'];

/** The branch's name as the page says it: the main one is the main line. */
const branchLabel = (b) => (b?.is_main ? t('shared.main') : b?.name || '');

/** "12 Oct", or "12 Oct 2025" when it isn't this year: the kit's short date. */
const dayOf = (iso) => shortDate(iso);
const monthOf = (iso) => capitalize(dateFormat({ month: 'long', year: 'numeric' }).format(new Date(iso)));
const weekdayOf = (iso) => capitalize(dateFormat({ weekday: 'short' }).format(new Date(iso)));

/** A number and what it counts, big and small: "24 steps taken". */
const stat = (n, key) => el('li', { class: 'sp-stat' },
  el('strong', { class: 'sp-stat__n', text: String(n) }),
  el('span', { class: 'sp-stat__label', text: t(key, { n }) }));

/* --------------------------------- parts --------------------------------- */

function hero(data, branches) {
  const { project } = data;
  const open = branches.filter((b) => b.status === 'open');
  const first = data.entries.length ? data.entries[data.entries.length - 1].date : project.created_at;
  const start = [project.created_at, first].filter(Boolean).sort()[0];
  const end = project.status === 'closed' && project.closed_at ? Date.parse(project.closed_at) : Date.now();
  const days = Math.max(1, Math.round((end - Date.parse(start)) / 86400000));
  const state = project.status === 'closed'
    ? el('span', { class: 'sp-badge is-done', text: t('shared.finished', { date: dayOf(project.closed_at || project.last_activity_at) }) })
    : project.status === 'paused' ? el('span', { class: 'sp-badge is-paused', text: t('shared.paused') }) : null;
  return el('header', { class: 'sp-hero' },
    el('div', { class: 'sp-hero__mark', 'aria-hidden': 'true' },
      project.icon ? el('span', { class: 'sp-hero__icon', text: project.icon }) : el('span', { class: 'sp-hero__dot' })),
    el('h1', { class: 'sp-hero__name', text: project.name }),
    el('p', { class: 'sp-hero__by' },
      project.owner ? el('span', { text: t('shared.by', { name: project.owner }) }) : null,
      project.steps_count ? el('span', { text: t('shared.lastStep', { when: timeAgo(project.last_activity_at) }) }) : null),
    state,
    el('ul', { class: 'sp-stats' },
      stat(project.steps_count, 'shared.steps'),
      stat(days, 'shared.days'),
      project.status === 'closed' ? null : stat(open.length, 'shared.branches')));
}

/** What comes next on each open path: the yolk dot, the step's title and its summary. */
function upNext(data, branches) {
  const next = branches.filter((b) => b.next);
  if (!next.length) return null;
  const several = branches.length > 1;
  return el('section', { class: 'sp-section sp-now', 'aria-labelledby': 'sp-now' },
    el('h2', { class: 'sp-section__title', id: 'sp-now', text: t('shared.now') }),
    el('div', { class: 'sp-now__list' }, ...next.map((b) => el('article', {
      class: 'sp-next', id: `sp-next-${b.id}`, style: { '--line': branchColor(b, data.project) },
    },
    el('span', { class: 'sp-next__now', 'aria-hidden': 'true' }),
    el('div', { class: 'sp-next__body' },
      several ? el('span', { class: 'sp-chip', text: branchLabel(b) }) : null,
      el('h3', { class: 'sp-next__title', text: b.next }),
      b.next_summary ? el('p', { class: 'sp-next__summary', text: b.next_summary }) : null)))));
}

/**
 * The road: each entry on its branch's line, newest first, by month. A step taken says what was
 * done; the entry a branch opens with says it opened; a branch's last step says it ended there.
 */
function road(data, branches) {
  const byId = new Map(branches.map((b) => [b.id, b]));
  const several = branches.length > 1;
  // The first entry of each branch (the oldest), to say where a path opened.
  const firsts = new Map();
  for (const e of [...data.entries].reverse()) if (!firsts.has(e.branch_id)) firsts.set(e.branch_id, e.id);
  const lasts = new Map();
  for (const e of data.entries) if (!lasts.has(e.branch_id)) lasts.set(e.branch_id, e.id);

  const months = [];
  for (const e of data.entries) {
    const key = monthOf(e.date);
    if (months.at(-1)?.key !== key) months.push({ key, entries: [] });
    months.at(-1).entries.push(e);
  }

  const item = (e) => {
    const b = byId.get(e.branch_id);
    const color = branchColor(b, data.project);
    const opens = b && !b.is_main && firsts.get(b.id) === e.id && b.parent_id != null;
    const ends = b && !b.is_main && b.status !== 'open' && lasts.get(b.id) === e.id;
    const marks = [
      opens ? el('span', { class: 'sp-mark', text: t('shared.opened', { name: branchLabel(b) }) }) : null,
      ends ? el('span', { class: `sp-mark is-${b.status}`, text: t(b.status === 'done' ? 'shared.closedDone' : 'shared.closedAbandoned', { name: branchLabel(b) }) }) : null,
    ].filter(Boolean);
    const step = isStep(e);
    return el('li', { class: `sp-step${step ? '' : ' is-opening'}`, id: `sp-e-${e.id}`, style: { '--line': color } },
      el('span', { class: 'sp-step__dot', 'aria-hidden': 'true' }),
      el('div', { class: 'sp-step__body' },
        el('div', { class: 'sp-step__meta' },
          el('time', { datetime: e.date, text: `${weekdayOf(e.date)} ${dayOf(e.date)}` }),
          several && b ? el('span', { class: 'sp-chip', text: branchLabel(b) }) : null,
          ...marks),
        e.done_title ? el('h3', { class: 'sp-step__title', text: e.done_title }) : null,
        e.done ? el('p', { class: 'sp-step__text', text: e.done }) : null,
        // What it left as next: on a step, small; on the entry a path opens with, it is the point.
        !step && e.next ? el('p', { class: 'sp-step__title is-next', text: e.next }) : null,
        step && e.next ? el('p', { class: 'sp-step__next' }, el('span', { text: `${t('shared.next')} · ` }), e.next) : null));
  };

  return el('section', { class: 'sp-section sp-road', 'aria-labelledby': 'sp-road' },
    el('h2', { class: 'sp-section__title', id: 'sp-road', text: t('shared.road') }),
    ...months.map((m) => el('div', { class: 'sp-month' },
      el('h3', { class: 'sp-month__name', text: m.key }),
      el('ol', { class: 'sp-steps' }, ...m.entries.map(item)))),
    data.project.entries_count > data.entries.length ? el('p', { class: 'sp-older', text: t('shared.older') }) : null);
}

/* ---------------------------------- lines ---------------------------------- */

/** The views' box, for focusOn() to switch to the steps on a narrow screen. */
let views = null;
let choose = () => {};

/** Takes the reader to a part of the steps (a next step, a branch's last step), and lights it a moment. */
function focusOn(id) {
  const target = document.getElementById(id);
  if (!target) return;
  if (!WIDE.matches) choose('steps');
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('is-lit');
  // Read so the class added again starts the animation over.
  void target.offsetWidth;
  target.classList.add('is-lit');
}

/** The project's line, drawn as the board draws it: a card at the end of an open branch, a chip at the end of a closed one. */
function lines(data) {
  const project = { ...data.project, branches: data.branches, entries: [...data.entries].reverse() };
  return el('section', { class: 'sp-section sp-lines', 'aria-labelledby': 'sp-lines' },
    el('div', { class: 'sp-lines__head' },
      el('h2', { class: 'sp-section__title', id: 'sp-lines', text: t('shared.lines') }),
      zoomControl()),
    el('div', { class: 'sp-lines__panel' },
      drawGraph(project, {
        onCard: (branch) => focusOn(`sp-next-${branch.id}`),
        onChip: (branch) => focusOn(`sp-e-${branch.tip?.id}`),
      })));
}

/** Both views; on a narrow screen, the switch between them over them. */
function viewsOf(data, branches) {
  const stored = readStored('next.shared.view', 'steps');
  let current = VIEWS.includes(stored) ? stored : 'steps';
  const steps = el('div', { class: 'sp-view sp-view--steps' }, upNext(data, branches), road(data, branches));
  const line = el('div', { class: 'sp-view sp-view--lines' }, lines(data));
  const toggle = segmented(VIEWS.map((v) => ({ value: v, label: t(`shared.view.${v}`) })), current, (v) => choose(v));
  toggle.classList.add('sp-switch');
  toggle.setAttribute('aria-label', t('shared.view.label'));
  views = el('div', { class: 'sp-views', 'data-view': current }, toggle, steps, line);
  choose = (view) => {
    if (!VIEWS.includes(view) || view === current) return;
    current = view;
    views.dataset.view = view;
    for (const button of toggle.children) button.setAttribute('aria-pressed', String(button.dataset.value === view));
    writeStored('next.shared.view', view);
  };
  return views;
}

/* --------------------------------- start --------------------------------- */

let graphAttached = false;

startPublicPage({
  key: 'project',
  icon: 'icons/favicon.svg?v=2',
  words: { brand: 'shared.bar.brand', pitch: 'shared.bar.pitch', made: 'shared.made', makeYours: 'shared.makeYours' },
  // The server didn't answer as it should (no network, a deploy under way, too many requests): not
  // that the page is gone, which only a 404 says. It says it couldn't load, with a way to try again,
  // and the minute's reading tries by itself.
  failed: { title: 'shared.failedTitle', text: 'shared.failedText' },
  // In a frame its owner's plan doesn't allow (Free): only the way to see it on its own, and the mark.
  refusedAs: 'gone',
  openClass: 'kit-btn kit-btn--primary',
  // Kept up to date while it is open: every minute while it is in sight, embedded in a site
  // too, and at once when it comes back into sight. Never while hidden.
  reread: 60_000,
  /** The project, drawn whole: the hero and its two views. */
  draw(data, { page }) {
    const { project } = data;
    // branchColor (util.js) reads the branches from the project, as the app has it.
    project.branches = data.branches;
    page.style.setProperty('--project', `var(--hue-${projectColor(project)})`);
    // The bubble a dot opens, and what closes it: for as long as the page is open.
    if (!graphAttached) {
      attachGraph(document.body, { signal: new AbortController().signal });
      graphAttached = true;
    }
    return [hero(data, data.branches), viewsOf(data, data.branches)];
  },
});
