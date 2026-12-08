/**
 * Overview's summary: every open project on the same time axis, to catch up at a glance. The
 * overview has two tabs, its lines (every project's line, board.js) and this summary; a project
 * has the same two, and its summary is this one drawn for it alone (project.js).
 *
 * It answers three questions, in this order:
 *   1. Where is something stuck? Branches that have gone days without a step,
 *      from most to least, with the step they are stuck on.
 *   2. How did the period go? Each project with its branches in real time:
 *      dots are steps taken, and the dotted line from the last entry up to
 *      today is how long it has been waiting, coloured by how long. A long
 *      red gap is a jam; it shows without reading anything.
 *   3. What was done? The latest steps of every project, by day.
 */
import { state, setRange, RANGES } from './state.js';
import {
  openBubble, branchName, staleness, STALLED_DAYS, forkPath, drawConnectors, isStep, stepTitle,
} from './graph.js';
import { t } from '../suite/i18n.js';
import { daysSince, dayName, timeOf, axisLabel, dayKey } from './dates.js';
import {
  el, svg, branchColor, projectTitle, stillRow, viewTabs, loadingOr, shortBlank,
} from './util.js';

/** The overview's two tabs, under its head: every project's lines (the board) and this summary. */
export const overviewTabs = (current) => viewTabs([
  { label: t('tabs.lines'), href: '#/', current: current === 'lines' },
  { label: t('tabs.summary'), href: '#/overview', current: current === 'summary' },
]);

/* ---------------------------------- data ---------------------------------- */

/**
 * Open branches of active projects with how long they have gone without moving. A project's own
 * summary (`single`) counts them paused too: it is the one asked about.
 */
function waiting(projects, { single = false } = {}) {
  const list = [];
  for (const p of projects) {
    if (p.status !== 'active' && !(single && p.status === 'paused')) continue;
    for (const b of p.branches) {
      if (b.status !== 'open') continue;
      list.push({ project: p, branch: b, days: daysSince(b.last_at || p.created_at) });
    }
  }
  return list.sort((a, b) => b.days - a.days);
}

/* --------------------------------- blocks --------------------------------- */

export function rangeBar() {
  return el('div', { class: 'filters', role: 'group', 'aria-label': t('overview.range.label') },
    ...RANGES.map((d) => el('button', {
      type: 'button', class: 'kit-chip kit-chip--large', 'aria-pressed': String(state.days === d),
      text: t(`overview.range.d${d}`),
      onClick: () => { if (state.days !== d) setRange(d); },
    })));
}

/**
 * The figures on top: of every open project, how many there are; of a single one (`single`), how
 * many of its branches are finished. Then, for both, the paths with a step pending, those stuck,
 * and the steps taken in the period.
 */
function summary(projects, pending, since, { single = false } = {}) {
  const stalled = pending.filter((w) => w.days >= STALLED_DAYS).length;
  const steps = projects.reduce((n, p) => n + p.entries.filter((e) => e.date >= since && isStep(e)).length, 0);
  const finished = single ? projects[0].branches.filter((b) => !b.is_main && b.status !== 'open').length : 0;
  const stat = (value, text, alert = false) => el('div', { class: `panel stat${alert ? ' is-alert' : ''}` },
    el('strong', { text: String(value) }), el('span', { text }));
  return el('div', { class: 'summary' },
    single
      ? stat(finished, t('overview.doneBranches', { n: finished }))
      : stat(projects.length, t('overview.openProjects', { n: projects.length })),
    stat(pending.length, t('overview.openPaths', { n: pending.length })),
    stat(stalled, t('overview.stuckPaths', { n: stalled }), stalled > 0),
    stat(steps, t('overview.stepsInRange', { n: steps })));
}

