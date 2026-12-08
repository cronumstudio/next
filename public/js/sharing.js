/**
 * Sharing a project, on screen: the kit's share dialog (suite share.js) on Next's routes
 * (server/project-sharing.js), the invitations waiting for an answer first in the sidebar (the kit's
 * cards, as in every module), the mark a shared project carries, and its public page's link
 * (server/public-page.js).
 *
 * All of it needs the server: offered, accepted or taken back without signal, it says so and
 * nothing is kept for later, unlike a step logged (offline.js).
 */
import { api, errorMessage, Offline } from '../suite/api.js';
import { publicDialog as kitPublicDialog } from '../suite/public-page.js';
import { invitationCards } from '../suite/invitation.js';
import { t } from '../suite/i18n.js';
import { icon } from '../suite/icons.js';
import { toast } from '../suite/ui.js';
import { state, reload, notify } from './state.js';
import { place } from './place.js';
import { el, projectColor } from './util.js';

const fail = (err) => toast(errorMessage(err), { error: true });

/** Without signal: an invitation is answered only with the server (its buttons greyed out). */
export const offline = () => state.offline || globalThis.navigator?.onLine === false;

/**
 * Who has the project, and, for its owner, inviting someone by email, changing what each may do
 * and taking it back; whoever it was shared with sees who has it and may leave it. The dialog's
 * code (with the kit's people.js) comes when it first opens, not with Next's start.
 */
export async function openShare(project) {
  let shareDialog;
  try {
    ({ shareDialog } = await import('../suite/share.js'));
  } catch {
    // Its code didn't come: no signal, and nothing of sharing works without it anyway.
    fail(new Offline());
    return;
  }
  const outcome = await shareDialog({
    name: project.name,
    base: `/api/projects/${project.id}`,
    me: state.user?.id ?? null,
    people: '/api/sharing/people',
    hint: t('share.hint'),
  });
  if (outcome === 'left') {
    toast(t('kit.share.left', { name: project.name }));
    place.hash = '#/';
  }
  await reload().catch(() => {});
}

/* ------------------------------- invitations ------------------------------- */

/**
 * Accepts or declines an invitation, then the board again (with the project, if accepted). One
 * that is gone meanwhile (taken back, or its project deleted: 404) leaves the sidebar at once,
 * saying so, instead of staying there to be pressed again.
 */
async function answer(invitation, accept) {
  const { project } = invitation;
  // Drawn without it now: declined, the board itself didn't change, and reload() draws nothing
  // that says the same.
  const drop = () => {
    state.invitations = (state.invitations || []).filter((i) => i.project?.id !== project.id);
    notify();
  };
  if (offline()) {
    toast(t('kit.offline.actions'), { error: true });
    notify();
    return;
  }
  try {
    if (accept) await api.post(`/api/projects/${project.id}/accept`, {});
    else await api.delete(`/api/projects/${project.id}/shares/${state.user.id}`);
    drop();
    toast(t(accept ? 'invite.accepted' : 'invite.declined', { name: project.name }));
    await reload();
  } catch (err) {
    if (err?.status === 404) {
      drop();
      toast(t('errors.no_pending_invitation'), { error: true });
      return;
    }
    fail(err);
  }
}

/**
 * The invitations waiting for an answer, first in the sidebar (sidebar.js): the kit's cards (suite
 * invitation.js, docs/web-kit.md rule 10), whose, which, in its colour or with its emoji, and what
 * accepting it gives. Without signal they stay in sight with their buttons greyed out and a line
 * saying why. → null with none.
 */
export function invitationsBlock() {
  const waiting = state.invitations || [];
  return invitationCards(waiting.map((invitation) => ({
    from: invitation.owner, name: invitation.project.name, icon: invitation.project.icon || null,
    color: `var(--hue-${projectColor(invitation.project)})`, permission: invitation.permission,
    onAccept: () => answer(invitation, true),
    onDecline: () => answer(invitation, false),
  })), { offline: offline() });
}

/* ------------------------------- the mark ------------------------------- */

/**
 * What a project's card says of its sharing: of one shared with the person, whose it is (and
 * that it is to follow only); of their own, how many it is shared with, and a globe when its
 * public page is on.
 */
export function sharedMark(project) {
  if (project.role && project.role !== 'owner') {
    return el('span', { class: 'shared-mark', title: t(project.role === 'view' ? 'share.byView' : 'share.by', { name: project.owner?.name ?? '' }) },
      icon('users'), el('span', { text: project.owner?.name ?? '' }),
      project.role === 'view' ? el('span', { class: 'shared-mark__view', text: t('share.viewOnly') }) : null);
  }
  const marks = [];
  if (project.shared) {
    marks.push(el('span', { class: 'shared-mark', title: t('share.with', { n: project.shared }) }, icon('users'), el('span', { text: String(project.shared) })));
  }
  if (project.public_url) marks.push(el('span', { class: 'shared-mark', title: t('kit.public.on') }, icon('globe')));
  return marks.length ? el('span', { class: 'shared-marks' }, ...marks) : null;
}

/* ------------------------------ public page ------------------------------ */

/**
 * The project's public page, for its owner (server/public-page.js): the kit's dialog (suite
 * public-page.js), with what a project's page shows and hides in Next's words. It reads where the
 * page stands without changing it (turned off on another device, the board's copy may still have
 * its link), and each turn reloads the board, whose head shows it on or off.
 */
export function publicDialog(project) {
  return kitPublicDialog({
    base: `/api/projects/${project.id}/public`,
    name: project.name,
    url: project.public_url || null,
    words: { what: 'public.what', shows: 'public.shows', hides: 'public.hides', onText: 'public.onText', embedText: 'public.embedText' },
    onChange: () => { reload().catch(() => {}); },
    parent: place.root,
  });
}
