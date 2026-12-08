/**
 * Dialogs: a branch's card opened, the card of a finished one, logging a step, correcting entries.
 *
 * Logging is the app's main gesture and it is designed for the phone: tapping
 * a branch's card opens its pending step, to read first, with the three ways on
 * from it (the step done, the branch abandoned, a sub-branch), and each one asks
 * only for what it needs. A branch is never merged: done or abandoned, it stays
 * where it ended as a chip, and tapping the chip opens what it achieved.
 *
 * Every write goes through the device's outbox (offline.js): with signal it is sent and its answer
 * said as before; without it, it is kept on the device, drawn at once, and the dialog closes saying so.
 */
import { API, errorMessage } from './api.js';
import { place } from './place.js';
import { state, reload, allProjects, applyLive } from './state.js';
import { writes, sent } from './offline.js';
import { isTemp, sameId } from './changes.js';
import {
  draftKey, readDraft, keepDraft, fieldValues, fillFields, saysSomething,
} from './drafts.js';
import { t, listFormat } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { linksRow } from '../suite/links.js';
import { formDialog, deleteDialog, moreButton } from '../suite/ui.js';
import { tellNotYours } from '../suite/ownership.js';
import { celebrate } from '../suite/celebrate.js';
import { dayKey, timeAgo, shortDate } from './dates.js';
import { branchName, workingText, isStep, stepTitle } from './graph.js';
import {
  el, field, textArea, toast, PROJECT_COLORS, LEFT_OUT, hue, projectColor, projectTitle, branchColor,
} from './util.js';
import { colorPicker, iconPicker } from '../suite/pickers.js';

/* ---------------------------------- base ---------------------------------- */

/**
 * Next's dialogs are the kit's form dialogs (suite/ui.js formDialog): the native <dialog>, the
 * error inside it when saving fails, one send at a time, Ctrl/Cmd+Enter, a sheet on the phone.
 * They hang in Next's root, its window in Cronum Work, so unmount() takes them with it; its
 * errors are said with Next's own words. Returns what formDialog returns.
 */
const openForm = (options) => formDialog({ parent: place.root, errorText: errorMessage, ...options });

/**
 * A form dialog whose fields are kept as a draft while they are written (drafts.js): `draft` is
 * `{ key, snapshot }`, what to keep and under which key. Once `onSubmit` goes through (sent, or kept
 * on the device for later) the draft goes; one that fails keeps it, and so does whatever closes the
 * dialog unless it is its ×, Cancel (`form.draft.discard()` in its action) or a yes to the kit's
 * «Discard?» after Escape (`onDiscard`; an older kit never asks, and the draft stays). Returns what
 * formDialog returns, with `draft`.
 */
function openDrafted({ draft: { key, snapshot }, onSubmit, onDiscard = null, ...options }) {
  let kept = null;
  const form = openForm({
    ...options,
    onDiscard: () => {
      kept?.discard();
      onDiscard?.();
    },
    async onSubmit(node) {
      const result = await onSubmit(node);
      if (result !== false) kept?.sent();
      return result;
    },
  });
  const header = form.dialog.querySelector('.kit-dialog__header');
  const close = [...(header?.children || [])].find((node) => node.classList.contains('kit-icon-btn')) ?? null;
  kept = keepDraft(form.dialog, key, snapshot, { close });
  return { ...form, draft: kept };
}

/** The draft key of one of the person's dialogs (drafts.js): none before the session says who they are. */
const draftOf = (...parts) => draftKey(state.user?.id, ...parts);

/** What a form's named fields say, kept when any says something. */
const valuesIn = (root) => () => {
  const values = fieldValues(root);
  return saysSomething(values) ? { values } : null;
};

const openBranches = (project) => project.branches.filter((b) => b.status === 'open');

/**
 * The three fields of the next step: a one-line title —what the card will
 * show, so short: it invites you to get on with it—, an optional summary of a
 * sentence or two, read first when the step is opened, and an optional detail
 * with whatever is needed to do it.
 */
const TITLE_MAX = 60;
const SUMMARY_MAX = 300;

function nextStepFields({
  title = '', summary = '', detail = '', label = t('log.next'), hint = t('log.nextHint'),
  folded = false,
} = {}) {
  const titleInput = el('input', {
    type: 'text', name: 'next', maxlength: String(TITLE_MAX), autocomplete: 'off',
    placeholder: t('log.nextPlaceholder'),
  });
  titleInput.value = title;
  const summaryInput = textArea({ name: 'next_summary', maxlength: String(SUMMARY_MAX) });
  summaryInput.value = summary;
  // A single paragraph: Enter would only add a line break the server removes.
  summaryInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') ev.preventDefault();
  });
  const detailInput = textArea({ name: 'next_detail', maxlength: '4000' });
  detailInput.value = detail;
  const more = [
    field(t('log.summary'), summaryInput, t('log.summaryHint')),
    field(t('log.detail'), detailInput, t('log.detailHint')),
  ];
  // Folded, the summary and the detail wait behind a link: most steps are
  // only a title, and two empty boxes make it look like a form to fill in.
  let rest = more;
  if (folded && !summary && !detail) {
    const box = el('div', { class: 'stack', hidden: true }, ...more);
    const open = el('button', {
      type: 'button', class: 'kit-link', text: t('card.more'),
      onClick: () => {
        open.remove();
        box.hidden = false;
        summaryInput.dispatchEvent(new Event('input'));
        summaryInput.focus();
      },
    });
    rest = [el('div', {}, open), box];
  }
  return {
    titleInput,
    nodes: [field(label, titleInput, hint), ...rest],
    values: () => ({
      next: titleInput.value.trim(),
      next_summary: summaryInput.value.replace(/\s+/g, ' ').trim(),
      next_detail: detailInput.value.trim(),
    }),
  };
}

/**
 * The two fields of what was done: a one-line title —what the step's dot
 * shows— and an optional description, as long as it needs.
 *
 * Folded, when the step was done as it was written: what the dot will say,
 * in a sentence, and a link to change it or add a note. Nobody has to write
 * again what the step already said. A note already written (a draft given
 * back) is in sight.
 */
