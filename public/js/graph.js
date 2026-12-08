/**
 * The line of a project: a lane per branch, a dot per entry and, at the end
 * of each open branch, the card with its next step. A finished branch ends
 * where it ended, in a chip with its name: done (✓) or abandoned (✕).
 *
 * It is drawn like git's graph laid on its side, a band per day with steps,
 * oldest on the left. All the branches of the project share the bands, so the
 * steps taken the same day stand one over the other; a branch with several
 * that day has a column for each, in order. Days without steps take no room:
 * on the phone, a real time scale would cram a day's steps together and leave
 * huge gaps between weeks. Over the bands, a row with when they were: how
 * long ago with the line zoomed out, the date of each one zoomed in. It stays
 * in sight while the page goes down the branches.
 *
 * The line and the cards slide sideways together: it opens on the latest
 * steps, next to the cards, and the past is to the left (slide()). It can be
 * zoomed sideways (pinch, ctrl/cmd + wheel, the zoom buttons): the columns
 * spread and the chips of finished branches gain room for their names.
 *
 * The model (which branch goes in which lane, where it comes from and where it
 * ends) is a pure function, separate from the drawing, so it can be reasoned
 * about without the DOM.
 */
import { el, svg, branchColor, readStored, writeStored } from './util.js';
import { t } from '../suite/i18n.js';
import { placeFixed } from '../suite/ui.js';
import { icon } from '../suite/icons.js';
import { longDate, timeAgo, recentAgo, daysSince, dayKey, shortDate, dayAgo } from './dates.js';
import { place } from './place.js';
import { lines } from './lines.js';
import { isStep } from './changes.js';

/* ------------------------------- thresholds ------------------------------- */

/** Days without steps from which a branch looks stalled or stuck. */
export const STALLED_DAYS = 7;
export const STUCK_DAYS = 21;
/** Days without activity from which a project is dimmed. */
export const IDLE_DAYS = 14;

/** fresh | stalled | stuck, depending on how long it has gone without moving. */
export function staleness(days) {
  if (days == null) return 'fresh';
  if (days >= STUCK_DAYS) return 'stuck';
  if (days >= STALLED_DAYS) return 'stalled';
  return 'fresh';
}

export const branchName = (branch) => (branch.is_main ? t('branch.main') : branch.name);

/** Who is on a step and since when, or that they have given no news since. */
export const workingText = (working) => t(working.quiet ? 'working.quiet' : 'working.since', {
  agent: working.by, when: recentAgo(working.since),
});

/* --------------------------------- model ---------------------------------- */

/**
 * Places each branch in a lane.
 *
 * The main one always goes on top. The rest, in order of appearance, in the
 * lane free along its whole stretch that is nearest to the one it comes
 * from, below it if there is a tie: when a branch is done or abandoned its
 * lane is freed right after its last dot (its chip shrinks to fit what is
 * left, chipRoom()) for the next ones, so a project with many short branches
 * doesn't end up taking half the screen. Nearest and not the first free one
 * from the top: a branch opened from one far down went up to a lane freed
 * near the top, and its fork crossed every lane in between.
 */
export function graphModel(project) {
  const all = project.entries;
  // Only steps taken are dots. An entry with nothing done (the one a branch is
  // opened with, usually) only carries the pending step, and that is what the
  // card shows: drawing it as a dot too would count as progress twice.
  const entries = all.filter(isStep);
  const branchOf = new Map(all.map((e) => [e.id, e.branch_id]));
  const forkOf = new Map(project.branches.map((b) => [b.id, b.fork_entry_id]));
  const { colOf, days } = dayColumns(all, forkOf);
  const columns = Math.max(days.reduce((n, d) => n + d.count, 0), 1);
  // A finished (closed) project asks for no more steps: no cards, and its
  // lines stop at their last dot.
  const finished = project.status === 'closed';

  const spans = project.branches.map((branch) => {
    const own = entries.filter((e) => e.branch_id === branch.id);

    // Where it comes from: the entry of the parent branch that was the tip
    // when it was opened. If it was left out of view, the branch enters from
    // the edge.
    let origin = null;
    if (!branch.is_main && branch.fork_entry_id != null && colOf.has(branch.fork_entry_id)) {
      origin = { col: colOf.get(branch.fork_entry_id), branchId: branchOf.get(branch.fork_entry_id) };
    }
    // The board only gets the latest entries: a branch with entries before
    // them, or opened from an entry before them, was already there when the
    // line in view starts, and its lane runs from the edge.
    const inView = all.filter((e) => e.branch_id === branch.id).length;
    const cut = (branch.entries_count ?? 0) > inView
      || (!branch.is_main && !origin && branch.fork_entry_id != null);
    // Without steps of its own yet, it starts where it was opened.
    const start = own.length ? colOf.get(own[0].id) : (origin?.col ?? 0);
    const card = branch.status === 'open' && !finished;
    const end = card ? Infinity : own.length ? colOf.get(own.at(-1).id) : start;
    // Done or abandoned: its chip goes after its last dot. One closed before
    // any step (abandoned as soon as it was opened, usually) ends where it
    // left, if that is in view; otherwise there is no line for it to end.
    const chip = !branch.is_main && branch.status !== 'open' && (own.length > 0 || origin != null);

    // An open branch shows even with no steps yet: it has its card.
    const visible = branch.is_main || own.length > 0 || card || chip;
    return { branch, own, start, end, origin, cut, visible, card, chip, lane: 0 };
  }).filter((s) => s.visible);

  // Lane allocation. A branch takes its lane from the step it was opened
  // from, not from its first dot: the corner that brings it there runs along
  // the lane too, and another branch ending in between would overlap it. One
  // that comes from before the view takes it from the edge.
  const occupied = [[]];
  const laneOf = new Map();
  for (const span of spans) {
    if (span.branch.is_main) { span.lane = 0; laneOf.set(span.branch.id, 0); continue; }
    const from = span.cut ? -1 : span.origin ? span.origin.col : span.start;
    const parent = laneOf.get(span.origin?.branchId ?? span.branch.parent_id) ?? 0;
    // A new lane at the bottom is always free; one in between, if it is nearer.
    let lane = occupied.length;
    for (let k = 1; k < occupied.length; k++) {
      const free = occupied[k].every(([a, b]) => span.end < a || from > b);
      if (free && distance(k, parent) < distance(lane, parent)) lane = k;
    }
    occupied[lane] ??= [];
    occupied[lane].push([from, span.end]);
    span.lane = lane;
    laneOf.set(span.branch.id, lane);
  }
  const laneCount = Math.max(1, occupied.length);
  const withCard = Array.from({ length: laneCount }, (_, k) =>
    spans.some((s) => s.lane === k && s.card));

  return { entries, colOf, columns, days, spans, laneOf, laneCount, withCard, finished };
}

/**
 * The column of every entry, and the days they make. Each day with steps is a run of columns, as
 * many as the branch with most steps that day needs: every branch starts the day at its first one.
 * A branch opened that same day starts after the step it leaves from, so the corner that brings it
 * goes forward. An entry with nothing done takes the column of its branch's last step (where a
 * branch opened from it leaves), or of where its branch was opened from.
 */
export function dayColumns(all, forkOf = new Map()) {
  const colOf = new Map();
  const days = [];
  let day = null;
  const usedToday = new Map();
  const lastStep = new Map();
  for (const e of all) {
    if (!isStep(e)) {
      colOf.set(e.id, lastStep.get(e.branch_id) ?? colOf.get(forkOf.get(e.branch_id)) ?? (day ? day.first : 0));
      continue;
    }
    const key = dayKey(e.date);
    if (day?.key !== key) {
      day = { key, date: e.date, first: day ? day.first + day.count : 0, count: 0 };
      days.push(day);
      usedToday.clear();
    }
    let index = (usedToday.get(e.branch_id) ?? -1) + 1;
    const from = lastStep.has(e.branch_id) ? null : colOf.get(forkOf.get(e.branch_id));
    if (from != null && from >= day.first) index = Math.max(index, from - day.first + 1);
    usedToday.set(e.branch_id, index);
    day.count = Math.max(day.count, index + 1);
    colOf.set(e.id, day.first + index);
    lastStep.set(e.branch_id, day.first + index);
  }
  return { colOf, days };
}