function stuckList(pending) {
  const stalled = pending.filter((w) => w.days >= STALLED_DAYS);
  if (!stalled.length) {
    return el('p', { class: 'stuck-list__none', text: t('overview.nothingStuck', { n: STALLED_DAYS }) });
  }
  return el('div', { class: 'stuck-list' }, ...stalled.map(({ project, branch, days }) => {
    const severalOpen = project.branches.filter((b) => b.status === 'open').length > 1;
    return stillRow(el('a', { class: `stuck is-${staleness(days)}`, href: `#/p/${project.id}` },
      el('div', { class: 'stuck__where' },
        el('strong', { text: projectTitle(project) }),
        severalOpen ? ` · ${branchName(branch)}` : ''),
      el('div', { class: 'stuck__days', text: t('overview.stuckFor', { n: days }) }),
      el('div', { class: 'stuck__next', text: branch.tip?.next || t('board.noNext') })));
  }));
}

/* -------------------------------- timeline -------------------------------- */

const NAME_HEIGHT = 20;
const LANE_HEIGHT = 16;
const GAP = 12;
const AXIS_HEIGHT = 22;

const WAIT_COLORS = {
  fresh: 'var(--fresh)', stalled: 'var(--stalled)', stuck: 'var(--stuck)', paused: 'var(--paused)',
};