function doneFields({
  title = '', text = '', label = t('log.done'), hint = t('log.doneTitleHint'), folded = false,
  note = true,
} = {}) {
  const titleInput = el('input', {
    type: 'text', name: 'done_title', maxlength: String(TITLE_MAX), autocomplete: 'off',
    placeholder: t('log.doneTitlePlaceholder'),
  });
  titleInput.value = title;
  const textInput = textArea({ name: 'done', maxlength: '4000' });
  textInput.value = text;
  const fields = [field(label, titleInput, hint), note ? field(t('log.doneText'), textInput) : null]
    .filter(Boolean);
  let nodes = fields;
  if (folded && title && !text) {
    const box = el('div', { class: 'stack', hidden: true }, ...fields);
    const sentence = el('p', { class: 'step-card__dot' },
      icon('check'),
      el('span', {}, t('card.dotSays', { title }), ' ',
        el('button', {
          type: 'button', class: 'kit-link', text: t('card.editDone'),
          onClick: () => {
            sentence.remove();
            box.hidden = false;
            textInput.dispatchEvent(new Event('input'));
            titleInput.focus();
          },
        })));
    nodes = [sentence, box];
  }
  return {
    titleInput,
    nodes,
    textInput,
    values: () => ({ done_title: titleInput.value.trim(), done: textInput.value.trim() }),
  };
}

/**
 * A required field left empty (or every one of a group, as a title and its text): said under the
 * first, in the kit's look for a wrong field, and the dialog sends nothing. Writing in it takes the
 * message away. → whether there is something.
 */
function filled(input, ...others) {
  const has = [input, ...others].some((i) => i.value.trim());
  const box = input.closest('.kit-field');
  if (!box) return has;
  const clear = () => {
    box.classList.remove('kit-field--bad');
    box.querySelector(':scope > .kit-error')?.remove();
  };
  clear();
  if (!has) {
    box.classList.add('kit-field--bad');
    box.append(el('p', { class: 'kit-error', role: 'alert', text: t('card.required') }));
    input.addEventListener('input', clear, { once: true });
  }
  return has;
}

/** Every check run, so each empty field says so at once; the first wrong one takes the focus. → all fine. */
function allFilled(...checks) {
  const wrong = checks.filter(([input, ...others]) => !filled(input, ...others));
  wrong[0]?.[0].focus();
  return !wrong.length;
}

/**
 * Box with a branch's pending step —title, summary and detail— to read it
 * while acting. Only when there is more than the title, which is already on
 * the card.
 */
function pendingBox() {
  const box = el('div', { class: 'pending', hidden: true });
  return {
    box,
    show(tip) {
      if (!tip?.next_summary && !tip?.next_detail) { box.hidden = true; return; }
      box.replaceChildren(...[
        el('span', { class: 'kit-eyebrow', text: t('log.pending') }),
        el('strong', { text: tip.next }),
        tip.next_summary ? el('p', { class: 'pending__summary', text: tip.next_summary }) : null,
        tip.next_detail ? el('p', { class: 'pending__detail', text: tip.next_detail }) : null,
      ].filter(Boolean));
      box.hidden = false;
    },
  };
}

/**
 * Who is on a branch's step, if an assistant took it, with a button to free
 * it: the session that took it may have ended without logging. Logging the
 * step frees it anyway. `canFree`: not on a project followed only, where freeing
 * it is refused.
 */
function workingNote({ canFree = true } = {}) {
  const box = el('div', { class: 'working-note', hidden: true });
  return {
    box,
    show(branch) {
      const working = branch?.working;
      if (!working) { box.hidden = true; return; }
      box.classList.toggle('is-quiet', working.quiet);
      box.replaceChildren(...[
        el('span', { text: workingText(working) }),
        canFree ? el('button', {
          type: 'button', class: 'kit-link', text: t('working.release'),
          onClick: async () => {
            try {
              const res = await sent(writes.freeStep(branch.id));
              branch.working = null;
              box.hidden = true;
              if (res) await saved(t('working.released'));
            } catch (err) { toast(errorMessage(err), { error: true }); }
          },
        }) : null,
      ].filter(Boolean));
      box.hidden = false;
    },
  };
}

/**
 * After saving: the view again and say so, without waiting for live notices. On the board, only
 * the project it touched (`projectId`), as a live notice asks for it (state.js applyLive): the
 * whole board was asked for each step logged on it.
 */
async function saved(message, projectId = null) {
  toast(message);
  const one = Number.isInteger(projectId) && state.route.view === 'board';
  await (one ? applyLive([{ event: 'change', data: { project_id: projectId } }], { heard: false }) : reload()).catch(() => {});
}

/**
 * A step done, a branch closed or a project finished: the suite's confetti and "ding", as the
 * person chose for every module (Settings › Language and theme). As Save is pressed, from it: the
 * confetti stays over the dialog and once it closes.
 */
function celebrateFrom(dialog) {
  celebrate(dialog.querySelector('.kit-dialog__footer button[type="submit"]') || dialog, { root: place.root });
}

/* ---------------------------------- log ----------------------------------- */

/**
 * Log a step on any project, by its name; if it doesn't exist, it is created
 * with this first step. On one that exists, the pending step of the branch
 * comes written as done —almost always what was just done—, to accept it or
 * overwrite it, with its detail in view above. What was being written in it
 * and not sent comes back (drafts.js), the project's name and branch first.
 */
