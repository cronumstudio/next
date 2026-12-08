/**
 * The sidebar: the overview, then every open project, loose under «Projects» or in the person's
 * groups ("Work", "Home"…), drawn with the kit's pieces as every module of Cronum Work
 * draws its collections (suite-core docs/web-kit.md «Same in every module»): `navItem` for each
 * project (its colour, or its emoji, and how many paths it has open), `navSection` for the loose
 * ones, `navGroup` for a group, whose chevron folds it and whose name opens its menu, where a new
 * project in it is too. A project is a collection, as a notebook is: a new one, or a new group, is
 * made at the sidebar's foot (main.js `foot`); a step, the item, with the floating +.
 *
 * Projects and groups are arranged by dragging, with the kit's pointer (drag.js), as in Notes and
 * Tasks: a project into a group, out of them or in order among the others; a group among the
 * others by its head. Everything can be done from a menu too: the project's «…» › Group…, and the
 * group's Move up / Move down. Where someone keeps a project is theirs (server/groups.js), also for
 * projects shared with them, so any project they see can be moved.
 */
import { state, refreshNav, notify } from './state.js';
import { API, errorMessage } from './api.js';
import { place } from './place.js';
import { sameId } from './changes.js';
import { t, compareText, currentLanguage } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { navItem, navSection, navGroup } from '../suite/shell.js';
import { redrawInPlace, makeDraggable, orderAfterDrop } from '../suite/drag.js';
import { menu, formDialog, openDialog, deleteDialog } from '../suite/ui.js';
import { projectMenuItems } from './project.js';
import { el, clear, field, toast, projectColor, PROJECT_COLORS, LEFT_OUT, hue } from './util.js';
import { colorPicker } from '../suite/pickers.js';
import { suggestedColor } from '../suite/palette.js';
import { invitationsBlock, offline } from './sharing.js';

/* ---------------------------------- order --------------------------------- */

/** As the person put them (`position`), then by name: a project never placed sits by its name. */
export function byPlace(a, b) {
  const pa = a.position ?? Infinity;
  const pb = b.position ?? Infinity;
  if (pa !== pb) return pa < pb ? -1 : 1;
  return compareText(a.name, b.name) || a.id - b.id;
}

const groups = () => state.nav?.groups || [];
const groupOf = (id) => groups().find((g) => sameId(g.id, id)) || null;
/** The group a project is kept in, if it still exists. */
const placeOf = (p) => (groupOf(p.group_id) ? p.group_id : null);

/** The projects of a group (or the loose ones, `null`), in the sidebar's order. */
export function projectsIn(groupId) {
  return (state.nav?.projects || []).filter((p) => sameId(placeOf(p), groupId) || (groupId == null && placeOf(p) == null))
    .sort(byPlace);
}

/* --------------------------------- drawing -------------------------------- */

/** The groups folded on this device: a convenience of each screen, kept in its browser. */
const FOLDED_KEY = 'next.groups.folded';

function foldedGroups() {
  try {
    const ids = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

function setFolded(id, folded) {
  const ids = foldedGroups();
  if (folded) ids.add(id);
  else ids.delete(id);
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify([...ids]));
  } catch { /* private window: it opens unfolded next time */ }
}

/** A group's colour, as the kit's group takes it; none is the plain look. */
const tint = (name) => (PROJECT_COLORS.includes(name) ? `var(--hue-${name})` : null);

/**
 * The project as the views have it, whole (its role, its public page), for its menu: the one open,
 * or the board's; else asked for. → the project, or null.
 */
async function wholeProject(p) {
  if (sameId(state.project?.id, p.id) && !state.project.notFound) return state.project;
  const board = Array.isArray(state.board) ? state.board.find((x) => sameId(x.id, p.id)) : null;
  if (board) return board;
  try { return await API.project(p.id, 1); } catch (err) { toast(errorMessage(err), { error: true }); return null; }
}

/**
 * A project's entry, the kit's (navItem): a link to its lines, in its colour or with its emoji,
 * as wide as a view's icon, the kit's shared mark (whose it is, in its words), and how many paths
 * it has open. Paused, it is dimmed, as on the board. Picked up to arrange it (data-project); in
 * Cronum Work another window's things dropped on it link with it (`ref`, as cards.js names it). A
 * right-click or a long press opens its «…» (project.js projectMenuItems); a long press that picked
 * it up is a drag (initSidebarDrag), and let go where it was, the menu too.
 */
