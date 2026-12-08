/**
 * Project view, with the overview's two tabs: its lines (the line alone, as the board draws it,
 * and the finished branches) and its summary (the overview's figures, stuck paths and timeline,
 * for it alone, over its history, most recent first). Both start with its latest entries and every
 * one of the period the summary shows (state.js PROJECT_ENTRIES); the line brings the earlier ones
 * when slid back to them, the history with «See earlier steps». Its «…» is where the status is
 * changed (paused, resumed, finished), the project renamed, put in a group, shared and deleted;
 * entries are corrected from the history. A project shared with the person shows whose it is;
 * one shared only to follow is read, nothing is changed from here but where they keep it.
 */
import { API, errorMessage } from './api.js';
import { state, reload, isComplete, loadWholeProject } from './state.js';
import { isTemp } from './changes.js';
import { groupPickDialog } from './sidebar.js';
import { summaryBlocks, rangeBar, timelineWidth } from './overview.js';
import { writes, sent } from './offline.js';
import {
  stepCard, branchCard, entryDialog, projectDialog, readOnlyIn, ownsIt, linkedRow, dropLinks,
} from './dialogs.js';
import { openShare, publicDialog } from './sharing.js';
import { drawGraph, branchName, stepRef } from './graph.js';
import { place } from './place.js';
import { t } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { deleteDialog, moreButton, blank } from '../suite/ui.js';
import { timeAgo, shortDate, dayName, timeOf, dayKey } from './dates.js';
import {
  el, branchColor, toast, stillRow, viewTabs, loadingOr,
} from './util.js';

/**
 * The project's status, changed from its «…» (as a row of buttons it read as a filter of steps):
 * pausing an active one, resuming a paused one, reopening a closed one, and finishing it. Closing
 * is its owner's (a plan with retention deletes it in time): whoever edits pauses it, or brings it
 * back when it is closed.
 */
function statusItems(p) {
  if (readOnlyIn(p)) return [];
  const set = (status) => async () => {
    try {
      if (!await sent(writes.updateProject(p.id, { status }))) return;
      toast(t('detail.statusChanged', { status: t(`status.${status}`) }));
      await reload();
    } catch (err) { toast(errorMessage(err), { error: true }); }
  };
  return [
    p.status === 'active' ? { label: t('detail.pause'), iconName: 'clock', onClick: set('paused') } : null,
    p.status === 'paused' ? { label: t('detail.resume'), iconName: 'refresh', onClick: set('active') } : null,
    p.status === 'closed' ? { label: t('detail.reopen'), iconName: 'restore', onClick: set('active') } : null,
    p.status !== 'closed' && ownsIt(p) ? { label: t('detail.finish'), iconName: 'check', onClick: set('closed') } : null,
  ];
}

/**
 * Steps taken, as its line and the board count them: the entry a branch opens with, carrying only
 * its pending step, is none. From the server, because the board only gets the latest entries.
 */
const stepsOf = (p) => p.steps_count ?? p.entries_count;

async function deleteProject(p) {
  // Next has no trash: the project goes for good with its steps, so it asks first, as every module,
  // naming as many as its line says it has (counting its entries, it said more).
  const yes = await deleteDialog(p.name, {
    text: `${t('detail.deleteText', { n: stepsOf(p) })} ${t('kit.cantUndo')}`,
    parent: place.root,
  });
  if (!yes) return;
  try {
    if (await sent(writes.deleteProject(p.id))) toast(t('detail.deleted', { name: p.name }));
    place.hash = '#/';
  } catch (err) { toast(errorMessage(err), { error: true }); }
}

/**
 * Branches that no longer ask for a step, done or abandoned, all in one place: a branch closed
 * without steps has no chip on the line. Each one opens its panel, where it can be reopened; a
 * finger across one does nothing (stillRow).
 */
function finishedBranches(p) {
  const finished = p.branches.filter((b) => !b.is_main && b.status !== 'open');
  if (!finished.length) return null;
  return el('div', { class: 'closed-branches' }, ...finished.map((b) => {
    const status = b.status === 'abandoned' ? 'abandoned' : 'done';
    return stillRow(el('button', {
      type: 'button', class: `closed-branch is-${status}`, onClick: () => branchCard({ project: p, branch: b }),
    },
    el('span', { class: 'color-dot', style: { background: status === 'abandoned' ? 'var(--kit-muted)' : branchColor(b, p) } }),
    el('strong', { text: branchName(b) }),
    ` · ${t(`chip.${status}`)}`));
  }));
}

/**
 * Under a history that has only the latest entries (state.js PROJECT_ENTRIES): the earlier ones,
 * on asking. Without signal it stays, and says so as every read does.
 */