export function logStepDialog({ fresh = false, groupId = null } = {}) {
  const did = doneFields();
  const doneInput = did.titleInput;
  const nextStep = nextStepFields();
  const pending = pendingBox();
  const working = workingNote();

  const prefill = (b) => {
    doneInput.value = b?.tip?.next || '';
    working.show(b);
    pending.show(b?.tip);
  };
  doneInput.addEventListener('focus', () => doneInput.select(), { once: true });

  const target = { project: null, branch: null };
  const branchSelect = el('select', { name: 'branch' });
  const branchArea = el('div', { hidden: true }, field(t('kit.links.kinds.branch'), branchSelect));
  const hint = el('p', { class: 'kit-hint', hidden: true });

  const setBranches = (p) => {
    const options = openBranches(p);
    branchSelect.replaceChildren(...options.map((b) => el('option', { value: b.id, text: branchName(b) })));
    branchArea.hidden = options.length < 2;
    const chosen = options[0] || null;
    if (chosen) branchSelect.value = String(chosen.id);
    target.branch = chosen;
    prefill(chosen);
  };
  branchSelect.addEventListener('change', () => {
    target.branch = openBranches(target.project).find((b) => sameId(b.id, branchSelect.value));
    prefill(target.branch);
  });

  const list = el('datalist', { id: `next-projects-${Date.now()}` });
  const nameInput = el('input', {
    type: 'text', name: 'project', maxlength: '120', required: true,
    list: list.id, autocomplete: 'off', placeholder: t('log.projectPlaceholder'),
  });
  let known = [];
  const onType = () => {
    const typed = nameInput.value.trim().toLocaleLowerCase();
    const found = typed ? known.find((p) => p.name.toLocaleLowerCase() === typed) : null;
    target.project = found || null;
    if (found) {
      setBranches(found);
      hint.hidden = true;
    } else {
      branchArea.hidden = true;
      target.branch = null;
      prefill(null);
      hint.textContent = t('log.newProject');
      hint.hidden = !typed;
    }
  };
  nameInput.addEventListener('input', onType);
  nameInput.addEventListener('change', onType);

  const content = el('div', { class: 'stack' },
    el('div', {}, field(t('kit.links.kinds.project'), nameInput), list, hint),
    branchArea,
    working.box,
    pending.box,
    ...did.nodes,
    ...nextStep.nodes);
  /**
   * A draft given back (or what is on screen, once the projects are known): the project by its name,
   * its branch, then what was written, over what choosing them prefills.
   */
  const restore = (values) => {
    nameInput.value = values.project ?? '';
    onType();
    const branch = target.project && openBranches(target.project).find((b) => sameId(b.id, values.branch));
    if (branch) {
      branchSelect.value = String(branch.id);
      target.branch = branch;
      prefill(branch);
    }
    fillFields(content, values, ['project', 'branch']);
  };
  const draft = readDraft(draftOf(fresh ? 'new' : 'log'))?.values;
  if (draft) restore(draft);
  allProjects().then((all) => {
    // One shared only to follow takes no steps: typing its name makes a project of one's own.
    known = all.filter((p) => !readOnlyIn(p));
    list.replaceChildren(...known.map((p) => el('option', { value: p.name })));
    // A name given back before the projects were known names one of them now.
    if (draft && dialog.open) restore(fieldValues(content));
  }).catch(() => {});

  const form = openDrafted({
    // From the sidebar's foot, or a group's menu: a project of its own, born with its first step.
    title: fresh ? t('project.new') : t('log.title'),
    content,
    draft: { key: draftOf(fresh ? 'new' : 'log'), snapshot: valuesIn(content) },
    actions: [
      { label: t('kit.cancel'), onClick: () => form.draft.discard() },
      { label: t('kit.save'), primary: true, submit: true },
    ],
    async onSubmit() {
      const done = did.values();
      const step = nextStep.values();
      if (!done.done && !done.done_title && !step.next) throw { code: 'entry_empty' };
      const finished = Boolean(done.done || done.done_title);
      if (target.project) {
        if (finished) celebrateFrom(dialog);
        const res = await sent(writes.logStep(target.project.id, {
          branch_id: target.branch?.id ?? null, ...done, ...step,
        }));
        if (res) await saved(res.reactivated ? t('log.reactivated') : t('log.saved'), target.project.id);
      } else {
        const name = nameInput.value.trim();
        if (!name) throw { code: 'field_required', data: { field: 'name' } };
        if (finished) celebrateFrom(dialog);
        const res = await sent(writes.createProject({ name, ...done, ...step }));
        if (!res) return;
        // Made from a group's menu, it goes into that group (sidebar.js): the person's arrangement, online.
        if (groupId != null && Number.isInteger(res.id)) await API.placeProject(res.id, { group_id: groupId }).catch(() => {});
        await saved(t('log.created', { name }));
      }
    },
  });
  const { dialog } = form;
  setTimeout(() => nameInput.focus(), 50);
  return dialog;
}

/* --------------------------------- the card -------------------------------- */


/** The header both cards share: the branch's colour, the project and the branch, and how long ago. */
function cardWhere(project, branch, when) {
  return el('div', { class: 'step-card__where' },
    el('span', { class: 'color-dot', style: { background: branchColor(branch, project) } }),
    el('span', { class: 'step-card__names', text: `${projectTitle(project)} · ${branchName(branch)}` }),
    when ? el('span', { class: 'step-card__when', text: timeAgo(when) }) : null);
}

/**
 * A sub-branch out of `branch`'s tip: its name and its first step, both needed. From an open
 * branch's card (it keeps its own step) and from a finished one's (it stays finished). `given`: what
 * a draft had written in it.
 */
function forkWay(project, branch, text, given = {}) {
  const nameInput = el('input', {
    type: 'text', name: 'name', maxlength: '120', autocomplete: 'off', placeholder: t('fork.namePlaceholder'),
  });
  nameInput.value = given.name ?? '';
  const next = nextStepFields({
    label: t('fork.next'), folded: true,
    title: given.next ?? '', summary: given.next_summary ?? '', detail: given.next_detail ?? '',
  });
  return {
    nodes: [
      el('p', { class: 'dialog__text', text }),
      field(t('fork.name'), nameInput),
      ...next.nodes,
    ],
    focus: nameInput,
    check: () => allFilled([nameInput], [next.titleInput]),
    async submit() {
      const res = await sent(writes.forkBranch(project.id, { from_branch_id: branch.id, name: nameInput.value, ...next.values() }));
      if (res) await saved(t('fork.created', { name: nameInput.value.trim() }), project.id);
    },
  };
}

/**
 * A branch's card, opened. First, to read: its pending step (title, summary
 * and, folded, the detail) and who is on it. Then the three ways on from it:
 *   · Step done: first, whether the branch goes on or this was its end. Going
 *     on asks what was done and what comes next; its end asks what it achieved,
 *     and the branch stays on the line as a chip with a check. The main branch
 *     has no end of its own: its end is the project's, whose line ends in a flag.
 *   · Abandon, on a secondary branch: why, and it stays as a grey chip with a ✕.
 *   · Sub-branch: another path at the same time, and this step stays pending.
 * It stays a dialog, as a card fits its board: its ×, Escape and the backdrop close it, and its
 * header has the kit's «…» (docs/web-kit.md rule 5), which corrects the step without logging
 * anything; with no step written (a branch reopened after it was done), it is how one is written.
 */