function projectItem(p) {
  const { route } = state;
  const item = navItem({
    label: p.name,
    // Paused, said to a pointer too.
    title: p.status === 'paused' ? `${p.name} · ${t('status.paused')}` : p.name,
    ...(p.icon ? { emoji: p.icon } : { color: `var(--hue-${projectColor(p)})` }),
    count: p.open_paths || null,
    href: `#/p/${p.id}`,
    current: route.view === 'project' && sameId(route.id, p.id),
    shared: p.shared_with_me ? (p.owner_name ? { owner: p.owner_name } : true) : null,
    // Paused, dimmed as on the board (styles.css, by this mark: the kit's entry keeps its own look).
    data: { project: p.id, ref: `next:project:${p.id}`, title: p.name, paused: p.status === 'paused' ? '' : null },
    onMenu: async (at, node) => {
      const whole = await wholeProject(p);
      if (whole && node.isConnected) menu(node, projectMenuItems(whole), { at });
    },
  });
  return item;
}

/** A group with its projects, the kit's (navGroup); folded, it says how many it holds. */
function groupBlock(group, projects, actions) {
  const { route } = state;
  return navGroup({
    name: group.name,
    color: tint(group.color),
    count: projects.length || null,
    open: !foldedGroups().has(group.id),
    // The project open stays in sight: its group shows it even if it was folded.
    keep: route.view === 'project' && projects.some((p) => sameId(p.id, route.id)),
    onToggle: (open) => setFolded(group.id, !open),
    onName: (event, anchor) => groupMenu(anchor, group, actions),
    empty: t('groups.empty'),
    children: projects.map(projectItem),
    data: { group: group.id },
    headData: { groupDrop: group.id },
    bodyData: { projectsOf: group.id },
  });
}

/** What the sidebar was last drawn from: drawn again only when one of these changed. */
let drawnFrom = null;

/**
 * The sidebar in `shell.nav`, drawn again in place (the kit's redrawInPlace keeps it scrolled where
 * it was, and waits while something is carried). `actions.newProject({ groupId })` is main.js's.
 */
export function renderNav(shell, actions) {
  const { view, id } = state.route;
  // The invitations and whether there is a signal too: their cards are first in it, greyed out without one.
  const from = { nav: state.nav, view, id, lang: currentLanguage(), invitations: state.invitations, offline: offline() };
  if (drawnFrom && drawnFrom.shell === shell && Object.keys(from).every((k) => drawnFrom[k] === from[k])) return;
  drawnFrom = { ...from, shell };
  redrawInPlace(shell.nav, () => drawNav(shell.nav, actions));
  // On a phone the sidebar is a closed drawer: its ☰ says an invitation waits there.
  shell.setMark?.((state.invitations || []).length);
}

/** Drawn again on the next renderNav, whatever changed (a group folded elsewhere, a language). */
export const navStale = () => { drawnFrom = null; };

function drawNav(nav, actions) {
  clear(nav);
  const { view } = state.route;
  // Invitations go first, before the views: a project offered shows only once it is answered.
  const invites = invitationsBlock();
  if (invites) nav.append(invites);
  // Its count, as every module counts its views: the projects it shows.
  nav.append(navItem({
    label: t('nav.overview'), iconName: 'grid', href: '#/', current: view === 'board' || view === 'overview',
    count: state.nav?.projects?.length || null,
  }));
  if (!state.nav) return;
  nav.append(
    navSection(t('nav.projects')),
    // Where each project is kept, by group ('' none): where one is dropped (dragProjects).
    el('div', { class: 'nav-projects', 'data-projects-of': '' }, projectsIn(null).map(projectItem)),
    ...groups().map((g) => groupBlock(g, projectsIn(g.id), actions)));
}

/* ---------------------------------- groups -------------------------------- */

const failed = (err) => toast(errorMessage(err), { error: true });

/**
 * What a group's name offers, in the order of every module's «…»: edit it, a project in it (its
 * one way: the group has no + of its own), its place among the others, and deleting it last.
 */
function groupMenu(anchor, group, actions) {
  const all = groups();
  const at = all.findIndex((g) => g.id === group.id);
  menu(anchor, [
    { label: t('kit.group.edit'), iconName: 'edit', onClick: () => groupDialog(group) },
    { label: t('groups.newProjectIn', { name: group.name }), iconName: 'plus', onClick: () => actions.newProject({ groupId: group.id }) },
    at > 0 ? { label: t('kit.moveUp'), iconName: 'sort', onClick: () => moveGroup(group, -1) } : null,
    at < all.length - 1 ? { label: t('kit.moveDown'), iconName: 'sort', onClick: () => moveGroup(group, 1) } : null,
    'separator',
    { label: t('kit.group.delete'), iconName: 'trash', danger: true, onClick: () => removeGroup(group) },
  ]);
}

/**
 * The colours a group may take: the projects' (the kit's palette, util.js), and none (the kit's
 * plain group). One from before is kept, offered first. → { node, value() }.
 */