/** How far a lane is from its parent's, for choosing it: at the same distance, below wins. */
const distance = (lane, parent) => Math.abs(lane - parent) + (lane < parent ? 0.5 : 0);

/** Whether an entry is a step taken: something done (changes.js, the model's). */
export { isStep };

/** The left end of every lane's next obstacle after `span`'s last dot: where its chip must stop. */
function chipLimit(model, positions, span, fallback) {
  let limit = fallback;
  for (const other of model.spans) {
    if (other === span || other.cut) continue;
    // The next branch on its lane: its line (or the corner that brings it) starts at `from`.
    if (other.lane === span.lane) {
      const from = other.origin ? other.origin.col : other.start;
      if (from > span.end) limit = Math.min(limit, positions[from]);
      continue;
    }
    // A fork dropping across its lane, on its way from the parent's lane to its own.
    if (!other.origin || other.origin.col <= span.end) continue;
    const parent = model.laneOf.get(other.origin.branchId) ?? 0;
    if ((span.lane - parent) * (span.lane - other.lane) < 0) limit = Math.min(limit, positions[other.origin.col]);
  }
  return limit;
}

/* -------------------------------- drawing --------------------------------- */

const STEP = 30;           // spacing between columns
// What separates one day from the next, besides its shade: it doesn't grow with the zoom.
const DAY_GAP = 10;
const LEFT_MARGIN = 18;
const RIGHT_MARGIN = 26;   // how far the line goes on towards the card
// A lane with a card is as tall as its card, which depends on the text: this
// is only the first guess, corrected as soon as the card is measured.
const CARD_GUESS = 60;
const LANE_HEIGHT = 34;
const RADIUS = 8;
// How a finished project's main line ends: with a flag, a little after its
// last dot, before where the next column would be.
const END_MARK = 17;
// An abandoned branch: grey, its line dashed from where it left to its chip.
const ABANDONED = 'var(--kit-muted)';
// The chip a done or abandoned branch ends in (styles.css .graph__chip): its
// height, its disc with ✓ or ✕, how far from the last dot it starts, what it
// keeps clear of the next thing on its lane, the room around its name (its
// borders, the disc's inset, the disc, the gap, the padding after the name and
// a pixel of slack), the narrowest it is with the name cut, and the size and
// weight its name is measured with, in the app's font (appFont()). The style
// sheet must say the same.
const CHIP_HEIGHT = 26;
const CHIP_DISC = 18;
const CHIP_GAP = 2;
const CHIP_CLEAR = 3;
const CHIP_PAD = 2 + 3 + CHIP_DISC + 6 + 10 + 1;
const CHIP_MIN = 76;
const CHIP_FONT = '600 13px';
// A lane with nothing after its chip lends it the empty slot beside the cards,
// as wide as the cards' column is at its narrowest (.graph__cards): the branch
// just finished is the one most worth reading, and it ends near the drawing's end.
const CARDS_MIN = 150;
// The fade of older steps: how much colour the oldest loses per step the line
// has, and the least it keeps. A line of a few steps barely changes; from
// twelve on, the oldest keeps 45 %.
const FADE_PER_STEP = 5;
const FADE_FLOOR = 45;
// Gradient ids must be unique in the page, and the board draws many lines; in Cronum Work the
// page has other modules too, so they carry Next's name.
let gradientCount = 0;
// The row of dates over the days (styles.css .graph__date): the size its labels are measured at,
// the room a date needs beyond its own width for every day to show one (else the row says how long
// ago instead), and the least room between two labels (else the older one goes).
const DATE_FONT = '11px';
const DATE_ROOM = 12;
const DATE_APART = 8;

/**
 * The app's font, the one the chips and the dates are drawn in (styles.css: var(--kit-font), Geist,
 * or Inter in the Clean look), read off the page: a name is measured in the font it shows in.
 * Read again when the look changes.
 */
let fontFamily = null;
let fontLook = null;
function appFont() {
  const root = document.documentElement;
  const look = root.getAttribute?.('data-look') ?? '';
  if (fontFamily === null || look !== fontLook) {
    fontLook = look;
    const read = globalThis.getComputedStyle?.(root)?.getPropertyValue?.('--kit-font');
    fontFamily = String(read || '').trim() || 'system-ui, sans-serif';
  }
  return fontFamily;
}

/**
 * The lines drawn while the app's font was still on its way were measured in the one standing in
 * for it: once it has come (document.fonts), they are drawn again (refit()), once per font.
 */
const fontsAsked = new Set();
function whenFontCame(font) {
  const fonts = globalThis.document?.fonts;
  if (!fonts?.check || fontsAsked.has(font)) return;
  let ready = true;
  try { ready = fonts.check(font); } catch { return; }
  if (ready) return;
  fontsAsked.add(font);
  fonts.load(font).then(() => fonts.ready).then(() => {
    for (const line of zoomable) {
      if (line.node.isConnected) line.refit();
      else zoomable.delete(line);
    }
  }, () => {});
}

let measurer = null;
/** Width of a label in pixels, to make room for it before drawing it: `size` is its CSS font's weight and size. */
function textWidth(text, size = DATE_FONT) {
  measurer ??= document.createElement('canvas').getContext('2d');
  const font = `${size} ${appFont()}`;
  measurer.font = font;
  whenFontCame(font);
  return Math.ceil(measurer.measureText(text).width);
}

/** Bubble with the detail of a dot. There is only one, in Next's root, while it is mounted. */
let bubble = null;
let openAnchor = null;

export function closeBubble() {
  if (bubble) bubble.hidden = true;
  openAnchor = null;
}

/**
 * After the view was drawn again (a live notice): a bubble whose dot is gone (its line was drawn
 * again) closes, instead of staying where the dot was, over something else; one whose dot is still
 * there follows it, if a card drawn above it moved it.
 */
export function settleBubble() {
  if (!bubble || !openAnchor) return;
  if (!openAnchor.isConnected) closeBubble();
  else if (!bubble.hidden) positionBubble(bubble, openAnchor);
}

/** Shows the bubble with `children` next to `anchor`: above it if it fits, below if not. */
function placeBubble(bubble, anchor, children) {
  // replaceChildren doesn't skip gaps like append does: it would write "null".
  bubble.replaceChildren(...children.filter(Boolean));
  bubble.hidden = false;
  positionBubble(bubble, anchor);
  openAnchor = anchor;
}

/**
 * Above the dot when it fits, below if not, centred on it: within the screen on its own, within its
 * window in Cronum Work, beside the other modules' (the kit's placeFixed, which measures where the
 * window puts what is fixed in it, a window being moved too).
 */
function positionBubble(bubble, anchor) {
  placeFixed(bubble, anchor, { width: 320, above: true, center: true, gap: 10, margin: 12 });
}

/**
 * What a branch and a step are called where Cronum Work links them with other modules' things
 * (`data-ref`, the same refs as server/cards.js): dropped on one from another window, they are
 * linked. A branch by its lane and its dots, a step by its card while it is pending.
 */
export const branchRef = (branch, project) => ({
  'data-ref': `next:branch:${branch.id}`,
  'data-title': branch.is_main ? project.name : `${project.name} › ${branchName(branch)}`,
});
export const stepRef = (entry) => (entry?.next ? { 'data-ref': `next:step:${entry.id}`, 'data-title': entry.next } : {});

const bubbleHeader = (branch, project, title) => el('div', { class: 'bubble__header' },
  el('span', { class: 'color-dot', style: { background: branchColor(branch, project) } }),
  el('strong', { text: title }),
  project.branches.length > 1 ? el('span', { class: 'bubble__branch', text: branchName(branch) }) : null);

/** The detail of a step. The same dot again closes it. */
export function openBubble(anchor, entry, branch, project, mark = '') {
  if (!bubble) return;
  if (openAnchor === anchor) { closeBubble(); return; }
  placeBubble(bubble, anchor, [
    bubbleHeader(branch, project, longDate(entry.date)),
    mark ? el('p', { class: 'bubble__mark', text: mark }) : null,
    // What this step was, at a glance: its title and the start of what was
    // done, then, small, what came next (the step it left; its summary and
    // detail are on the card and in the project's history). A step from before
    // titles is only its text.
    entry.done_title?.trim() ? el('p', { class: 'bubble__title', text: entry.done_title }) : null,
    entry.done?.trim() ? el('p', { class: 'bubble__done', text: entry.done }) : null,
    !entry.done_title?.trim() && !entry.done?.trim()
      ? el('p', { class: 'bubble__title', text: entry.next })
      : entry.next?.trim() ? el('p', { class: 'bubble__next', text: t('bubble.next', { next: entry.next }) }) : null,
  ]);
}