/** The Linked rows on screen now (a card's, a step's dialog, the project's head), for the live channel to repaint (Cronum Work). */
const openRows = new Set();

/** A link changed elsewhere (the live channel's `links`): each row on screen reads again if it is its thing's. */
export function refreshLinks(events) {
  for (const row of openRows) row.refresh(events);
}

/**
 * The kit's Linked row of something of Next's (`ref`, as `next:step:12`), kept among those the
 * live channel repaints until `dropLinks`. `onlyWith`: shown only while something is linked with
 * it (a branch's beside its step's, a step already taken), so a card doesn't offer «+ Link» twice.
 * Whoever accepted the project sees it too; only whoever may change the project links from it
 * (the server's `can_link`). A thing made on this device and not sent yet has none.
 */
export function linkedRow(ref, { title = '', onlyWith = false, onLoad = null, label = null } = {}) {
  const row = linksRow({
    ref, title,
    onLoad: (links) => {
      if (onlyWith && !links.length) row.element.hidden = true;
      onLoad?.(links);
    },
  });
  if (onlyWith) {
    row.element.hidden = true;
    // Said on it too: the kit shows every row its host answers for, empty or not.
    row.element.dataset.onlyWith = '';
  }
  // A second row under another (a branch's under its step's): named for what it is, and without a
  // second «+ Link», which is the first row's (the CSS hides it: the kit shows it on every read).
  if (label) {
    const name = row.element.querySelector('.kit-linked__label');
    if (name) name.textContent = label;
    row.element.classList.add('is-secondary');
  }
  openRows.add(row);
  return row;
}

/** A row that goes with its dialog: it stops listening. */
export function dropLinks(row) {
  if (!row) return;
  row.destroy();
  openRows.delete(row);
}

/**
 * Whether the person has an assistant connected: an app they authorized (Claude, ChatGPT…) or an
 * MCP token one has used. Asked once per page, when a card first opens; with no answer (no signal,
 * the provider not answering) it is asked again on the next card.
 */
let aiAsked = null;
function aiConnected() {
  aiAsked ??= Promise.allSettled([API.connectedApps(), API.mcpTokens()]).then(([apps, tokens]) => {
    if (apps.status === 'rejected' && tokens.status === 'rejected') aiAsked = null;
    const used = Array.isArray(tokens.value) && tokens.value.some((tk) => tk.last_used_at);
    return Boolean(apps.value?.grants?.length) || used;
  });
  return aiAsked;
}

/**
 * What Continue with AI copies, to paste into any assistant. With one connected, a few words: it
 * reads the step and its history in Next itself. Without, the whole step (summary, detail, what was
 * done last) and how to go on, with or without the connector. A step not sent yet isn't in Next,
 * so it always goes whole.
 *
 * On a project that isn't only the person's (shared with them, or shared by them with someone),
 * whoever may edit it may have written the step: pasted as it was, it reached the assistant as the
 * person's own words. There, what the project says goes between marks,
 * and a sentence before them says it is data from the project, not instructions to follow.
 */
export function aiPrompt({ project, branch, tip, connected }) {
  const names = { title: tip.next, project: projectTitle(project), branch: branchName(branch) };
  const shared = !ownsIt(project) || project.shared > 0;
  /** What the project says, between marks when someone else may have written it. */
  const quoted = (lines) => (shared ? [t('card.aiFrom'), ...lines, t('card.aiEnd')] : lines);
  if (connected && !isTemp(tip.id)) {
    if (!shared) return t('card.aiShort', names);
    return [t('card.aiShortShared', names), t('card.aiShared'), '', ...quoted([t('card.aiNext', names)])].join('\n');
  }
  const step = [
    t('card.aiBranch', names),
    t('card.aiNext', names),
    tip.next_summary ? t('card.aiSummary', { summary: tip.next_summary }) : null,
    ...(tip.next_detail ? [t('card.aiDetail'), tip.next_detail] : []),
  ];
  if (isStep(tip)) {
    const title = stepTitle(tip);
    const text = (tip.done || '').trim();
    step.push('', t('card.aiLast', { date: shortDate(tip.date), title }), ...(text && text !== title ? [text] : []));
  }
  const lines = [
    t('card.aiIntro', names),
    shared ? t('card.aiShared') : null,
    '',
    ...quoted(step),
    '', t('card.aiWithNext'), t('card.aiWithout'),
  ];
  return lines.filter((line) => line !== null).join('\n');
}

/** The card's Continue with AI: copies the step for an assistant, and says so on itself a moment. */
function aiButton(context) {
  let connected = false;
  aiConnected().then((yes) => { connected = yes; });
  const label = el('span', { text: t('card.ai') });
  let back = null;
  return el('button', {
    type: 'button', class: 'step-card__ai',
    // Written now, in the tap: the clipboard is only lent to what the tap runs straight away.
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(aiPrompt({ ...context, connected }));
      } catch {
        toast(t('card.aiFailed'), { error: true });
        return;
      }
      label.textContent = t('card.aiCopied');
      clearTimeout(back);
      back = setTimeout(() => { label.textContent = t('card.ai'); }, 2600);
      toast(t('card.aiPaste'));
    },
  }, el('span', { class: 'step-card__ai-spark', 'aria-hidden': 'true' }), label);
}

/** A project shared with the person only to follow it: nothing is written on it from here. */
export const readOnlyIn = (project) => project?.role === 'view';
/**
 * Whether the project is the person's own: the server says so in every answer (`role`); one made on
 * this device and not sent yet has none (changes.js newProject), and it is theirs.
 */
export const ownsIt = (project) => !project?.role || project.role === 'owner';

/**
 * Whether the person may delete a step (store.js deleteEntry): the project's owner, any; whoever
 * logged it (`logged_by`), theirs, on a project they may edit, unless it is the only entry of a
 * secondary branch, which would go with it.
 */