function colorChoice(chosen) {
  return colorPicker({
    value: PROJECT_COLORS.includes(chosen) ? chosen : null,
    as: 'name', except: LEFT_OUT, label: t('groups.color'),
    paint: hue, nameOf: (name) => t(`colors.${name}`),
    none: { label: t('groups.noColor'), swatch: 'var(--kit-muted)' },
  });
}

/** A new group (`group` null) or the one given, renamed or painted. → the group, or null. */
export function groupDialog(group = null) {
  return new Promise((resolve) => {
    let result = null;
    const name = el('input', { type: 'text', class: 'kit-input', maxlength: '120', autocomplete: 'off' });
    name.value = group?.name || '';
    // A new one takes the next colour along, so that they don't all start alike.
    const color = colorChoice(group ? group.color : suggestedColor(groups().map((g) => g.color), { as: 'name', except: LEFT_OUT }));
    formDialog({
      title: group ? t('kit.group.edit') : t('kit.group.new'),
      parent: place.root,
      errorText: errorMessage,
      content: el('div', { class: 'stack' },
        group ? null : el('p', { class: 'kit-hint', text: t('groups.hint') }),
        field(t('fields.name'), name),
        field(t('groups.color'), color.node)),
      actions: [{ label: t('kit.cancel') }, { label: group ? t('kit.save') : t('groups.create'), primary: true, submit: true }],
      async onSubmit() {
        const body = { name: name.value, color: color.value() };
        result = group ? await API.updateGroup(group.id, body) : await API.createGroup(body);
        await refreshNav();
      },
      onClose: () => resolve(result),
    });
    setTimeout(() => name.focus(), 50);
  });
}

async function removeGroup(group) {
  const yes = await deleteDialog(group.name, { text: t('groups.deleteText'), parent: place.root });
  if (!yes) return;
  try {
    await API.deleteGroup(group.id);
    toast(t('groups.deleted', { name: group.name }));
  } catch (err) {
    failed(err);
  }
  await refreshNav();
}