function timeline(projects, width, since, days, { single = false } = {}) {
  const from = new Date(since).getTime();
  const to = Date.now();
  const margin = 10;
  const usable = Math.max(120, width - margin * 2);
  const x = (date) => margin + ((new Date(date).getTime() - from) / (to - from)) * usable;
  const xClamped = (date) => Math.max(margin, x(date));

  // First the height of each project (its lanes) is worked out, then it is drawn.
  const blocks = projects.map((p) => {
    const entriesOf = (b) => p.entries.filter((e) => e.branch_id === b.id);
    const entryDate = new Map(p.entries.map((e) => [e.id, e.date]));
    const rows = p.branches.map((b) => {
      const own = entriesOf(b).filter((e) => e.date >= since && isStep(e));
      // The lane is taken from the step the branch was opened at, where its
      // corner starts, so no other branch can end on top of that corner.
      const forkedAt = entryDate.get(b.fork_entry_id);
      const first = own[0]?.date || (b.status === 'open' ? since : null);
      const start = forkedAt && forkedAt >= since && first ? forkedAt : first;
      // A done or abandoned branch ends at its last step.
      const end = b.status === 'open' ? new Date().toISOString() : (own.at(-1)?.date || null);
      return { branch: b, own, start, end };
    }).filter((r) => r.branch.status === 'open' || r.own.length);

    // Lanes by time: a branch that finished leaves its lane to the next one.
    const occupied = [];
    for (const r of rows) {
      if (r.branch.is_main) { r.lane = 0; occupied[0] = [[r.start, r.end]]; continue; }
      let k = 1;
      for (;; k++) {
        occupied[k] ??= [];
        if (occupied[k].every(([a, b]) => r.end < a || r.start > b)) break;
      }
      r.lane = k;
      occupied[k].push([r.start, r.end]);
    }
    const lanes = Math.max(1, ...rows.map((r) => r.lane + 1));
    return { p, rows, height: NAME_HEIGHT + lanes * LANE_HEIGHT + GAP };
  });

  const totalHeight = AXIS_HEIGHT + blocks.reduce((n, b) => n + b.height, 0);
  const canvas = svg('svg', {
    viewBox: `0 0 ${width} ${totalHeight}`, width, height: totalHeight,
    role: 'img', 'aria-label': t(single ? 'overview.projectChart' : 'overview.chart'),
  });

  // Axis: ticks depending on the scale of the period.
  const stepDays = days <= 14 ? 2 : days <= 30 ? 7 : days <= 90 ? 14 : 30;
  const monthly = stepDays >= 30;
  const tick = new Date(from);
  tick.setHours(0, 0, 0, 0);
  if (monthly) { tick.setDate(1); tick.setMonth(tick.getMonth() + 1); }
  else tick.setDate(tick.getDate() + 1);
  while (tick.getTime() < to - 86400000 * (stepDays / 2)) {
    const xx = x(tick);
    canvas.append(
      svg('line', { x1: xx, x2: xx, y1: AXIS_HEIGHT - 4, y2: totalHeight, class: 'timeline__grid' }),
      svg('text', { x: xx, y: 12, 'text-anchor': 'middle', class: 'timeline__axis',
        text: axisLabel(tick, { monthly }) }));
    if (monthly) tick.setMonth(tick.getMonth() + 1);
    else tick.setDate(tick.getDate() + stepDays);
  }
  const xToday = x(to);
  canvas.append(
    svg('line', { x1: xToday, x2: xToday, y1: AXIS_HEIGHT - 4, y2: totalHeight, class: 'timeline__today' }),
    svg('text', { x: xToday, y: 12, 'text-anchor': 'end', class: 'timeline__axis', text: t('overview.today') }));

  let y0 = AXIS_HEIGHT;
  for (const { p, rows, height } of blocks) {
    const paused = p.status !== 'active';
    canvas.append(svg('a', { href: `#/p/${p.id}` },
      svg('text', { x: margin, y: y0 + 14, class: `timeline__name${paused ? ' is-paused' : ''}`,
        text: paused ? `${projectTitle(p)} · ${t('status.paused')}` : projectTitle(p) })));

    const laneY = (k) => y0 + NAME_HEIGHT + k * LANE_HEIGHT + LANE_HEIGHT / 2;
    const laneOf = new Map(rows.map((r) => [r.branch.id, r.lane]));
    const entryById = new Map(p.entries.map((e) => [e.id, e]));
    const connectors = [];

    for (const r of rows) {
      const color = paused ? 'var(--paused)' : branchColor(r.branch, p);
      const yy = laneY(r.lane);
      if (r.own.length > 1) {
        canvas.append(svg('line', {
          x1: x(r.own[0].date), x2: x(r.own.at(-1).date), y1: yy, y2: yy,
          stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round',
        }));
      }
      // How long it has been waiting: from the last entry (or the edge) to today.
      if (r.branch.status === 'open') {
        const last = r.branch.last_at || p.created_at;
        const level = paused ? 'paused' : staleness(daysSince(last));
        canvas.append(svg('line', {
          x1: xClamped(last), x2: xToday, y1: yy, y2: yy,
          stroke: WAIT_COLORS[level], class: 'timeline__wait',
        }, svg('title', { text: `${branchName(r.branch)}: ${r.branch.tip?.next || t('board.noNext')}` })));
      }
      // Leaving the parent branch, if the starting point falls in the period.
      const origin = r.branch.fork_entry_id ? entryById.get(r.branch.fork_entry_id) : null;
      if (origin && origin.date >= since && laneOf.has(origin.branch_id)) {
        const y1 = laneY(laneOf.get(origin.branch_id));
        connectors.push({ span: Math.abs(yy - y1), color,
          d: forkPath(x(origin.date), y1, x(r.own[0]?.date ?? origin.date), yy) });
      }
    }
    // Connectors over the lanes and under the dots.
    canvas.append(...drawConnectors(connectors, 2));

    for (const r of rows) {
      const color = paused ? 'var(--paused)' : branchColor(r.branch, p);
      const yy = laneY(r.lane);
      for (const e of r.own) {
        const dot = svg('circle', {
          cx: x(e.date), cy: yy, r: 4.5, fill: color, tabindex: '0', role: 'button', class: 'graph__dot',
          'aria-label': `${dayName(e.date)} — ${stepTitle(e)}`,
          style: { cursor: 'pointer' },
        }, svg('title', { text: `${dayName(e.date)} ${timeOf(e.date)} — ${stepTitle(e)}` }));
        const open = () => openBubble(dot, e, r.branch, p);
        dot.addEventListener('click', open);
        dot.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') open(); });
        canvas.append(dot);
      }
    }
    y0 += height;
  }

  return el('div', { class: 'panel timeline' }, canvas,
    // The dotted line in the lines' vivid colour; the words in the kit's, which read.
    el('div', { class: 'legend' },
      el('span', { style: { color: 'var(--fresh-text)' } }, el('i', { style: { color: 'var(--fresh)' } }), t('overview.legendWaiting')),
      el('span', { style: { color: 'var(--stalled-text)' } }, el('i', { style: { color: 'var(--stalled)' } }), t('overview.legendStalled', { n: STALLED_DAYS })),
      el('span', { style: { color: 'var(--stuck-text)' } }, el('i', { style: { color: 'var(--stuck)' } }), t('overview.legendStuck'))));
}