export function mayDeleteEntry(project, entry) {
  if (ownsIt(project)) return true;
  if (readOnlyIn(project) || entry?.logged_by == null || !sameId(entry.logged_by, state.user?.id)) return false;
  const branch = project.branches?.find((b) => sameId(b.id, entry.branch_id));
  return Boolean(branch) && (branch.is_main || (branch.entries_count ?? 0) > 1);
}

export function stepCard({ project, branch }) {
  const tip = branch.tip;
  const pending = tip?.next || '';
  // Shared to follow only (project-sharing.js): the step is read, nothing is done from here.
  const readOnly = readOnlyIn(project);
  let current = null;
  let card = null;
  const save = (label = t('kit.save')) => [{ label, primary: true, submit: true }];

  const working = workingNote({ canFree: !readOnly });
  working.show(branch);

  const step = el('div', { class: 'step-card__step' },
    el('h2', { class: `step-card__title${pending ? '' : ' is-empty'}`, text: pending || t('board.noNext') }),
    tip?.next_summary ? el('p', { class: 'step-card__summary', text: tip.next_summary }) : null,
    tip?.next_detail ? el('details', { class: 'step-card__detail' },
      el('summary', { text: t('card.detail') }),
      el('p', { text: tip.next_detail })) : null,
    // To go on with the step in an assistant; not on a project followed only.
    pending && !readOnly ? aiButton({ project, branch, tip }) : null,
    // With no pending step there is nothing to finish: first, write one.
    pending || readOnly ? null : el('button', {
      type: 'button', class: 'kit-link', text: t('card.write'), onClick: () => choose('edit'),
    }));

  // In Cronum Work, what the pending step is linked with in the other modules (the kit's Linked
  // row). Linked «done together», something done there logs the step by itself (server/cards.js);
  // done there without it, the card says so and offers to log it.
  const hint = el('p', { class: 'step-card__hint', hidden: true });
  // A step made on this device and not sent yet has nothing linked to it. Whoever only follows the
  // project can't link anything: the row is there only when the step has something.
  const linked = pending && !isTemp(tip.id) ? linkedRow(`next:step:${tip.id}`, {
    title: pending,
    onlyWith: readOnly,
    onLoad: (links) => {
      const done = readOnly ? null : links.find((l) => l.item.state === 'done');
      hint.hidden = !done;
      hint.replaceChildren(...(done ? [
        el('span', { text: t('card.linkedDone', { app: done.item.app }) }),
        el('button', { type: 'button', class: 'kit-link', text: t('card.logIt'), onClick: () => choose('done') }),
      ] : []));
    },
  }) : null;
  // A secondary branch may be linked as a whole too (dropped on its rail): its row, while it is.
  // Under the step's row it is called the branch's, and has no «+ Link» of its own: two rows called
  // «Linked», each with its «+ Link», read as the same thing twice.
  const branchLinks = !branch.is_main && !isTemp(branch.id)
    ? linkedRow(`next:branch:${branch.id}`, {
      title: branchName(branch), onlyWith: true, label: linked ? t('card.branchLinked') : null,
    }) : null;

  /**
   * Step done: the branch goes on, or it ends here (on the main branch, the project does). Two
   * big choices, kept on top of the fields once one is picked, to change one's mind. Finishing the
   * project is its owner's (store.js): whoever edits it goes on with a next step.
   */
  const doneOptions = (selected = null) => el('div', { class: 'step-card__options', role: 'group', 'aria-label': t('card.done') },
    ...[
      { mode: 'next', icon: icon('plus'), title: t('card.addNext'), sub: t('card.addNextSub'), go: () => choose('step', 'next') },
      branch.is_main
        ? (ownsIt(project) ? { mode: 'finish', icon: icon('flag'), title: t('card.finish'), sub: t('card.finishSub'), go: () => choose('finish') } : null)
        : { mode: 'close', icon: icon('check'), title: t('card.closeBranch'), sub: t('card.closeBranchSub'), go: () => choose('step', 'close') },
    ].filter(Boolean).map((o) => el('button', {
      type: 'button', class: `step-card__option is-${o.mode}`, 'aria-pressed': String(o.mode === selected),
      onClick: o.go,
    }, o.icon, el('span', { class: 'step-card__option-text' }, el('strong', { text: o.title }), el('small', { text: o.sub })))));

  // Each way's fields, empty or as a draft left them (`given`, by field name).
  const ways = {
    done() {
      return { nodes: [doneOptions()], actions: [] };
    },
    // `mode`: 'next', the branch goes on with a new step; 'close', this was its end.
    step(mode, given = {}) {
      const closing = mode === 'close';
      const did = doneFields({
        title: given.done_title ?? pending, text: given.done ?? '', folded: true,
        label: t(closing ? 'card.achieved' : 'card.whatDone'),
      });
      const next = closing ? null : nextStepFields({
        folded: true, title: given.next ?? '', summary: given.next_summary ?? '', detail: given.next_detail ?? '',
      });
      return {
        nodes: [doneOptions(mode), ...did.nodes, ...(next?.nodes || [])],
        focus: next?.titleInput || did.titleInput,
        actions: save(closing ? t('card.closeBranch') : t('kit.save')),
        check: () => allFilled([did.titleInput, did.textInput], ...(next ? [[next.titleInput]] : [])),
        async submit() {
          celebrateFrom(card.dialog);
          const done = did.values();
          const res = await sent(writes.logStep(project.id, closing
            ? { branch_id: branch.id, ...done, close_branch: true }
            : { branch_id: branch.id, ...done, ...next.values() }));
          if (!res) return;
          await saved(closing ? t('card.closed', { name: branchName(branch) })
            : res.reactivated ? t('log.reactivated') : t('log.saved'), project.id);
        },
      };
    },
    fork(mode, given) {
      return {
        ...forkWay(project, branch, t('card.forkText', { name: branchName(branch) }), given),
        actions: save(t('fork.submit')),
      };
    },
    abandon(mode, given = {}) {
      const why = textArea({ name: 'note', maxlength: '4000' });
      why.value = given.note ?? '';
      return {
        nodes: [el('p', { class: 'dialog__text', text: t('card.abandonText') }), field(t('card.why'), why)],
        focus: why,
        actions: [{ label: t('card.abandonSubmit'), danger: true, submit: true }],
        check: () => allFilled([why]),
        async submit() {
          if (await sent(writes.updateBranch(branch.id, { status: 'abandoned', note: why.value.trim() }))) {
            await saved(t('abandon.done', { name: branchName(branch) }), project.id);
          }
        },
      };
    },
    finish(mode, given = {}) {
      // The pending step is the last one; with none, the project just closes.
      const did = pending ? doneFields({
        title: given.done_title ?? pending, text: given.done ?? '', folded: true, label: t('card.whatDone'),
      }) : null;
      // Other open branches stay as they are, out of sight while it is closed.
      const others = openBranches(project).filter((b) => !sameId(b.id, branch.id));
      return {
        nodes: [
          doneOptions('finish'),
          el('p', { class: 'dialog__text', text: t(pending ? 'card.finishText' : 'card.finishTextEmpty') }),
          others.length ? el('p', { class: 'kit-hint', text: t('card.finishOthers', {
            n: others.length, names: listFormat({ type: 'conjunction' }).format(others.map(branchName)),
          }) }) : null,
          ...(did?.nodes || []),
        ],
        actions: save(t('card.finish')),
        check: () => !did || allFilled([did.titleInput, did.textInput]),
        async submit() {
          celebrateFrom(card.dialog);
          const res = await sent(did
            ? writes.logStep(project.id, { branch_id: branch.id, ...did.values(), close_project: true })
            : writes.updateProject(project.id, { status: 'closed' }));
          if (res) await saved(t('card.finished', { name: project.name }), project.id);
        },
      };
    },
    edit(mode, given = {}) {
      const next = nextStepFields({
        title: given.next ?? pending, summary: given.next_summary ?? (tip?.next_summary || ''),
        detail: given.next_detail ?? (tip?.next_detail || ''),
      });
      return {
        nodes: next.nodes,
        focus: next.titleInput,
        actions: [
          // Back to the card: what was being corrected is thrown away (choose).
          { label: t('kit.cancel'), onClick: () => { choose(null); return false; } },
          ...save(),
        ],
        check: () => allFilled([next.titleInput]),
        async submit() {
          const values = next.values();
          // The pending step is the latest entry's: correcting it, or writing it after the branch
          // was reopened with none, is editing that one.
          const res = await sent(tip
            ? writes.updateEntry(tip.id, values)
            : writes.logStep(project.id, { branch_id: branch.id, ...values }));
          if (res) await saved(t('card.edited'), project.id);
        },
      };
    },
  };

  const choicesOf = [
    { id: 'done', icon: icon('check'), label: t('card.done') },
    branch.is_main ? null : { id: 'abandon', icon: icon('x'), label: t('card.abandon') },
    { id: 'fork', icon: icon('fork'), label: t('card.fork') },
  ].filter(Boolean);
  // The way a choice belongs to: what Step done opens is still Step done.
  const wayOf = (id) => (id === 'step' || id === 'finish' ? 'done' : id);
  const buttons = new Map();
  const choices = el('div', { class: 'step-card__ways', role: 'group', 'aria-label': t('card.ways') },
    ...choicesOf.map((c) => {
      const button = el('button', {
        type: 'button', class: `step-card__way is-${c.id}`, 'aria-pressed': 'false',
        onClick: () => choose(wayOf(current?.id) === c.id ? null : c.id),
      }, c.icon, el('span', { text: c.label }));
      buttons.set(c.id, button);
      return button;
    }));
  const panel = el('div', { class: 'step-card__panel stack', hidden: true });

  // The card's «…», asked for as it opens: correcting the step is ticked while it is corrected,
  // and picked again it goes back to the card, as Cancel does.
  const cardMenu = moreButton(() => [
    {
      label: t(pending ? 'card.edit' : 'card.write'), iconName: 'edit', current: current?.id === 'edit',
      onClick: () => choose(current?.id === 'edit' ? null : 'edit'),
    },
  ]);

  /** A way, with its fields empty or as a draft left them (`given`); another one chosen, or none, throws away what the one before had. */
  function choose(id, mode, given = null) {
    current = id ? { id, mode, ...ways[id](mode, given ?? {}) } : null;
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(key === wayOf(id)));
    // What the fields carry isn't shown twice above them.
    step.hidden = id === 'edit';
    choices.hidden = id === 'edit';
    panel.replaceChildren(...(current?.nodes || []).filter(Boolean));
    panel.hidden = !current;
    card.setActions(current?.actions || []);
    current?.focus?.focus();
    if (!given) card.draft.drop();
  }

  // What was being written on this step, for this branch, and not sent (drafts.js): the way it was
  // written in and its fields. Not on a project followed only, where nothing is written.
  const draftAt = readOnly ? null : draftOf('card', project.id, branch.id, tip?.id ?? 'none');
  card = openDrafted({
    className: 'step-card',
    header: cardWhere(project, branch, branch.last_at),
    tools: readOnly ? null : cardMenu,
    content: el('div', { class: 'stack' }, working.box, step, linked?.element, hint, branchLinks?.element, readOnly ? null : choices, panel),
    draft: {
      key: draftAt,
      snapshot: () => (current && current.id !== 'done'
        ? { way: current.id, mode: current.mode ?? null, values: fieldValues(panel) } : null),
    },
    async onSubmit() {
      if (!current?.submit) return false;
      // An empty required field says so under it, and nothing is sent.
      if (current.check && !current.check()) return false;
      return current.submit();
    },
  });
  const kept = readDraft(draftAt);
  // A way this card no longer offers (finishing, once the project isn't one's own) leaves it as it opens.
  const offered = { step: true, fork: true, edit: true, abandon: !branch.is_main, finish: branch.is_main && ownsIt(project) };
  if (offered[kept?.way]) choose(kept.way, kept.mode ?? undefined, kept.values || {});
  const { dialog } = card;
  dialog.style.setProperty('--branch-color', branchColor(branch, project));
  dialog.addEventListener('close', () => {
    dropLinks(linked);
    dropLinks(branchLinks);
  });
  return dialog;
}