const TITLE_EXCERPT = 60;

/**
 * A step's title, for lists: the title of what was done or, in steps from
 * before titles existed, the start of its text (its first sentence, cut at a
 * word if long). A step with nothing done says what it left pending.
 */
export function stepTitle(entry) {
  if (entry.done_title?.trim()) return entry.done_title;
  const text = (entry.done || '').replace(/\s+/g, ' ').trim();
  if (!text) return entry.next || '';
  const sentence = text.match(/^.+?[.!?](?=\s|$)/)?.[0] || text;
  if (sentence.length <= TITLE_EXCERPT) return sentence;
  const cut = sentence.slice(0, TITLE_EXCERPT);
  const space = cut.lastIndexOf(' ');
  return `${(space > TITLE_EXCERPT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/**
 * What the lines need from the page while Next is mounted in `root`, all of it taken away when
 * `signal` aborts: the bubble, the listeners that close it, and the observers every line shares.
 */
export function attachGraph(root, { signal }) {
  bubble = el('div', { class: 'bubble', 'data-part': 'bubble', role: 'tooltip', hidden: true });
  root.append(bubble);
  // Any tap outside, scrolling the page or Esc close the bubble. Tapping the
  // same dot leaves it for the click to close (and not reopen it right away).
  document.addEventListener('pointerdown', (ev) => {
    if (!openAnchor) return;
    if (ev.target.closest?.('[data-part="bubble"]') || ev.target.closest?.('.graph__dot') === openAnchor) return;
    closeBubble();
  }, { capture: true, signal });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && place.active) closeBubble(); }, { signal });
  // Only page scrolling: the line's own sliding doesn't count, because when a
  // dot is tapped the browser focuses it and sometimes shifts the line a pixel
  // to show it whole, and that closed the freshly opened bubble. Sliding it on
  // purpose starts with a press elsewhere, and that closes it.
  document.addEventListener('scroll', (ev) => {
    if (ev.target?.classList?.contains('graph')) return;
    if (ev.target?.closest?.('[data-part="bubble"]')) return;
    closeBubble();
  }, { capture: true, signal });
  window.addEventListener('resize', closeBubble, { signal });
  signal.addEventListener('abort', () => {
    closeBubble();
    bubble?.remove();
    bubble = null;
    // The lines go with Next: their observers let go of them, and heights still waiting are kept now.
    slotObserver?.disconnect();
    slotObserver = null;
    boxObserver?.disconnect();
    boxObserver = null;
    opening.clear();
    lines.clear();
    keepHeights();
    zoomWanted = null;
    if (zoomTimer) keepZoom();
    zoomable.clear();
    zoomControls.clear();
  }, { once: true });
}

/* --------------------------- a line drawn again --------------------------- */

// The lines on screen, by the name their view gives them (`keep`), and whether a board's has its
// whole history (hasWholeLine): lines.js, apart, so that state.js asks it without the drawing.

/** Whether `whole` (a project with all its entries) says the same as `part` (as the board has it), and more. */
function covers(whole, part) {
  if (!whole || !part || whole.id !== part.id) return false;
  const bare = (p) => JSON.stringify({ ...p, entries: null });
  if (bare(whole) !== bare(part)) return false;
  const byId = new Map(whole.entries.map((e) => [e.id, e]));
  return part.entries.every((e) => byId.has(e.id) && JSON.stringify(byId.get(e.id)) === JSON.stringify(e));
}

/** The first dot in view, and how far from the line's left edge: what stays in place when it is drawn again. */
function anchorOf(lay, left) {
  const dot = lay?.dots.find((d) => lay.positions[d.col] >= left);
  return dot ? { id: dot.entry.id, offset: lay.positions[dot.col] - left } : null;
}

/**
 * Draws the line of a project with its cards, which slide sideways together.
 * @param {object} project            with branches and entries
 * @param {object} options
 * @param {(branch) => void} options.onCard
 * @param {(branch) => void} [options.onChip]  a done or abandoned branch's chip, tapped
 * @param {() => Promise<object>} [options.loadAll]  the project with all its entries, for
 *   when the person slides back past the ones it came with (the board only gets the latest)
 * @param {string} [options.keep]  the line's name in its view (`board:12`): drawn again while the
 *   one before is on screen, it stays where that one was slid to, with the history it had loaded
 * @returns the line with its row of dates over it
 */
export function drawGraph(project, { onCard, onChip = null, loadAll = null, keep = null } = {}) {
  const node = el('div', { class: 'graph' });
  // The row of dates goes over the line's box and not in it: the box slides sideways, and so
  // nothing in it can stay at the top of the page while it goes down. Its labels follow the
  // line across (followLine()).
  const track = el('div', { class: 'graph__track' });
  const box = el('div', { class: 'graph-box' }, el('div', { class: 'graph__dates', 'aria-hidden': 'true' }, track), node);
  followers.set(node, () => followLine(node, track));
  // A line that doesn't fill its box while it has older steps brings them at once (toEnds()).
  fillers.set(node, () => loadOlder());
  node.addEventListener('scroll', () => followLine(node, track), { passive: true });
  const before = keep ? lines.get(keep) : null;
  const was = before?.node.isConnected ? before.state() : null;
  let shown = project;
  // The project with its whole history, once the person went back past what the board brought.
  let whole = null;
  const complete = (p) => p.entries.length >= (p.entries_count ?? 0);
  let fetchWhole = false;
  if (was?.whole && loadAll) {
    if (complete(project)) whole = project;
    else if (covers(was.whole, project)) shown = whole = was.whole;
    // It changed since it was loaded whole: the whole of it again, at once.
    else fetchWhole = true;
  }
  let loading = false;
  const older = () => Boolean(loadAll) && !loading && shown.entries.length < (shown.entries_count ?? 0);
  // Near the start of what it has, the rest of the history comes and the line
  // grows to the left, keeping in view what was in view.
  const loadOlder = async () => {
    if (!older()) return;
    loading = true;
    try {
      const all = await loadAll();
      if (!node.isConnected || !all?.entries) return;
      const width = node.scrollWidth;
      const fromEnd = width - node.scrollLeft;
      shown = all;
      whole = all;
      lay = buildGraph(node, all, { onCard, onChip, track });
      node.scrollLeft = node.scrollWidth - fromEnd;
      followLine(node, track);
      sliding.grew(node.scrollWidth - width);
    } catch {
      // Without network the line stays as it is: what it has is still there.
      loadAll = null;
    } finally {
      loading = false;
    }
  };
  let lay = buildGraph(node, shown, { onCard, onChip, track });
  // Where it opens: at its end, or, drawn again away from it, with the same step where it was.
  let from = null;
  if (was && !was.atEnd) {
    const col = was.anchor ? lay.dots.find((d) => d.entry.id === was.anchor.id)?.col : undefined;
    const left = col !== undefined ? lay.positions[col] - was.anchor.offset : null;
    from = left !== null ? () => left : (width) => width - was.fromEnd;
  }
  const sliding = slide(node, { nearStart: loadOlder, from });
  if (keep) {
    lines.set(keep, {
      node,
      whole: () => whole,
      state: () => ({
        atEnd: sliding.atEnd(),
        anchor: anchorOf(lay, node.scrollLeft),
        fromEnd: node.scrollWidth - node.scrollLeft,
        whole,
      }),
    });
    // Lines of views no longer on screen let go of what they drew.
    if (lines.size > 64) for (const [name, line] of lines) if (!line.node.isConnected) lines.delete(name);
  }
  // Drawn again at the zoom of now, keeping over the same moment of the line the point `px`
  // across its box (the pointer, the middle of two fingers); without one, at its end if it was
  // there, else with its middle where it was.
  const redraw = (px = null) => {
    const atEnd = px == null && sliding.atEnd();
    const at = px ?? node.clientWidth / 2;
    const point = pointAt(node, lay, at);
    lay = buildGraph(node, shown, { onCard, onChip, track });
    node.scrollLeft = atEnd ? node.scrollWidth : leftFor(node, lay, point, at);
    followLine(node, track);
  };
  const rezoom = (px = null) => {
    if (!node.isConnected || lay.zoom === zoomNow()) return;
    redraw(px);
  };
  // Drawn again as it is, once the app's font has come: its chips and dates measured in it.
  const refit = () => { if (node.isConnected) redraw(); };
  const zooming = { node, rezoom, refit };
  zoomGestures(node, zooming);
  zoomable.add(zooming);
  if (zoomable.size > 64) for (const line of zoomable) if (!line.node.isConnected) zoomable.delete(line);
  if (fetchWhole) loadOlder();
  return box;
}

/** What puts each line's row of dates where the line is, by the line's box. */
const followers = new WeakMap();
/**
 * What brings each line the rest of its history, by the line's box. The board sends the latest
 * steps of every project, and those of a few busy days stand in a few columns: such a line opened
 * short, beside its cards, until it was pulled at.
 */
const fillers = new WeakMap();

/** The row of dates of `node`'s line, moved across with it: by where its drawing starts and how far it is slid. */
function followLine(node, track) {
  track.style.transform = `translateX(${canvasLeft(node) - node.scrollLeft}px)`;
}

/**
 * The row of dates stays under the view's head (the kit's, sticky too) while the page goes down
 * the line: how tall that head is, read with the rest of the lines' sizes (toEnds()).
 */
function headHeight(node) {
  return node.closest('.main-area')?.querySelector(':scope > section > .kit-head')?.offsetHeight || 0;
}

/** Fills `node` with the line and the cards, and `track` with the dates; answers where its dots went across (layout()). */
function buildGraph(node, project, { onCard, onChip, track }) {
  const model = graphModel(project);
  const { withCard, spans } = model;
  // Across, nothing depends on the heights of the cards: worked out once, not on every repaint.
  const lay = layout(model, { zoom: zoomNow() });
  track.style.width = `${lay.width}px`;
  track.replaceChildren(
    // Every other day shaded, counting from the latest: today's band is always the same.
    ...lay.bands.map((b, i) => el('span', {
      class: `graph__day${(lay.bands.length - 1 - i) % 2 ? ' is-shaded' : ''}`,
      style: { left: `${b.left}px`, width: `${b.right - b.left}px` },
    })),
    ...lay.bands.filter((b) => b.label).map((b) => el('span', {
      class: `graph__date${b.exact ? ' is-exact' : ''}`, style: { left: `${b.labelAt}px` }, text: b.label,
    })));

  // The cards go first, in normal flow: one slot per lane, the card's own
  // height or a thin one when the lane has none. That way a one-line step
  // takes one line, and the line is drawn to match the slots, not the other
  // way round.
  const cards = el('div', { class: 'graph__cards' });
  const slots = withCard.map(() => el('div', { class: 'graph__slot' }));
  cards.append(...slots);
  const severalBranches = project.branches.length > 1;
  for (const s of spans) {
    if (!s.card) continue;
    const branch = s.branch;
    const level = project.status === 'active' ? staleness(daysSince(branch.last_at)) : 'fresh';
    slots[s.lane].classList.add('has-card');
    const working = branch.working;
    slots[s.lane].append(el('button', {
      type: 'button',
      class: `card is-${level}${working && !working.quiet ? ' is-working' : ''}${branch.tip?.pending || branch.pending ? ' is-pending' : ''}`,
      style: { '--branch-color': branchColor(branch, project) },
      ...(branch.tip?.next ? stepRef(branch.tip) : branchRef(branch, project)),
      onClick: () => onCard?.(branch),
    },
    el('span', { class: 'card__header' },
      el('span', { class: 'card__branch', text: severalBranches ? branchName(branch) : t('board.next') }),
      // Someone on it says more than how long it has waited: it is moving now.
      // Without news for a while it stays, greyed, until someone logs or frees it.
      working
        ? el('span', {
          class: `card__working${working.quiet ? ' is-quiet' : ''}`,
          title: workingText(working),
          text: working.quiet
            ? `${working.by} · ${recentAgo(working.since)}`
            : t('working.badge', { agent: working.by }),
        })
        : el('span', { class: 'card__when', text: branch.last_at ? timeAgo(branch.last_at) : '' })),
    // Only the title, so it reads at a glance and the row stays low: tapping
    // the card opens the step with its detail.
    el('span', { class: `card__text${branch.tip?.next ? '' : ' is-empty'}`,
      text: branch.tip?.next || t('board.noNext') })));
  }

  // The chips are buttons over the drawing, so they can be focused and their names cut with an
  // ellipsis; across they are placed once, down at every repaint, on the centre of their lane.
  const chips = lay.chips.map((chip) => chipButton(chip, project, onChip));
  const canvas = el('div', { class: 'graph__canvas' }, ...chips);
  node.replaceChildren(el('div', { class: 'graph__strip' }, el('div', { class: 'graph__line' }, canvas), cards));

  let drawn = '';
  let shown = null;
  // The heights this line had when it was last drawn with these same cards (a redraw: a live
  // notice, the server's answer after the device's copy), else a guess.
  const remembered = heightsKey(project, spans);
  const paint = (heights) => {
    const key = heights.join();
    if (key === drawn) return;
    drawn = key;
    rememberHeights(remembered, heights);
    const drawing = drawLines(project, model, lay, heights);
    const centres = centresOf(heights);
    lay.chips.forEach((chip, i) => {
      chips[i].style.top = `${centres[chip.span.lane] - CHIP_HEIGHT / 2}px`;
    });
    if (!shown) {
      shown = drawing;
      canvas.prepend(drawing);
      return;
    }
    // The heights don't change the width: whatever is in view stays in view. But Safari takes
    // the line back to its start when the <svg> itself is replaced, even by an identical one, and
    // not when what is inside it changes: the drawing goes into the same <svg>.
    for (const { name, value } of drawing.attributes) shown.setAttribute(name, value);
    shown.replaceChildren(...drawing.childNodes);
  };
  const guess = withCard.map((card) => (card ? CARD_GUESS : LANE_HEIGHT));
  const known = laneHeights().get(remembered);
  paint(known?.length === guess.length ? known : guess);
  // Once in the page, the real heights. The observer runs after layout and
  // before paint, so the first guess is never seen.
  watchSlots(slots, guess.slice(), paint);
  return lay;
}

/** The centre of each lane, down, for its height. */
function centresOf(heights) {
  const centres = [];
  let total = 0;
  for (const h of heights) { centres.push(total + h / 2); total += h; }
  return centres;
}

/**
 * The chip a done or abandoned branch ends in: its colour (grey for an abandoned one), a ✓ or ✕
 * and its name, as much of it as its room allows (layout()). Tapped, it opens the branch.
 */
function chipButton({ span, left, width, whole, collapsed }, project, onChip) {
  const branch = span.branch;
  const status = branch.status === 'abandoned' ? 'abandoned' : 'done';
  const name = branchName(branch);
  return el('button', {
    type: 'button',
    class: `graph__chip is-${status}${collapsed ? ' is-collapsed' : ''}`,
    // An abandoned one takes its grey from styles.css: an inline colour would win over it.
    style: {
      left: `${left}px`, width: `${width}px`,
      ...(status === 'done' ? { '--branch-color': branchColor(branch, project) } : {}),
    },
    'aria-label': t(`graph.chip.${status}`, { name }),
    // The whole name on hover, where it doesn't show whole.
    title: whole ? null : name,
    ...branchRef(branch, project),
    onClick: () => onChip?.(branch),
  },
  el('span', { class: 'graph__chip-disc', 'aria-hidden': 'true' }),
  collapsed ? null : el('span', { class: 'graph__chip-name', 'aria-hidden': 'true', text: name }));
}

/* ------------------------- every line of the page at once ------------------------- */

// The board draws a line per project, and each one measured its cards and slid to its end on its
// own: each read the page's geometry right after the one before had changed it, so the browser laid
// the whole board out again for every project, twice (with 23 projects, a third of a second before
// the first paint). Now every line shares one observer of the slots of its cards and one of its
// box, the sizes come from the observer without asking the page, and the lines that open at their
// end read all their widths before any of them moves.

/**
 * The heights of the lanes each line was drawn with, by project and by what its cards say, kept
 * in this browser (next.lines): a line drawn again with the same cards, in this page or the next
 * one (the board from the device's copy), comes out right the first time, not measured and drawn
 * twice. Only sizes, under a hash of what they were measured for. A wrong one is measured anyway.
 */
const LINES = 'next.lines';
const HEIGHTS_KEPT = 200;
let heightsRead = null;
/** The heights kept, read from the browser the first time a line is drawn. */
function laneHeights() {
  heightsRead ??= new Map((() => {
    try { return Object.entries(JSON.parse(readStored(LINES, '{}'))).filter(([, h]) => Array.isArray(h)); } catch { return []; }
  })());
  return heightsRead;
}
let keeping = 0;
function keepHeights() {
  if (!keeping) return;
  clearTimeout(keeping);
  keeping = 0;
  writeStored(LINES, JSON.stringify(Object.fromEntries(laneHeights())));
}
function rememberHeights(key, heights) {
  const kept = laneHeights();
  kept.delete(key);
  kept.set(key, heights);
  while (kept.size > HEIGHTS_KEPT) kept.delete(kept.keys().next().value);
  clearTimeout(keeping);
  keeping = setTimeout(keepHeights, 1000);
}

/** FNV-1a, 32 bits: a short name for a long key. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function heightsKey(project, spans) {
  const cards = spans.filter((s) => s.card).map((s) => [s.lane, s.branch.id, s.branch.tip?.next || '', s.branch.working?.by || '', s.branch.working?.quiet || '']);
  return hash(JSON.stringify([project.id, project.branches.length > 1, cards]));
}

const slotOf = new WeakMap();
let slotObserver = null;
/** Calls `paint(heights)` with the heights of `slots` whenever any of them changes. */
function watchSlots(slots, heights, paint) {
  if (typeof ResizeObserver !== 'function') return;
  slotObserver ??= new ResizeObserver((entries) => {
    const changed = new Set();
    for (const entry of entries) {
      const of = slotOf.get(entry.target);
      // A line drawn again or gone: its slots are let go.
      if (!of || !entry.target.isConnected) { slotObserver.unobserve(entry.target); continue; }
      const box = entry.borderBoxSize?.[0];
      const height = box ? box.blockSize : entry.target.getBoundingClientRect().height;
      of.line.heights[of.index] = Math.round(height * 10) / 10;
      changed.add(of.line);
    }
    for (const line of changed) line.paint(line.heights.slice());
  });
  const line = { heights, paint };
  slots.forEach((slot, index) => {
    slotOf.set(slot, { line, index });
    slotObserver.observe(slot);
  });
}

/**
 * Scrolls each line to its end, or to where `where(width)` says: all the widths are read first,
 * then every line moves.
 */
function toEnds(scrollers, where = []) {
  const widths = scrollers.map((s) => (s.isConnected ? s.scrollWidth : null));
  const boxes = scrollers.map((s) => (s.isConnected ? s.clientWidth : 0));
  const heads = scrollers.map((s) => (s.isConnected ? headHeight(s) : 0));
  scrollers.forEach((s, i) => {
    if (widths[i] == null) return;
    const dates = s.parentNode?.querySelector(':scope > .graph__dates');
    if (dates) dates.style.top = `${heads[i]}px`;
    // Out of sight (in Work, its window behind another's tab) it has no width: it goes to its
    // end when it has one again (keepAtEnd), which Safari, that may not say it had none, needs.
    if (!widths[i]) {
      const of = endOf.get(s);
      if (of) of.width = 0;
      return;
    }
    s.scrollLeft = where[i] ? where[i](widths[i]) : widths[i];
  });
  // Where it didn't move there is no scroll to say so.
  for (const s of scrollers) followers.get(s)?.();
  // Shorter than its box: nothing to slide, so the rest of its history now.
  scrollers.forEach((s, i) => { if (widths[i] && widths[i] <= boxes[i] + 1) fillers.get(s)?.(); });
}

/** The lines opening at the next frame, each with where (null: at its end). */
const opening = new Map();
/** At the next frame, before it is painted: the line opens on its end, or where `from(width)` says. */
function openAtEnd(scroller, from = null) {
  if (!opening.size) {
    requestAnimationFrame(() => {
      const all = [...opening];
      opening.clear();
      toEnds(all.map(([s]) => s), all.map(([, where]) => where));
    });
  }
  opening.set(scroller, from);
}

const endOf = new WeakMap();
let boxObserver = null;
/** The line keeps to its end when its width changes, if `atEnd()` says it was there. */
function keepAtEnd(scroller, atEnd) {
  if (typeof ResizeObserver !== 'function') return;
  boxObserver ??= new ResizeObserver((entries) => {
    const ends = [];
    for (const entry of entries) {
      const of = endOf.get(entry.target);
      if (!of || !entry.target.isConnected) { boxObserver.unobserve(entry.target); continue; }
      // The first answer is only its width as it opens: opening at the end is openAtEnd's.
      const width = entry.contentRect.width;
      const changed = of.width != null && width !== of.width;
      of.width = width;
      if (changed && of.atEnd()) ends.push(entry.target);
      // Its width moves where a short line's drawing starts, and its dates with it.
      else if (changed) followers.get(entry.target)?.();
    }
    toEnds(ends);
  });
  endOf.set(scroller, { atEnd, width: null });
  boxObserver.observe(scroller);
}

/* ---------------------------------- zoom ---------------------------------- */

// The lines zoom sideways, all of them at once and the same on every view: a factor on the
// spacing of the columns, kept on this device. Below ZOOM_MIN a column is narrower than a dot
// and a collapsed chip after it, which the lanes count on being freed for. The buttons go a
// ZOOM_STEP at a time; a mouse wheel's notch about as much, a trackpad's pinch smoothly.
const ZOOM = 'next.zoom';
const ZOOM_MIN = 0.8;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const WHEEL_ZOOM = 0.005;
// The line under the gesture follows it at every frame; the rest of the page's lines once it has
// rested this long, since drawing a whole board again at every frame of a pinch would stutter.
const ZOOM_REST_MS = 250;

const clampZoom = (zoom) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(zoom) ? zoom : 1));
let zoomLevel = null;
/** The lines' zoom on this device: read from the browser the first time, then kept here. */
const zoomNow = () => (zoomLevel ??= clampZoom(Number(readStored(ZOOM, '1'))));

/** Every line drawn (its node and how it is drawn again at another zoom), and the zoom buttons. */
const zoomable = new Set();
const zoomControls = new Set();
/** The zoom asked for and not drawn yet (it is drawn at the next frame), with who asked. */
let zoomWanted = null;
let zoomTimer = 0;
const zoomTarget = () => zoomWanted?.level ?? zoomNow();

function keepZoom() {
  clearTimeout(zoomTimer);
  zoomTimer = 0;
  writeStored(ZOOM, String(Math.round(zoomNow() * 1000) / 1000));
}

/** Zooms every line to `level`; `line` and `px`: the one under the gesture, and where across it. */
function zoomTo(level, line = null, px = null) {
  if (!zoomWanted) requestAnimationFrame(applyZoom);
  zoomWanted = { level: clampZoom(level), line, px };
}

function applyZoom() {
  if (!zoomWanted) return;
  const { level, line, px } = zoomWanted;
  zoomWanted = null;
  if (level === zoomNow()) return;
  zoomLevel = level;
  line?.rezoom(px);
  for (const control of zoomControls) {
    if (control.group.isConnected) control.sync();
    else zoomControls.delete(control);
  }
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    keepZoom();
    for (const other of zoomable) {
      if (other.node.isConnected) other.rezoom();
      else zoomable.delete(other);
    }
  }, line ? ZOOM_REST_MS : 0);
}

/** The buttons that zoom the lines out and in (the kit's zoom-out, zoom-in), for a view's bar; `again`, ones it made before. */
export function zoomControl(again = null) {
  // The same buttons, moved into a bar drawn again: in step with the zoom of now, and heard again.
  const kept = again && zoomKept.get(again);
  if (kept) {
    kept.sync();
    zoomControls.add(kept);
    return again;
  }
  const button = (way, label, factor) => el('button', {
    type: 'button', class: `kit-icon-btn graph-zoom__${way}`, 'aria-label': t(label), title: t(label),
    onClick: () => zoomTo(zoomTarget() * factor),
  }, icon(`zoom-${way}`));
  const out = button('out', 'graph.zoomOut', 1 / ZOOM_STEP);
  const into = button('in', 'graph.zoomIn', ZOOM_STEP);
  const group = el('div', { class: 'graph-zoom', role: 'group', 'aria-label': t('graph.zoom') }, out, into);
  const sync = () => {
    out.disabled = zoomNow() <= ZOOM_MIN;
    into.disabled = zoomNow() >= ZOOM_MAX;
  };
  sync();
  // A view drawn again makes its buttons again: the ones no longer on screen go.
  if (zoomControls.size > 8) for (const control of zoomControls) if (!control.group.isConnected) zoomControls.delete(control);
  const control = { group, sync };
  zoomControls.add(control);
  zoomKept.set(group, control);
  return group;
}
/** The buttons zoomControl() made, by their group: what zoomControl(group) takes again. */
const zoomKept = new WeakMap();

/**
 * Ctrl or cmd with the wheel (a trackpad's pinch comes as that too) and two fingers zoom the line
 * under them. touch-action (styles.css) keeps the browser from zooming the page there, so the
 * touches are only listened to (passive): a listener that could cancel them would make every
 * finger sliding a line wait for the page.
 */
function zoomGestures(node, line) {
  const across = (clientX) => clientX - node.getBoundingClientRect().left;
  node.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    const dy = Math.max(-50, Math.min(50, ev.deltaY * (ev.deltaMode === 1 ? 16 : 1)));
    zoomTo(zoomTarget() * Math.exp(-dy * WHEEL_ZOOM), line, across(ev.clientX));
  }, { passive: false });
  let pinch = null;
  const spread = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
  node.addEventListener('touchstart', (ev) => {
    pinch = ev.touches.length === 2 ? { spread: spread(ev.touches), zoom: zoomTarget() } : null;
  }, { passive: true });
  node.addEventListener('touchmove', (ev) => {
    if (!pinch || ev.touches.length !== 2) return;
    const [a, b] = ev.touches;
    zoomTo(pinch.zoom * (spread(ev.touches) / pinch.spread), line, across((a.clientX + b.clientX) / 2));
  }, { passive: true });
  const lift = (ev) => { if (ev.touches.length < 2) pinch = null; };
  node.addEventListener('touchend', lift, { passive: true });
  node.addEventListener('touchcancel', lift, { passive: true });
}

/**
 * What is under `px` across the line's box: a column and how far towards the next (a fraction),
 * a distance before the first one, or, past the last, a distance from the end (the cards).
 */
function pointAt(node, lay, px) {
  const x = node.scrollLeft + px - canvasLeft(node);
  const p = lay.positions;
  if (x >= p.at(-1)) return { fromEnd: node.scrollWidth - node.scrollLeft - px };
  if (x <= p[0]) return { before: p[0] - x };
  let col = 0;
  while (p[col + 1] <= x) col++;
  return { col, fraction: (x - p[col]) / (p[col + 1] - p[col]) };
}

/** The scrollLeft that puts `point` (pointAt()) back under `px`. */
function leftFor(node, lay, point, px) {
  if (point.fromEnd != null) return node.scrollWidth - point.fromEnd - px;
  const p = lay.positions;
  const x = point.before != null ? p[0] - point.before
    : p[point.col] + point.fraction * ((p[point.col + 1] ?? p[point.col]) - p[point.col]);
  return canvasLeft(node) + x - px;
}

/** Where the drawing starts in the line's strip: a short line sits next to the cards. */
const canvasLeft = (node) => node.querySelector('.graph__canvas')?.offsetLeft || 0;

/* -------------------------------- sliding --------------------------------- */

// How far a mouse has to move with the button down for it to be a drag and
// not a click on a dot or a card.
const DRAG_START = 5;
// Let go with the cards cut by less than this share of their width, they come
// back whole: the line doesn't stay with them showing at 98 %.
const SNAP = 0.45;
// How long the line has to be still for it to count as let go.
const SETTLE_MS = 140;
// A scroll this long after the person last touched it is the browser's: Safari takes a line
// back to its start when its window comes back in sight.
const INPUT_MS = 1000;

/**
 * The line and its cards slide sideways together, with no bar: by finger or
 * trackpad as any scrolled box, and by dragging with the mouse. They open on
 * the end, the cards whole; let go near it, they go back to it on their own.
 * Near the start, `nearStart` is asked for what came before. A line drawn again where the one
 * before had been slid to opens there instead (`from(width)`, its scrollLeft).
 */
function slide(scroller, { nearStart, from = null }) {
  const rest = () => scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft;
  const toEnd = (smooth = false) => {
    if (smooth) scroller.scrollTo({ left: scroller.scrollWidth, behavior: 'smooth' });
    else scroller.scrollLeft = scroller.scrollWidth;
  };
  let atEnd = !from;
  let touching = false;
  let drag = null;
  let dragged = false;
  let timer = 0;

  const settle = () => {
    const cards = scroller.querySelector('.graph__cards')?.offsetWidth || 0;
    const left = rest();
    if (left > 1 && left < Math.max(48, cards * SNAP)) toEnd(true);
  };
  const later = () => {
    clearTimeout(timer);
    if (!touching && !drag) timer = setTimeout(settle, SETTLE_MS);
  };

  // What came before is asked for when the person goes towards it: sliding
  // away from the end into the first half screen, or pulling at the start
  // when there is nothing left to slide (a short line doesn't slide at all).
  // Not just for being near the start: a short line opens there.
  const pulled = () => { if (scroller.scrollLeft <= 1) nearStart?.(); };
  let input = -Infinity;
  const touched = () => { input = performance.now(); };
  for (const type of ['touchstart', 'touchmove', 'wheel', 'pointerdown', 'keydown', 'focusin']) {
    scroller.addEventListener(type, touched, { passive: true });
  }
  scroller.addEventListener('scroll', () => {
    // Out of sight it has nowhere to be; moved without the person, it stays on its end.
    if (!scroller.clientWidth) return;
    if (atEnd && performance.now() - input > INPUT_MS) {
      if (rest() > 2) toEnd();
      return;
    }
    atEnd = rest() <= 2;
    if (!atEnd && scroller.scrollLeft < scroller.clientWidth / 2) nearStart?.();
    later();
  }, { passive: true });
  scroller.addEventListener('wheel', (ev) => { if (ev.deltaX < 0) pulled(); }, { passive: true });
  // A finger still on the screen hasn't let go, even if it stops moving.
  let fingerX = 0;
  scroller.addEventListener('touchstart', (ev) => {
    touching = true;
    fingerX = ev.touches[0]?.clientX ?? 0;
    clearTimeout(timer);
  }, { passive: true });
  scroller.addEventListener('touchmove', (ev) => {
    if ((ev.touches[0]?.clientX ?? 0) - fingerX > DRAG_START) pulled();
  }, { passive: true });
  const untouch = () => { touching = false; later(); };
  scroller.addEventListener('touchend', untouch, { passive: true });
  scroller.addEventListener('touchcancel', untouch, { passive: true });

  // The mouse drags it: a box without a bar has no other way for it.
  scroller.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
    drag = { id: ev.pointerId, x: ev.clientX, left: scroller.scrollLeft, moved: false };
  });
  scroller.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_START) return;
      drag.moved = true;
      scroller.setPointerCapture(ev.pointerId);
      scroller.classList.add('is-dragging');
    }
    scroller.scrollLeft = drag.left - dx;
    if (dx > 0) pulled();
  });
  const release = () => {
    if (!drag) return;
    dragged = drag.moved;
    drag = null;
    scroller.classList.remove('is-dragging');
    if (!dragged) return;
    settle();
    // The click that follows letting go is not one: it would open the dot or
    // the card under the pointer. If none comes, the next one counts.
    setTimeout(() => { dragged = false; });
  };
  scroller.addEventListener('pointerup', release);
  scroller.addEventListener('pointercancel', release);
  scroller.addEventListener('click', (ev) => {
    if (!dragged) return;
    dragged = false;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);

  // It opens on the end, and keeps to it when its width changes if it was
  // there: rotating the phone mustn't leave the cards cut.
  keepAtEnd(scroller, () => atEnd);
  openAtEnd(scroller, from);
  return {
    /** The line grew on the left by `delta` px: a drag under way goes on from where it is. */
    grew(delta) { if (drag) drag.left += delta; },
    /** Whether it is at its end (or was last seen there). */
    atEnd: () => atEnd,
  };
}

/**
 * Where everything goes across: the dot of each step, the x of each column, the band of each day
 * with its label, the width of the whole line at `zoom`, and the chip each done or abandoned
 * branch ends in.
 */
function layout(model, { zoom = 1 } = {}) {
  const { entries, colOf, columns, days } = model;
  const dots = entries.map((e) => ({ col: colOf.get(e.id), branchId: e.branch_id, entry: e }));

  // Columns evenly spaced, and a gap between one day and the next. The first day's band starts
  // within the drawing, however far it is zoomed.
  const step = STEP * zoom;
  const dayOf = new Array(columns).fill(0);
  days.forEach((d, i) => { for (let c = d.first; c < d.first + d.count; c++) dayOf[c] = i; });
  const first = Math.max(LEFT_MARGIN, (step + DAY_GAP) / 2);
  const positions = Array.from({ length: columns }, (_, c) => first + c * step + dayOf[c] * DAY_GAP);
  fanRoom(model, positions);
  const width = positions[columns - 1] + RIGHT_MARGIN;
  const bands = dayBands(days, positions, step);

  // Each chip takes the room on its lane up to the next thing there: its whole name if it fits,
  // cut down to CHIP_MIN, and below that only its disc. Zooming in gives it more.
  const chips = [];
  for (const span of model.spans) {
    if (!span.chip) continue;
    const left = positions[span.end] + RADIUS + CHIP_GAP;
    const room = chipLimit(model, positions, span, width + CARDS_MIN) - CHIP_CLEAR - left;
    const whole = CHIP_PAD + textWidth(branchName(span.branch), CHIP_FONT);
    if (room >= whole) chips.push({ span, left, width: whole, whole: true });
    else if (room >= CHIP_MIN) chips.push({ span, left, width: Math.floor(room) });
    else chips.push({ span, left, width: CHIP_DISC, collapsed: true });
  }
  return { dots, positions, width, chips, zoom, bands };
}

/**
 * Each day's band across, and what the row over it says: its date where every day has room for
 * one, else how long ago, only where that changes ("today", "1 day ago", "1 week ago"…). Labels
 * that would touch leave the older one out: what is recent is what is read first.
 */
function dayBands(days, positions, step) {
  const bands = days.map((d) => {
    const left = positions[d.first] - (step + DAY_GAP) / 2;
    const right = positions[d.first + d.count - 1] + (step + DAY_GAP) / 2;
    return { day: d, left, right, centre: (left + right) / 2, date: shortDate(d.date), ago: dayAgo(daysSince(d.date)) };
  });
  const roomy = bands.every((b) => b.right - b.left >= textWidth(b.date) + DATE_ROOM);
  let edge = Infinity;
  let said = null;
  for (let i = bands.length - 1; i >= 0; i--) {
    const b = bands[i];
    b.exact = roomy;
    const text = roomy ? b.date : b.ago;
    if (!roomy && text === said) continue;
    said = text;
    // Over the middle of its day, but clear of the drawing's left edge, where the line fades out
    // (styles.css .graph, .graph__dates): the oldest day's would be cut there.
    const half = textWidth(text) / 2;
    const at = Math.max(b.centre, half + 22);
    if (at + half > edge - DATE_APART) continue;
    b.label = text;
    b.labelAt = at;
    edge = at - half;
  }
  return bands;
}

/** What each dot of every line opens: dot → function. */
const dotOpens = new WeakMap();

/** The SVG with lanes, curves and dots, for the given lane heights. */
function drawLines(project, model, lay, heights) {
  const { entries, columns, spans, laneOf, finished } = model;
  const branches = new Map(project.branches.map((b) => [b.id, b]));

  const centres = centresOf(heights);
  const totalHeight = heights.reduce((sum, h) => sum + h, 0);

  const { dots, positions, width, bands } = lay;
  const x = (col) => positions[col];
  const y = (lane) => centres[lane];

  const canvas = svg('svg', {
    class: 'graph__svg', width, height: totalHeight, viewBox: `0 0 ${width} ${totalHeight}`,
    role: 'group', 'aria-label': t('board.timeline'),
  });

  // Older steps paler: on a long line the colour fades towards the left, so
  // the eye goes to what is recent; a short one stays whole. Lines and
  // connectors take it from a gradient across the drawing, dots from their
  // column, so both agree wherever they meet.
  const faded = columns < 2 ? 100 : Math.max(FADE_FLOOR, 100 - FADE_PER_STEP * (columns - 1));
  const strength = (col) => (faded >= 100 ? 100 : faded + ((100 - faded) * col) / (columns - 1));
  const tint = (color, pct) => (pct >= 100 ? color
    : `color-mix(in srgb, ${color} ${Math.round(pct)}%, var(--kit-panel))`);
  const defs = svg('defs');
  canvas.append(defs);
  // The days, every other one shaded as in the row of dates, behind everything.
  bands.forEach((b, i) => {
    if ((bands.length - 1 - i) % 2) {
      canvas.append(svg('rect', { x: b.left, y: 0, width: b.right - b.left, height: totalHeight, class: 'graph__shade' }));
    }
  });
  const gradients = new Map();
  const stroke = (color) => {
    if (faded >= 100) return color;
    if (!gradients.has(color)) {
      const id = `next-fade-${++gradientCount}`;
      defs.append(svg('linearGradient', {
        id, gradientUnits: 'userSpaceOnUse', x1: x(0), y1: 0, x2: x(columns - 1), y2: 0,
      },
      svg('stop', { offset: 0, style: { stopColor: tint(color, faded) } }),
      svg('stop', { offset: 1, style: { stopColor: color } })));
      gradients.set(color, `url(#${id})`);
    }
    return gradients.get(color);
  };

  // Where each branch leaves its parent: on a rail of its own (rails()), so branches opened from
  // the same step never share a line.
  const railOf = rails(spans, laneOf, x);

  // Segments of each branch; the connectors between lanes go after them.
  const connectors = [];
  for (const s of spans) {
    // An abandoned branch is grey from where it left to its chip, and dashed.
    const abandoned = s.branch.status === 'abandoned';
    const base = abandoned ? ABANDONED : branchColor(s.branch, project);
    const color = stroke(base);
    const yy = y(s.lane);
    // Where its line starts: the edge, if it comes from before what is in
    // view; else its first dot or, with no steps yet, right after the corner
    // that brings it from where it was opened. A stub just before its first
    // dot, as it once was, read as a loose dash in the middle of the line.
    let from = x(0);
    if (s.cut) from = 0;
    else if (s.own.length) from = x(s.start);
    else if (s.origin) from = (railOf.get(s) ?? x(s.origin.col)) + CORNER;
    let to = s.end === Infinity ? width : x(s.end);
    const flagged = finished && s.branch.is_main;
    // The line goes on to its chip, or a little to its flag.
    if (s.chip) to = x(s.end) + RADIUS + CHIP_GAP;
    if (flagged) to = x(s.end) + END_MARK - 4;
    canvas.append(svg('line', {
      x1: from, y1: yy, x2: to, y2: yy,
      stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round',
      class: `graph__segment${abandoned ? ' is-abandoned' : ''}${s.cut ? ' is-cut' : ''}`,
    }));
    if (flagged) canvas.append(flagMark(x(s.end) + END_MARK - 4, yy, tint(base, strength(s.end))));
    if (s.branch.status === 'open' && !s.own.length && !s.origin && !s.cut) {
      canvas.append(svg('circle', { cx: x(0), cy: yy, r: 3, style: { fill: tint(base, strength(0)) } }));
    }

    // Leaving the parent branch.
    if (s.origin) {
      const y1 = y(laneOf.get(s.origin.branchId) ?? 0);
      connectors.push({ span: Math.abs(yy - y1), color, dashed: abandoned,
        d: railPath(x(s.origin.col), y1, railOf.get(s) ?? x(s.origin.col), from, yy) });
    }
  }
  canvas.append(...drawConnectors(connectors, 2.5));

  // Dots. What a step meant besides being one: opening this branch.
  const firstOf = new Map();
  for (const e of entries) if (!firstOf.has(e.branch_id)) firstOf.set(e.branch_id, e.id);
  const markOf = (e) => {
    const branch = branches.get(e.branch_id);
    if (branch && !branch.is_main && firstOf.get(branch.id) === e.id) {
      const parent = branch.parent_id ? branches.get(branch.parent_id) : null;
      return parent ? t('entry.forked', { name: branchName(parent) }) : '';
    }
    return '';
  };
  // One listener for every dot of the line, not two per dot: a board has hundreds of them.
  // What each dot opens is kept by the page (dotOpens), not by this drawing: a line drawn
  // again puts its dots in the <svg> it already had, whose listeners are these first ones.
  const opens = dotOpens;
  const opener = (ev) => opens.get(ev.target.closest?.('.graph__dot'));
  canvas.addEventListener('click', (ev) => opener(ev)?.());
  canvas.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const open = opener(ev);
    if (!open) return;
    ev.preventDefault();
    open();
  });
  for (const d of dots) {
    const branch = branches.get(d.branchId);
    if (!branch) continue;
    const e = d.entry;
    const color = tint(branch.status === 'abandoned' ? ABANDONED : branchColor(branch, project), strength(d.col));
    const cx = x(d.col);
    const cy = y(laneOf.get(branch.id) ?? 0);
    const label = `${longDate(e.date)} — ${stepTitle(e)}`;
    const dot = svg('g', {
      class: `graph__dot${e.pending ? ' is-pending' : ''}`,
      tabindex: '0', role: 'button', 'aria-label': label,
      ...branchRef(branch, project),
    },
    svg('title', { text: label }),
    // Generous touch area: an 8 px circle is impossible to hit with a finger.
    svg('circle', { cx, cy, r: 15, fill: 'transparent' }),
    svg('circle', { cx, cy, r: RADIUS, class: 'graph__disc', style: { fill: color } }));
    opens.set(dot, () => openBubble(dot, e, branch, project, markOf(e)));
    canvas.append(dot);
  }
  return canvas;
}