/* ------------------------------ recent steps ------------------------------ */

function recentSteps(projects, since) {
  const all = [];
  for (const p of projects) {
    const branches = new Map(p.branches.map((b) => [b.id, b]));
    for (const e of p.entries) {
      if (e.date >= since && isStep(e)) all.push({ e, p, branch: branches.get(e.branch_id) });
    }
  }
  if (!all.length) return el('p', { class: 'kit-hint', text: t('overview.noRecent') });
  all.sort((a, b) => (a.e.date < b.e.date ? 1 : -1));

  const days = new Map();
  for (const item of all.slice(0, 120)) {
    const key = dayKey(item.e.date);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(item);
  }
  return el('div', {}, ...[...days.values()].map((items) => el('div', { class: 'day' },
    el('h3', { class: 'day__title', text: dayName(items[0].e.date) }),
    ...items.map(({ e, p, branch }) => stillRow(el('a', {
      class: 'entry', href: `#/p/${p.id}`, style: { '--branch-color': branchColor(branch, p) },
    },
    el('span', { class: 'color-dot', style: { background: branchColor(branch, p) } }),
    el('div', { class: 'entry__body' },
      el('div', { class: 'entry__header' },
        el('strong', { text: projectTitle(p) }),
        branch && p.branches.length > 1 ? el('span', { class: 'entry__branch', text: branchName(branch) }) : null,
        el('span', { text: timeOf(e.date) })),
      e.done_title ? el('p', { class: 'entry__title', text: e.done_title }) : null,
      e.done ? el('p', { class: 'entry__done', text: e.done }) : null,
      e.next ? el('p', { class: 'entry__next', text: e.next }) : null)))))));
}

/* ---------------------------------- view ---------------------------------- */

/**
 * The summary's blocks, for every open project or for one (`single`, the project's own tab): the
 * figures, where it is stuck, the timeline and, for every project, the steps taken (a project has
 * its whole history under it instead, project.js). `width`: the area's, the timeline is drawn to it.
 */
export function summaryBlocks(projects, { since, days, width, single = false }) {
  const pending = waiting(projects, { single });
  return [
    summary(projects, pending, since, { single }),
    el('section', {},
      el('h2', { class: 'kit-group-title', text: t('overview.stuck') }),
      stuckList(pending)),
    el('section', {},
      el('h2', { class: 'kit-group-title', text: t(single ? 'overview.projectChart' : 'overview.chart') }),
      timeline(projects, width, since, days, { single })),
    single ? null : el('section', {},
      el('h2', { class: 'kit-group-title', text: t('overview.recent') }),
      recentSteps(projects, since)),
  ];
}

/**
 * The width the timeline is drawn to, measured on the central area, which is already on the page:
 * drawn to size instead of scaled, the axis text doesn't shrink until unreadable on the phone.
 * With the page still laid out (or in a hidden tab) clientWidth can be 0: a floor avoids drawing an
 * SVG with a negative width. As wide as the screen: a wider timeline spreads the days.
 */
export const timelineWidth = (main) => Math.max(280, main.clientWidth - 28 - 26);

/** `head`: the kit's view head (shell.head), with the view's name and ☰ where it goes. */
export function renderOverview(main, head = null) {
  // The tabs and the period in the head, in sight while the summary scrolls.
  const below = () => el('div', { class: 'head-below' }, overviewTabs('summary'), el('div', { class: 'overview__bar' }, rangeBar()));
  const top = () => (head ? head({ title: t('nav.overview'), below: below() }).element : below());
  const data = state.overview;
  if (!data || data.days !== state.days) {
    main.replaceChildren(el('section', { class: 'overview' }, top(),
      loadingOr(state.offline)));
    return;
  }
  const projects = data.projects;
  if (!projects.length) {
    main.replaceChildren(el('section', { class: 'overview' }, top(),
      shortBlank({ iconName: 'calendar', text: t('overview.empty') })));
    return;
  }
  main.replaceChildren(el('section', { class: 'overview' },
    top(),
    ...summaryBlocks(projects, { since: data.since, days: data.days, width: timelineWidth(main) })));
}