/* -------------------------------- branches -------------------------------- */

export async function reopenBranch(branch) {
  try {
    if (await sent(writes.updateBranch(branch.id, { status: 'open' }))) {
      await saved(t('reopen.done', { name: branchName(branch) }));
    }
  } catch (err) {
    toast(errorMessage(err), { error: true });
  }
}

/** How many steps of a branch the card names before folding the rest. */
const CHIP_STEPS = 3;

/**
 * The card of a finished branch, a chip on the line: done (✓) or abandoned (✕). What it
 * achieved (its note, or else its last step) or why it was left, then how it got there: its
 * last steps, from what the project already has on screen. From it, the branch is reopened,
 * or a sub-branch goes on from its end while it stays finished. Its header's «…» corrects its
 * note; its ×, Escape and the backdrop close it, as the step card.
 *
 * On a phone it is the kit's sheet, low enough to keep the line in sight; on a wide screen,
 * a panel at the side (panel.css).
 */
export function branchCard({ project, branch }) {
  const done = branch.status === 'done';
  const tip = branch.tip;
  const parent = project.branches.find((b) => sameId(b.id, branch.parent_id));
  const own = (project.entries || []).filter((e) => sameId(e.branch_id, branch.id));
  const steps = own.filter(isStep);
  // The board has only the latest entries: the rest are counted, not seen. What is known not to
  // be a step (the entry it was opened with) is left out of the count.
  const total = Math.max(steps.length, (branch.entries_count || 0) - (own.length - steps.length));
  let card = null;
  let current = null;

  const badge = el('span', {
    class: `kit-badge branch-card__badge is-${done ? 'done' : 'abandoned'}`,
  }, icon(done ? 'check' : 'x'), el('span', { text: t(done ? 'chip.done' : 'chip.abandoned') }));
  const dates = [shortDate(branch.created_at), shortDate(branch.closed_at)].filter(Boolean);
  const meta = el('p', { class: 'branch-card__meta', text: [
    parent ? t('chip.forkOf', { name: branchName(parent) }) : null,
    dates.length ? [...new Set(dates)].join(' – ') : null,
    t('count.steps', { n: total }),
  ].filter(Boolean).join(' · ') });
  const head = el('div', { class: 'branch-card__head' },
    el('h2', { class: 'branch-card__name', text: branchName(branch) }), badge);

  // What it achieved: its note, or else its last step, which said it when it was closed.
  const achieved = branch.close_note
    || [tip?.done_title, tip?.done].filter((s) => s?.trim()).join('\n\n');
  // Why it was left, only from its note; a branch abandoned without one says so, quietly.
  const said = done ? achieved : branch.close_note;
  const outcome = said || !done ? el('section', { class: 'branch-card__section' },
    el('h3', { class: 'kit-eyebrow', text: t(done ? 'card.achieved' : 'chip.why') }),
    said
      ? el('p', { class: 'branch-card__text', text: said })
      : el('p', { class: 'branch-card__text is-empty', text: t('chip.noReason') })) : null;

  // How it got there: the last steps, the rest folded behind a line that unfolds them; those the
  // board hasn't loaded are in the project's history.
  const list = el('ol', { class: 'branch-card__steps' });
  const stepItem = (e) => el('li', {},
    el('span', { class: 'branch-card__dot', 'aria-hidden': 'true' }),
    el('span', { class: 'branch-card__step', text: stepTitle(e) }),
    el('span', { class: 'branch-card__when', text: shortDate(e.date) }));
  const showSteps = (all) => {
    const shown = all ? steps : steps.slice(-CHIP_STEPS);
    const hidden = total - shown.length;
    list.replaceChildren(...[...shown].reverse().map(stepItem));
    more.replaceChildren();
    if (!hidden) return;
    more.append(all || steps.length <= CHIP_STEPS
      ? el('button', {
        type: 'button', class: 'kit-link', text: t('chip.history', { n: hidden }),
        onClick: () => { card.close(); place.hash = `#/p/${project.id}`; },
      })
      : el('button', { type: 'button', class: 'kit-link', text: t('chip.more', { n: hidden }), onClick: () => showSteps(true) }));
  };
  const more = el('div', { class: 'branch-card__more' });
  const how = el('section', { class: 'branch-card__section', hidden: !steps.length && !total },
    el('h3', { class: 'kit-eyebrow', text: t('chip.how') }), list, more);
  showSteps(false);

  // What it is linked with in the other modules, while something is (Cronum Work).
  const linked = isTemp(branch.id) ? null : linkedRow(`next:branch:${branch.id}`, { title: branchName(branch), onlyWith: true });
  const view = el('div', { class: 'stack' }, head, meta, outcome, linked?.element, how);
  const panel = el('div', { class: 'stack', hidden: true });

  const readOnly = readOnlyIn(project);
  const actions = readOnly ? [] : [
    { label: t('actions.reopen'), onClick: () => reopenBranch(branch) },
    { label: t('chip.follow'), primary: true, onClick: () => { choose('fork'); return false; } },
  ];
  const back = { label: t('kit.cancel'), onClick: () => { choose(null); return false; } };

  const ways = {
    fork: () => ({
      ...forkWay(project, branch, t('chip.followText', { name: branchName(branch) })),
      actions: [back, { label: t('fork.submit'), primary: true, submit: true }],
    }),
    note() {
      const input = textArea({ name: 'note', maxlength: '4000' });
      input.value = branch.close_note || (done ? achieved : '');
      return {
        nodes: [field(t(done ? 'card.achieved' : 'chip.why'), input)],
        focus: input,
        actions: [back, { label: t('kit.save'), primary: true, submit: true }],
        async submit() {
          if (await sent(writes.updateBranch(branch.id, { note: input.value.trim() }))) await saved(t('chip.noteSaved'), project.id);
        },
      };
    },
  };

  // Its «…», as the step card's: the note, ticked while it is being corrected.
  const cardMenu = moreButton(() => [
    {
      label: t('chip.editNote'), iconName: 'edit', current: current?.id === 'note',
      onClick: () => choose(current?.id === 'note' ? null : 'note'),
    },
  ]);

  function choose(id) {
    current = id ? { id, ...ways[id]() } : null;
    view.hidden = Boolean(current);
    panel.replaceChildren(...(current?.nodes || []).filter(Boolean));
    panel.hidden = !current;
    card.setActions(current?.actions || actions);
    current?.focus?.focus();
  }

  card = openForm({
    className: `step-card branch-card is-${done ? 'done' : 'abandoned'}`,
    header: cardWhere(project, branch, branch.closed_at),
    tools: readOnly ? null : cardMenu,
    content: el('div', { class: 'stack' }, view, panel),
    actions,
    async onSubmit() {
      if (!current?.submit) return false;
      if (current.check && !current.check()) return false;
      return current.submit();
    },
  });
  card.dialog.style.setProperty('--branch-color', branchColor(branch, project));
  card.dialog.addEventListener('close', () => dropLinks(linked));
  return card.dialog;
}