function earlierSteps(p) {
  if (isComplete(p)) return null;
  const button = el('button', {
    type: 'button', class: 'kit-btn kit-btn--quiet history__more', text: t('detail.earlier'),
    onClick: async () => {
      button.disabled = true;
      try { await loadWholeProject(); } catch (err) { toast(errorMessage(err), { error: true }); }
      if (button.isConnected) button.disabled = false;
    },
  });
  return button;
}

/** History grouped by day, the latest first; a finger across an entry does nothing (stillRow). */
function history(p) {
  if (!p.entries.length) return el('p', { class: 'kit-hint', text: t('detail.noSteps') });
  const readOnly = readOnlyIn(p);
  const branches = new Map(p.branches.map((b) => [b.id, b]));
  const firstOf = new Map();
  for (const e of p.entries) if (!firstOf.has(e.branch_id)) firstOf.set(e.branch_id, e.id);
  const severalBranches = p.branches.length > 1;

  const days = new Map();
  for (const e of [...p.entries].reverse()) {
    const key = dayKey(e.date);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(e);
  }

  return el('div', {}, ...[...days.values()].map((entries) => el('div', { class: 'day' },
    el('h3', { class: 'day__title', text: dayName(entries[0].date) }),
    ...entries.map((e) => {
      const branch = branches.get(e.branch_id);
      let mark = '';
      if (branch && !branch.is_main && firstOf.get(branch.id) === e.id && branch.parent_id) {
        const parent = branches.get(branch.parent_id);
        if (parent) mark = t('entry.forked', { name: branchName(parent) });
      }
      // A div acting as a button rather than a <button>: the foldable detail
      // goes inside, and a <details> inside a button doesn't unfold.
      const edit = () => entryDialog(p, e);
      // Shared to follow only: read, not corrected.
      if (readOnly) {
        return stillRow(el('div', { class: 'entry is-read', style: { '--branch-color': branchColor(branch, p) }, ...stepRef(e) },
          el('span', { class: 'color-dot', style: { background: branchColor(branch, p) } }),
          entryBody(e, { branch, severalBranches, mark })));
      }
      return stillRow(el('div', {
        // Made or changed on this device and not sent yet: it looks so until the server has it.
        class: `entry${e.pending ? ' is-pending' : ''}`, role: 'button', tabindex: '0',
        style: { '--branch-color': branchColor(branch, p) },
        // The step it proposed, as Cronum Work's links name it: another window drops things on it.
        ...stepRef(e),
        onClick: edit,
        onKeydown: (ev) => {
          if (ev.target !== ev.currentTarget) return;
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); edit(); }
        },
      },
      el('span', { class: 'color-dot', style: { background: branchColor(branch, p) } }),
      entryBody(e, { branch, severalBranches, mark })));
    }))));
}

/** What an entry of the history says: when, on which branch, what was done and what came next. */
function entryBody(e, { branch, severalBranches, mark }) {
  return el('div', { class: 'entry__body' },
    el('div', { class: 'entry__header' },
      el('span', { text: timeOf(e.date) }),
      severalBranches && branch ? el('span', { class: 'entry__branch', text: branchName(branch) }) : null,
      mark ? el('span', { class: 'entry__mark', text: mark }) : null),
    e.done_title ? el('p', { class: 'entry__title', text: e.done_title }) : null,
    e.done ? el('p', { class: 'entry__done', text: e.done }) : null,
    e.next ? el('p', { class: 'entry__next', text: e.next }) : null,
    e.next_summary ? el('p', { class: 'entry__summary', text: e.next_summary }) : null,
    // The detail, folded: the history is read by the titles, and only the
    // detail of the step of interest is opened.
    e.next_detail ? el('details', {
      class: 'entry__detail', onClick: (ev) => ev.stopPropagation(),
    }, el('summary', { text: t('entry.detail') }), el('p', { text: e.next_detail })) : null);
}

/**
 * The view's «…», in the order of every module: Edit, its group, its status, Share, the public page
 * (ticked while it is on), and Delete apart, last. By what the person may do: its owner, all;
 * edit, no renaming (name, colour and icon are the owner's), no finishing, no public page and no
 * deleting; view, only its group (theirs to choose) and who has it, which is also how they leave it.
 */
function headMenu(p) {
  return moreButton(() => projectMenuItems(p));
}

/** A project's «…» (headMenu), the same from its sidebar entry with a right-click or a long press. */
export function projectMenuItems(p) {
  const own = ownsIt(p);
  return [
    own ? { label: t('project.editTitle'), iconName: 'edit', onClick: () => projectDialog(p) } : null,
    // A project made here and not sent yet has no place on the server to keep.
    isTemp(p.id) ? null : { label: t('groups.choose'), iconName: 'folder', onClick: () => groupPickDialog(p) },
    ...statusItems(p),
    { label: t(own ? 'kit.share.action' : 'kit.share.people'), iconName: 'users', onClick: () => openShare(p) },
    own ? { label: t('kit.public.action'), iconName: 'globe', current: Boolean(p.public_url), onClick: () => publicDialog(p) } : null,
    'separator',
    own ? { label: t('detail.delete'), iconName: 'trash', danger: true, onClick: () => deleteProject(p) } : null,
  ];
}

