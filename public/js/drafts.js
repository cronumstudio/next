/**
 * What is being written in one of Next's dialogs, kept in the tab while it is written. On a phone, a
 * tap on the dark area over the sheet to hide the keyboard closed it with everything typed in it
 * (what was done, the next step), and so did Escape on a computer. The
 * kit now keeps the sheet open on that tap and asks before Escape throws text away; Next also keeps a
 * draft, so whatever else closes the dialog (an older kit, the window taken away in Cronum Work, a
 * reload) gives the text back when the same dialog opens again: for the same person, the same
 * project, branch and step.
 *
 * A draft goes once what it held is sent (or kept on the device to be sent later), and when it is
 * thrown away on purpose: Cancel, the dialog's ×, a yes to the kit's «Discard?» after Escape
 * (formDialog's `onDiscard`), another way chosen on a step's card. Signing out forgets them all
 * (main.js leave).
 *
 * In sessionStorage, under `next.draft.<person>.…`: it lives as long as the tab and no other tab
 * sees it. Without it (a private window that refuses it), nothing is kept and nothing breaks.
 *
 * It imports nothing: test/drafts.test.js runs it in the board's fake page.
 */

const PREFIX = 'next.draft.';

const session = () => {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
};

/** The key of a dialog's draft: whose it is, then what it is of (`card`, a project, a branch, a step). Nobody's: none. */
export function draftKey(userId, ...parts) {
  if (userId == null) return null;
  return PREFIX + [userId, ...parts].map((part) => String(part ?? '-')).join('.');
}

/** The draft kept under `key`, or null. */
export function readDraft(key, storage = session()) {
  if (!key) return null;
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeDraft(key, value, storage = session()) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* full, or refused: this time without one */ }
}

export function dropDraft(key, storage = session()) {
  if (!key) return;
  try { storage?.removeItem(key); } catch { /* nothing kept */ }
}

/** Every draft of Next's in this tab (signing out). */
export function dropDrafts(storage = session()) {
  try {
    const keys = [];
    for (let i = 0; i < (storage?.length ?? 0); i++) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch { /* nothing kept */ }
}

const FIELDS = 'input[name], textarea[name], select[name]';

/** What the named fields inside `root` say, by name. */
export function fieldValues(root) {
  const values = {};
  for (const node of root?.querySelectorAll(FIELDS) || []) values[node.getAttribute('name')] = String(node.value ?? '');
  return values;
}

/** Whether any of `values` says something. */
export const saysSomething = (values) => Object.values(values || {}).some((value) => String(value ?? '').trim());

/** The named fields inside `root` given what `values` says, but those named in `skip`. */
export function fillFields(root, values, skip = []) {
  for (const node of root?.querySelectorAll(FIELDS) || []) {
    const name = node.getAttribute('name');
    if (!skip.includes(name) && values && Object.hasOwn(values, name)) node.value = values[name];
  }
}

/**
 * Keeps the draft of `dialog` under `key` while it is written: on each `input` or `change` in it,
 * what `snapshot()` answers (null: nothing worth keeping, and what was kept goes). When it closes it
 * stays, unless it was sent (`sent()`) or thrown away on purpose: its × (`close`, the kit's button)
 * or `discard()` before it closes; typing again after either keeps it again (a question that kept the
 * dialog open). `drop()` lets go of it at once (another way chosen) and goes on keeping what comes.
 */
export function keepDraft(dialog, key, snapshot, { close = null, storage = session() } = {}) {
  let done = false;
  let discarding = false;
  const save = () => {
    if (done || !key) return;
    discarding = false;
    const value = snapshot();
    if (value == null) dropDraft(key, storage);
    else writeDraft(key, value, storage);
  };
  dialog.addEventListener('input', save);
  dialog.addEventListener('change', save);
  // Heard before the dialog closes, or after where it closes at once (its × closes it first).
  const discard = () => {
    if (dialog.open) discarding = true;
    else dropDraft(key, storage);
  };
  close?.addEventListener('click', discard);
  dialog.addEventListener('close', () => {
    if (discarding) dropDraft(key, storage);
    done = true;
  });
  return {
    save,
    discard,
    drop: () => dropDraft(key, storage),
    sent: () => {
      done = true;
      dropDraft(key, storage);
    },
  };
}