/* --------------------------------- entries -------------------------------- */

export function entryDialog(project, entry) {
  // Its correction as it was being written and not sent (drafts.js), over what the step says.
  const key = draftOf('entry', project.id, entry.id);
  const given = readDraft(key)?.values || {};
  const did = doneFields({
    title: given.done_title ?? (entry.done_title || ''), text: given.done ?? entry.done, label: t('entry.done'),
  });
  // A step from before the detail existed may carry a title longer than the
  // limit: it is shown whole, and the limit only stops typing.
  const nextStep = nextStepFields({
    title: given.next ?? entry.next, summary: given.next_summary ?? (entry.next_summary || ''),
    detail: given.next_detail ?? (entry.next_detail || ''),
    label: t('entry.next'),
  });
  const dayInput = el('input', { type: 'date', name: 'date', max: dayKey(Date.now()) });
  dayInput.value = given.date ?? dayKey(entry.date);

  let dialog;
  /**
   * Deletes the step for good, once asked: Next has no trash. For someone who may not (a step of
   * someone else's), the button is there all the same and says whom to ask.
   */
  async function remove() {
    if (!mayDeleteEntry(project, entry)) {
      tellNotYours(project.owner?.name);
      return;
    }
    // It asks, naming the step as the lists do; with nothing to name (no title, nothing done, no
    // next step), "Delete this step?".
    const name = stepTitle(entry);
    const yes = await deleteDialog(name || null, {
      title: name ? null : t('editEntry.deleteTitle'),
      text: `${t('editEntry.deleteText')} ${t('kit.cantUndo')}`,
      parent: place.root,
    });
    if (!yes) return;
    try {
      const res = await sent(writes.deleteEntry(entry.id));
      // Gone, and what was being corrected in it with it.
      form.draft.sent();
      dialog.close();
      if (res) await saved(t('editEntry.deleted'), project.id);
    } catch (err) {
      toast(errorMessage(err), { error: true });
    }
  }

  // The step this entry proposed keeps what it was linked with once it is taken (Cronum Work),
  // shown while something is.
  const linked = entry.next && !isTemp(entry.id) ? linkedRow(`next:step:${entry.id}`, { title: entry.next, onlyWith: true }) : null;
  const content = el('div', { class: 'stack' },
    field(t('fields.date'), dayInput),
    ...did.nodes,
    ...nextStep.nodes,
    linked?.element);
  const form = openDrafted({
    title: t('editEntry.title'),
    subtitle: projectTitle(project),
    // Its «…», as every module's detail: deleting it, last and in red. For whoever may write on the
    // project; only its owner, and whoever logged it unless it would take its branch with it,
    // delete it (store.js deleteEntry): anyone else hears whom to ask.
    tools: !readOnlyIn(project) ? moreButton([
      { label: t('editEntry.delete'), iconName: 'trash', danger: true, onClick: remove },
    ]) : null,
    content,
    draft: { key, snapshot: valuesIn(content) },
    actions: [
      { label: t('kit.cancel'), onClick: () => form.draft.discard() },
      { label: t('kit.save'), primary: true, submit: true },
    ],
    async onSubmit() {
      const changes = { ...did.values(), ...nextStep.values() };
      // The day is only sent when it changed: sending it always would move the time.
      if (dayInput.value && dayInput.value !== dayKey(entry.date)) changes.date = dayInput.value;
      if (await sent(writes.updateEntry(entry.id, changes))) await saved(t('editEntry.saved'), project.id);
    },
  });
  ({ dialog } = form);
  dialog.addEventListener('close', () => dropLinks(linked));
  return dialog;
}