/** The flag a finished project's main line ends with: its last step. */
function flagMark(px, cy, color) {
  return svg('g', { class: 'graph__end', role: 'img', 'aria-label': t('graph.finished') },
    svg('title', { text: t('graph.finished') }),
    svg('path', {
      d: `M ${px} ${cy + 1} L ${px} ${cy - 11}`, fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round',
      style: { stroke: color },
    }),
    svg('path', {
      d: `M ${px} ${cy - 11} L ${px + 10} ${cy - 7.5} L ${px} ${cy - 4} Z`,
      'stroke-width': 1.5, 'stroke-linejoin': 'round', style: { fill: color, stroke: color },
    }));
}

/* ------------------------- connectors between lanes ------------------------ */

// Several branches opened from the same step used to leave it with the same
// curve, piled up into a bundle, and then down one shared vertical, a comb.
// Now each one has a rail of its own (rails(), railPath()) and turns at its
// own lane with a rounded corner; a lone branch drops from its step too.
const CORNER = 10;

const cornerFor = (x1, y1, x2, y2) =>
  Math.max(0, Math.min(CORNER, Math.abs(y2 - y1), Math.abs(x2 - x1)));

/** From the step a branch was opened at (x1, y1) to its first dot (x2, y2). */
export function forkPath(x1, y1, x2, y2) {
  if (y1 === y2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const dir = Math.sign(y2 - y1);
  const r = cornerFor(x1, y1, x2, y2);
  return `M ${x1} ${y1} L ${x1} ${y2 - dir * r} Q ${x1} ${y2} ${x1 + r} ${y2} L ${x2} ${y2}`;
}

/*
 * Many branches opened from the same step all dropped down that step's vertical, one comb: the
 * shared line hid where each one started, and a dot of another lane in that column looked like
 * where they came from. Now each branch has a rail of its own: they leave the step in a fan and go
 * down side by side, RAIL apart, never on top of each other, the one that turns off first (the
 * nearest lane) on the right, so none crosses another. They start beside the step and not under
 * it, so no rail runs through a dot of another lane in the step's column. Rails never pass the
 * first dot of their branch: with little room, they come closer together.
 */
const RAIL = 8;
const RAIL_START = RADIUS + 4;
const RAIL_JOG = 26;

/**
 * The branches that leave the same step towards the same side, each fan nearest lane first: the
 * order of their rails, right to left.
 */
function fansOf(spans, laneOf) {
  const fans = new Map();
  for (const s of spans) {
    if (!s.origin) continue;
    const parent = laneOf.get(s.origin.branchId) ?? 0;
    if (s.lane === parent) continue;
    const key = `${s.branch.fork_entry_id}|${Math.sign(s.lane - parent)}`;
    if (!fans.has(key)) fans.set(key, []);
    fans.get(key).push({ s, gap: Math.abs(s.lane - parent) });
  }
  return [...fans.values()].map((fan) => fan.sort((a, b) => a.gap - b.gap))
    .sort((a, b) => a[0].s.origin.col - b[0].s.origin.col);
}

/** How far right of its step a fan's branch `i` (of `n`) turns into its lane, at the most. */
const turnAt = (i, n) => RAIL_START + (n - 1 - i) * RAIL + CORNER + 2;

/**
 * Room for the rails: where a fan's branch has its first dot before its rail could turn, the
 * columns after the step move right, as far as that needs. A step that many branches leave
 * gets a wider gap after it.
 */
function fanRoom(model, positions) {
  for (const fan of fansOf(model.spans, model.laneOf)) {
    const c = fan[0].s.origin.col;
    const n = fan.length;
    let short = 0;
    fan.forEach(({ s }, i) => {
      if (s.own.length && s.start > c) short = Math.max(short, turnAt(i, n) - (positions[s.start] - positions[c]));
    });
    if (short > 0) for (let k = c + 1; k < positions.length; k++) positions[k] += short;
  }
}

/** The rail of every span that leaves another lane: Map(span → its x). */
function rails(spans, laneOf, x) {
  const railOf = new Map();
  for (const fan of fansOf(spans, laneOf)) {
    const x1 = x(fan[0].s.origin.col);
    const n = fan.length;
    // The furthest rail goes RAIL_START + (n - 1) gaps right of the step: each branch with steps
    // must still turn before its first dot.
    let gap = RAIL;
    let start = RAIL_START;
    fan.forEach(({ s }, i) => {
      if (!s.own.length) return;
      const room = x(s.start) - x1 - CORNER - 2;
      const k = n - 1 - i;
      start = Math.min(start, room - k * gap);
      if (k && room - RAIL_START < k * gap) gap = Math.max(0, (room - RAIL_START) / k);
    });
    start = Math.max(0, Math.min(RAIL_START, start));
    fan.forEach(({ s }, i) => railOf.set(s, x1 + start + (n - 1 - i) * gap));
  }
  return railOf;
}

/**
 * From the step a branch was opened at (x1, y1), out to its rail (`rail`), down it and round a
 * corner to its first dot (x2, y2). On the step's own vertical, it is forkPath.
 */
export function railPath(x1, y1, rail, x2, y2) {
  if (y1 === y2 || rail === x1) return forkPath(x1, y1, x2, y2);
  const dir = Math.sign(y2 - y1);
  const jog = Math.max(4, Math.min(RAIL_JOG, Math.abs(y2 - y1) - CORNER - 2));
  const yj = y1 + dir * jog;
  const r = cornerFor(rail, yj, x2, y2);
  return `M ${x1} ${y1} C ${x1} ${y1 + dir * jog * 0.6} ${rail} ${yj - dir * jog * 0.5} ${rail} ${yj}`
    + ` L ${rail} ${y2 - dir * r} Q ${rail} ${y2} ${rail + r} ${y2} L ${x2} ${y2}`;
}

/**
 * The connectors, longest first so the short ones stay on top: where two
 * still meet (a branch and one opened from it), the one that turns off next
 * shows. Each one goes over a band of the background colour, which
 * leaves a gap where it crosses another lane, so it reads as passing over
 * it and not as joining it. A `dashed` one is an abandoned branch's.
 */
export function drawConnectors(connectors, width) {
  const sorted = [...connectors].sort((a, b) => b.span - a.span);
  // All the bands first and then all the lines: the bands cut the lanes they
  // cross, but not the other connectors, or the rails side by side would cut
  // each other.
  return [
    ...sorted.map(({ d }) => svg('path', {
      d, fill: 'none', stroke: 'var(--kit-panel)', 'stroke-width': width + 4, class: 'graph__halo',
    })),
    ...sorted.map(({ d, color, dashed }) => svg('path', {
      d, fill: 'none', stroke: color, 'stroke-width': width,
      'stroke-linecap': 'round', class: `graph__connector${dashed ? ' is-abandoned' : ''}`,
    })),
  ];
}