/**
 * What the project is linked with in the other modules of Cronum Work (a project of Projects, a
 * note), under its head: the kit's Linked row, for its owner and whoever accepted it. One per
 * project, kept while it is the one shown: the view is drawn again with every notice on it, and
 * the row reads its links only when they change. A project made here and not sent yet has none.
 */
let headLinks = null;
function projectLinks(p) {
  if (isTemp(p.id)) return null;
  // Whoever only follows it can't link anything: an empty row would be a label alone.
  const onlyWith = readOnlyIn(p);
  if (headLinks?.id !== p.id || headLinks.onlyWith !== onlyWith) {
    dropLinks(headLinks?.row);
    headLinks = { id: p.id, onlyWith, row: linkedRow(`next:project:${p.id}`, { title: p.name, onlyWith }) };
  }
  headLinks.row.setTitle(p.name);
  return headLinks.row.element;
}

/** The project's two tabs, under its head: its lines and its summary. */
const projectTabs = (p, current) => viewTabs([
  { label: t('tabs.lines'), href: `#/p/${p.id}`, current: current === 'lines' },
  { label: t('tabs.summary'), href: `#/p/${p.id}/summary`, current: current === 'summary' },
]);

/**
 * `head`: the kit's view head (shell.head): the way back to the overview, the project's name and
 * its «…», with ☰ where it goes. Under it, its two tabs.
 */
export function renderProject(main, head = null) {
  const p = state.project;
  const tab = state.route.tab === 'summary' ? 'summary' : 'lines';
  const back = el('a', { class: 'kit-icon-btn', href: '#/', 'aria-label': t('kit.back'), title: t('kit.back') }, icon('back'));
  // Its emoji loose before its name, as every module's; its tabs, and the
  // summary's period, in the head, in sight while the view scrolls.
  const top = (title, actions = [], { icon: mark = null, below = null } = {}) => head?.({ title, lead: back, icon: mark, actions, below }).element;

  if (!p) {
    main.replaceChildren(el('section', { class: 'project-view' },
      top(''),
      loadingOr(state.offline)));
    return;
  }
  if (p.notFound) {
    main.replaceChildren(el('section', { class: 'project-view' },
      top(''),
      blank({ page: true, iconName: 'info', text: t('errors.project_not_found'), action: { label: t('kit.back'), href: '#/', primary: false } })));
    return;
  }

  // A project may have steps older than its creation, logged with an earlier
  // date: it started with the first of them, not the day it was created.
  const start = [p.created_at, p.entries[0]?.date].filter(Boolean).sort()[0];
  const meta = [
    p.owner && !ownsIt(p) ? t(readOnlyIn(p) ? 'share.byView' : 'share.by', { name: p.owner.name }) : null,
    t('detail.created', { date: shortDate(start) }),
    t('count.steps', { n: stepsOf(p) }),
    stepsOf(p) ? t('detail.lastStep', { when: timeAgo(p.last_activity_at) }) : null,
  ].filter(Boolean).join(' · ');

  // What it is, said and not offered as buttons: paused or finished, a chip beside its figures.
  const about = el('p', { class: 'project-view__meta' },
    p.status !== 'active' ? el('span', { class: `kit-chip kit-chip--tint is-${p.status}`, text: t(`status.${p.status}`) }) : null,
    el('span', { text: meta }));

  const lines = () => [
    el('section', {},
      el('div', { class: 'panel' },
        drawGraph(p, {
          onCard: (branch) => stepCard({ project: p, branch }),
          onChip: (branch) => branchCard({ project: p, branch }),
          // Slid back past its latest entries, the rest of its history comes, as on the board.
          loadAll: isTemp(p.id) ? null : () => API.project(p.id),
          // Drawn again (a live notice on it), the line stays where it was slid to.
          keep: `project:${p.id}`,
        }),
        finishedBranches(p))),
  ];
  // As the overview's summary, for it alone over the period chosen there, and its whole history.
  const summary = () => [
    ...summaryBlocks([p], {
      since: new Date(Date.now() - state.days * 86400000).toISOString(), days: state.days,
      width: timelineWidth(main), single: true,
    }),
    el('section', {},
      el('h2', { class: 'kit-group-title', text: t('detail.history') }),
      history(p),
      earlierSteps(p)),
  ];

  main.replaceChildren(el('section', { class: `project-view${tab === 'summary' ? ' overview' : ''}` },
    top(p.name, headMenu(p), {
      icon: p.icon || null,
      below: el('div', { class: 'head-below' }, projectTabs(p, tab), tab === 'summary' ? el('div', { class: 'overview__bar' }, rangeBar()) : null),
    }),
    about,
    projectLinks(p),
    ...(tab === 'summary' ? summary() : lines())));
}