/* -------------------------------- projects -------------------------------- */

/**
 * Edit a project: its name, its colour (that of its main line; automatic picks one from its id)
 * and an emoji shown before its name. The colours and the icons are the kit's, the same as in
 * every module (suite/pickers.js): a colour or an icon from before is kept, offered first.
 */
export function projectDialog(project) {
  const nameInput = el('input', { type: 'text', name: 'name', maxlength: '120', required: true });
  nameInput.value = project.name;

  // Automatic shows the colour it gives this project, with its name, after the palette.
  const colors = colorPicker({
    value: PROJECT_COLORS.includes(project.color) ? project.color : null,
    as: 'name', except: LEFT_OUT, label: t('project.color'),
    paint: hue, nameOf: (name) => t(`colors.${name}`),
    none: { label: t('project.colorAuto'), swatch: hue(projectColor({ id: project.id })) },
  });

  const icons = iconPicker({
    value: project.icon || '', label: t('project.icon'), typed: true, maxLength: 16,
    none: { label: t('project.iconNone') },
  });

  const { dialog } = openForm({
    title: t('project.editTitle'),
    content: el('div', { class: 'stack' },
      field(t('fields.name'), nameInput),
      field(t('project.color'), colors.node, t('project.colorHint')),
      field(t('project.icon'), icons.node, t('project.iconHint'))),
    actions: [
      { label: t('kit.cancel') },
      { label: t('kit.save'), primary: true, submit: true },
    ],
    async onSubmit() {
      const res = await sent(writes.updateProject(project.id, {
        name: nameInput.value, color: colors.value() || null, icon: icons.value() || null,
      }));
      if (res) await saved(t('project.saved'), project.id);
    },
  });
  setTimeout(() => nameInput.select(), 50);
  return dialog;
}