/** One place up (-1) or down (1) among the person's groups. */
function moveGroup(group, step) {
  const ids = groups().map((g) => g.id);
  const from = ids.indexOf(group.id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return;
  [ids[from], ids[to]] = [ids[to], ids[from]];
  orderGroups(ids);
}

/** The groups in this order, on screen at once and then as the server has them. */
async function orderGroups(ids) {
  if (state.nav) {
    const by = new Map(state.nav.groups.map((g) => [g.id, g]));
    state.nav = { ...state.nav, groups: ids.map((id, i) => ({ ...by.get(id), position: i })).filter((g) => g.id != null) };
    notify();
  }
  try {
    await API.orderGroups(ids);
  } catch (err) {
    failed(err);
  }
  await refreshNav();
}

/* ------------------------------ a project's place ------------------------------ */

/**
 * Where the person keeps `project`: a group (`groupId`) or none, and, dragged among others, the
 * order of that place (`order`, every project there). On screen at once, then as the server has it.
 */
export async function placeProject(project, { groupId = null, order = null } = {}) {
  if (state.nav) {
    const positions = new Map((order || []).map((id, i) => [id, i]));
    state.nav = {
      ...state.nav,
      projects: state.nav.projects.map((p) => {
        if (sameId(p.id, project.id)) return { ...p, group_id: groupId, position: positions.get(p.id) ?? null };
        return positions.has(p.id) ? { ...p, position: positions.get(p.id) } : p;
      }),
    };
    notify();
  }
  try {
    await API.placeProject(project.id, { group_id: groupId, order });
  } catch (err) {
    failed(err);
  }
  await refreshNav();
}

/** The group the person keeps `project` in, chosen from a list; a new group can be made from here. */
export function groupPickDialog(project) {
  const current = state.nav?.projects.find((p) => sameId(p.id, project.id));
  const now = current ? placeOf(current) : null;
  const row = (label, picture, groupId) => el('button', {
    type: 'button', class: 'kit-list__row group-pick', 'aria-current': sameId(now, groupId) || (now == null && groupId == null) ? 'true' : null,
    onClick: () => {
      close();
      if (!sameId(now, groupId) && !(now == null && groupId == null)) {
        placeProject(project, { groupId }).then(() => toast(groupId == null
          ? t('groups.movedOut', { name: project.name })
          : t('groups.movedTo', { name: project.name, group: groupOf(groupId)?.name || '' })));
      }
    },
  }, picture, el('span', { class: 'kit-list__text', text: label }),
  sameId(now, groupId) || (now == null && groupId == null) ? icon('check') : null);
  const { close } = openDialog({
    title: t('groups.chooseFor', { name: project.name }),
    parent: place.root,
    content: el('div', { class: 'kit-list' },
      row(t('kit.group.none'), icon('minus'), null),
      ...groups().map((g) => row(g.name, el('span', { class: 'color-dot', style: { background: tint(g.color) || 'var(--kit-muted)' } }), g.id)),
      el('button', {
        type: 'button', class: 'kit-list__row group-pick',
        onClick: async () => {
          close();
          const made = await groupDialog();
          if (made) await placeProject(project, { groupId: made.id });
        },
      }, icon('plus'), el('span', { class: 'kit-list__text', text: t('kit.group.new') }))),
  });
}

/* --------------------------------- dragging -------------------------------- */

const projectOf = (node) => state.nav?.projects.find((p) => String(p.id) === node?.dataset.project) || null;

/** The rows a place drops a project among: a group's (its head, or one of its rows) or the loose ones. */
const boxOf = (target) => (target.dataset.groupDrop !== undefined
  ? target.closest('.kit-nav-group')?.querySelector('[data-projects-of]')
  : target.parentElement);

/** A project, into a group or out of them, and in order among the others there. */
function dragProjects(nav) {
  function plan(node, target, zone) {
    const p = projectOf(node);
    if (!p) return null;
    const box = boxOf(target);
    if (!box?.matches('[data-projects-of]')) return null;
    const group = box.dataset.projectsOf ? groupOf(box.dataset.projectsOf) : null;
    const groupId = group?.id ?? null;
    const moves = !sameId(groupId, placeOf(p)) && !(groupId == null && placeOf(p) == null);
    const into = group ? t('sidebar.toGroup', { name: group.name }) : t('sidebar.out');
    if (zone === 'whole') {
      return moves
        ? { verdict: { ok: true, text: into }, groupId }
        : { verdict: { ok: false, text: group ? t('sidebar.groupHere', { name: group.name }) : t('sidebar.alreadyOut') } };
    }
    const there = projectOf(target);
    if (!there) return null;
    const ids = [...box.querySelectorAll(':scope > [data-project]')].map((n) => Number(n.dataset.project));
    const order = orderAfterDrop(ids.includes(p.id) ? ids : [...ids, p.id], p.id, there.id, zone);
    if (!order) return { verdict: { ok: false, text: t('sidebar.unchanged') } };
    const where = t(zone === 'before' ? 'kit.dropBefore' : 'kit.dropAfter', { name: there.name });
    return { verdict: { ok: true, text: where, detail: moves ? into : '' }, groupId, order };
  }

  return makeDraggable(nav, {
    items: '[data-projects-of] > [data-project]',
    targets: '[data-projects-of] > [data-project], [data-group-drop]',
    zones: (target) => (target.dataset.project ? 'between' : 'whole'),
    label: (node) => projectOf(node)?.name || '',
    check: (node, target, { zone }) => plan(node, target, zone)?.verdict || null,
    onDrop: (node, target, { zone }) => {
      const move = plan(node, target, zone);
      if (!move?.verdict.ok) return;
      const box = boxOf(target);
      if (zone === 'before') target.before(node);
      else if (zone === 'after') target.after(node);
      else box.append(node);
      box.querySelector('.kit-nav-group__empty')?.remove();
      placeProject(projectOf(node), { groupId: move.groupId, order: move.order });
    },
  });
}

/** A group, by its head, among the others. */
function dragGroups(nav) {
  const ids = () => [...nav.querySelectorAll('.kit-nav-group[data-group]')].map((node) => Number(node.dataset.group));
  function plan(node, target, zone) {
    const order = orderAfterDrop(ids(), Number(node.dataset.group), Number(target.dataset.group), zone);
    if (!order) return { verdict: { ok: false, text: t('sidebar.unchanged') } };
    const where = t(zone === 'before' ? 'kit.dropBefore' : 'kit.dropAfter', { name: groupOf(target.dataset.group)?.name || '' });
    return { verdict: { ok: true, text: where }, order };
  }
  return makeDraggable(nav, {
    items: '.kit-nav-group[data-group]',
    // By its head: its projects are picked up on their own.
    skip: '.kit-nav-group__body',
    targets: '.kit-nav-group[data-group]',
    zones: 'between',
    label: (node) => groupOf(node.dataset.group)?.name || '',
    check: (node, target, { zone }) => plan(node, target, zone)?.verdict || null,
    onDrop: (node, target, { zone }) => {
      const move = plan(node, target, zone);
      if (!move?.verdict.ok) return;
      if (zone === 'before') target.before(node);
      else target.after(node);
      orderGroups(move.order);
    },
  });
}

/** Both drags on the sidebar, once per frame: its rows are found when the pointer goes down, however often it is drawn. */
export function initSidebarDrag(nav) {
  const drags = [dragProjects(nav), dragGroups(nav)];
  return { destroy: () => drags.forEach((drag) => drag.destroy()) };
}
