/** Small utilities: DOM, rows, storage and notices (the suite's, from the web kit). */
import { el, svg, clear } from '../suite/dom.js';
import { field as kitField, blank } from '../suite/ui.js';
import { keepSwipe } from '../suite/swipe.js';
import { t } from '../suite/i18n.js';
import { KIT_COLOR_NAMES } from '../suite/palette.js';

/*
 * The DOM is the kit's (suite/dom.js): `el(tag, props, ...children)` with the text as `text`
 * (never innerHTML with user data), `svg()` the same for SVG elements, `style` as an object, and
 * `clear` to empty a node.
 */
export { el, svg, clear };

/**
 * In a view's place while it has nothing to show: «Loading…», or, without signal, that it is not on
 * this device (a view never opened here, a first search), where it said «Loading…» for good.
 */
export const loadingOr = (offline) => (offline
  ? shortBlank({ iconName: 'wifi-off', text: t('offline.notKept') })
  : blank({ page: true, loading: true }));

/**
 * A view with nothing in it that has a reason of its own (a filter, a search, no signal): the kit's
 * blank (rule 14 of its web-kit.md) with its short sentence, nearer the top than an empty board.
 */
export function shortBlank(options) {
  const node = blank({ page: true, ...options });
  node.classList.add('empty--short');
  return node;
}

/* ---------------------------------- rows ---------------------------------- */

/**
 * A row of one of Next's lists (an entry of the history, a finished branch, a project's head on
 * the board, the overview's, what the search found): a finger across it does nothing, as on every
 * row with nothing to do (the kit's keepSwipe, docs/web-kit.md rule 6), and in Cronum Work it
 * doesn't take the person to the module beside. Never the line or anything in it, nor the chips:
 * they slide sideways themselves, and the row's `touch-action: pan-y` would take that away.
 * Returns the row.
 */
export function stillRow(row) {
  keepSwipe(row);
  return row;
}

/* --------------------------------- fields --------------------------------- */

/**
 * A field with its label on top: the kit's, in Next's look (`field`, a `small.field__hint`). The
 * label is tied with `for`, never wrapping the control (with a date input that opens the calendar
 * and closes it in the same gesture); over a group it is a span.
 */
/**
 * A view's two ways of looking at it, its lines and its summary (the overview's and a project's):
 * the kit's tabs (`.kit-tabs`, `.kit-tab` with `aria-current`, as /admin has them), links to their
 * routes, under the view's head. → the nav.
 */
export function viewTabs(tabs) {
  return el('nav', { class: 'kit-tabs view-tabs', 'aria-label': t('tabs.label') },
    ...tabs.map(({ label, href, current }) => el('a', {
      class: 'kit-tab', href, text: label, 'aria-current': current ? 'page' : null,
    })));
}

/**
 * A field with its label above it: the kit's, with the hint in a `small` under it; over a group
 * (a palette) its label is the kit's span.
 */
export function field(label, control, hint) {
  return kitField(label, control, hint, { hintTag: 'small', groupLabel: true });
}

/**
 * A textarea that grows with what is typed. On the phone, a fixed three-line
 * box forces scrolling inside it to re-read what was written.
 */
export function textArea(props = {}) {
  const area = el('textarea', { rows: '2', ...props });
  const fit = () => {
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight + 2, 320)}px`;
  };
  area.addEventListener('input', fit);
  requestAnimationFrame(fit);
  return area;
}

/* -------------------------------- storage --------------------------------- */

/** Browser preferences: stored.js, which imports nothing (state.js and fresh.js need them without the rest). */
export { readStored, writeStored, removeStored } from './stored.js';

/* --------------------------------- notices -------------------------------- */

/** A notice for a few seconds, the suite's own (web kit): with an action such as Undo. */
export { toast } from '../suite/ui.js';

/* --------------------------------- colour --------------------------------- */

/**
 * The kit's colours Next doesn't offer: green, which says a branch is moving (--fresh), would be
 * read as a state.
 */
export const LEFT_OUT = ['green'];

/**
 * The colours of projects and branches, by name (--hue-<name> in styles.css, the kit's
 * --kit-color-<name>, one value per theme): the kit's palette, the same as in every module, but
 * green, and magenta, Next's own from before the kit's, still valid and shown as it is. Same list
 * as PROJECT_COLORS in server/store.js.
 */
export const PROJECT_COLORS = [...KIT_COLOR_NAMES.filter((name) => !LEFT_OUT.includes(name)), 'magenta'];

/** A colour's name as the theme paints it. */
export const hue = (name) => `var(--hue-${name})`;

/*
 * What a project without a colour of its own takes, from its id, and its other branches: the eight
 * of before the kit's palette, in the same order, so no line changes colour. Steps of 3 through 8
 * colours visit them all and keep neighbours apart: cyan, plum, olive, blue, magenta, slate,
 * violet, brown.
 */
const CYCLE = ['cyan', 'blue', 'violet', 'plum', 'magenta', 'brown', 'olive', 'slate'];
const STRIDE = 3;
const colorAt = (i) => CYCLE[((i % CYCLE.length) + CYCLE.length) % CYCLE.length];

/** A project's name with its emoji in front, if it has one: "🍳 Recipe book". */
export const projectTitle = (project) => (project.icon ? `${project.icon} ${project.name}` : project.name);

/**
 * A project's colour: the one chosen for it or, if none, one from its id, so
 * that projects don't all start out the same. It is the colour of its main line.
 */
export function projectColor(project) {
  if (PROJECT_COLORS.includes(project?.color)) return project.color;
  // A project made offline has a provisional id (offline.js) until the server gives it its own.
  const id = Number(project?.id);
  return colorAt(((Number.isInteger(id) ? id : 1) - 1) * STRIDE);
}

/**
 * Colour of each branch. The main one takes the project's; the rest, the
 * others in the order they were opened, so a branch has the same colour on
 * the board, in the project view and in the overview.
 */
export function branchColor(branch, project) {
  const color = projectColor(project);
  if (!branch || branch.is_main) return hue(color);
  // A colour of the kit's that the eight don't have (teal, pink…) takes the others from the id,
  // as a project without one does: none of them is its own.
  const at = CYCLE.indexOf(color);
  const id = Number(project?.id);
  const own = at >= 0 ? at : ((Number.isInteger(id) ? id : 1) - 1) * STRIDE;
  const secondary = project.branches.filter((b) => !b.is_main);
  const i = secondary.findIndex((b) => b.id === branch.id);
  return hue(colorAt(own + STRIDE * ((i < 0 ? branch.id : i) + 1)));
}
