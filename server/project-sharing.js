/**
 * Sharing a project: suite-core's engine (suite/sharing.js, the same as Tasks'
 * lists and Notes' notebooks) with Next's own rules.
 *
 * A project is offered, not imposed: it reaches whoever it was offered to only
 * when they accept it, to follow it (view: the board, every step and the next
 * one) or to log on it too (edit: steps, branches, its status; never deleting
 * it nor sharing it). Only its owner offers, changes and takes back; whoever
 * received it may decline it or, later, leave it. Who may do what is store.js's
 * (getProject with `need`); the plan's cap and what a plan keeps stay the owner's.
 *
 *   GET    /api/projects/:id/shares          who has it            → { role, owner, shares }
 *   POST   /api/projects/:id/shares          { email | user_id, permission } → { share, invited }
 *   PATCH  /api/projects/:id/shares/:userId  { permission }        → their share
 *   DELETE /api/projects/:id/shares/:userId  take back, decline, leave → { ok: true }
 *   POST   /api/projects/:id/accept          take it up            → the project, as the board has it
 *   GET    /api/invitations                  what waits for an answer → { invitations }
 *   GET    /api/sharing/people               the share dialog's chips → { people }
 *
 * By email, the offer waits under the address it went to (next_address_offers), whether an
 * account has that address or not (a pending share looks the same either
 * way): its owner sees the same pending row, by the address, with a negative id —the offer's,
 * never an account's, which would tell there is one—, and PATCH and DELETE …/shares/-<id> change
 * it or take it back. Whoever signs up with that address later, once it is confirmed, finds the
 * invitation (claimAddressOffers). Accepted, the account shows by its name. The engine keeps them
 * (suite-core sharing.js `addressOffers`): one goes only when the invitation it brought is answered
 * or taken back, never because of anything else its account does. The offers outlive
 * a hand-over (store.js handOverSharedProjects) and keep who made them (invited_by): whoever
 * inherits the project sees their addresses masked, m•••@example.com.
 *
 * By id (a chip) one offers only to one's people, and they show by their name, waiting or
 * accepted, to whoever owns it or inherits it: never their email (suite-core 0.260.0, the
 * kind's `addresses`). An account waiting behind an offer by address is named by that offer only:
 * by its own id, PATCH and DELETE answer 404, as for a share that isn't there.
 *
 * The notice of a new offer: the suite's invitation email (share-mail.js, kind `plan`) always,
 * and a push too to whoever has a device that takes it; once a day per pair (the brake).
 */
import { createSharing, createAddressOffers } from './suite/sharing.js';
import { createShareBrake } from './suite/share-brake.js';
import { get, all, run } from './db.js';
import { readJson, sendJson, notFound, idOrNull } from './http-utils.js';
import { requireUser } from './auth.js';
import { getProject, projectDetail } from './store.js';
import { publish } from './events.js';
import { entitlements } from './entitlements.js';
import { textsFor } from './i18n.js';
import { suite } from './platform.js';
import { shareNotices } from './suite/share-mail.js';

const projectOf = (id) => get('SELECT * FROM next_projects WHERE id = ?', id);
const userOf = (id) => get('SELECT * FROM users WHERE id = ?', id);

/** Where an invitation's button and push take: Next, which in a host is already its mount (…/next). */
const appUrl = () => `${String(suite.config.install.baseUrl || '').replace(/\/+$/, '')}/`;

/* -------------------------------- notices -------------------------------- */

/**
 * The suite's invitation email (share-mail.js, kind `plan`): in their language, in Cronum Work's
 * clothes, with a button to answer it; the same to an address nobody has an account with, in the
 * language of whoever offered it, which the suite sends once per address and person within the
 * day's limits, never to an address that blocked them; and the push to their devices in the kit's
 * words, tagged by the project (`share-next-<id>`), so a second invitation doesn't replace the first.
 */
const NOTICES = shareNotices({
  suite, get, texts: (user) => textsFor(null, user).t, url: appUrl,
  kinds: { project: { mail: 'plan', tag: (project) => `share-next-${project.id}` } },
});

/** The push alone, for whoever asks with a project. */
export const pushInvitation = (notice) => NOTICES.push({ ...notice, kind: 'project' });

/* ---------------------------- offers by address ---------------------------- */

/** Where an offer by email waits (see the top of the file): suite-core's offers by address over next_address_offers. */
const OFFERS = createAddressOffers({
  db: { get, all, run }, table: 'next_address_offers',
  kinds: { project: { key: 'project_id', shares: 'next_project_shares', things: 'next_projects' } },
});

/* --------------------------------- the kind -------------------------------- */

/**
 * Something the person sees changed in their invitations or in who has a project: their tabs
 * reload. For nobody (an offer by address without an account behind it) it still goes, to the
 * project's people or to nobody, as for an account: the channel numbers every notice, and its
 * owner got one less for an address nobody has, which told which addresses have an account.
 */
const tell = (userId, projectId = null) => publish({ userId, projectId });

const KINDS = {
  project: {
    table: 'next_project_shares', key: 'project_id',
    owner: { join: 'JOIN next_projects t ON t.id = s.project_id', column: 't.owner_id' },
    // Where its offers by email wait (offers by address, above), kept by the engine and shown in the
    // owner's list: every account by its name, never its email, to whoever offers or inherits.
    addressOffers: OFFERS,
    // Which offers were made by picking the person (migration 17): an offer by email to someone who
    // has it already waits under the address, and one by id isn't hidden behind it (sharing.js).
    byId: 'by_id',
    own: (userId, id) => getProject(userId, id, 'owner'),
    read(userId, id) {
      const project = getProject(userId, id, 'view');
      return { thing: project, role: project.owner_id === userId ? 'owner' : 'member', ownerId: project.owner_id };
    },
    offered({ userId, thing, targetId }) {
      tell(userId, thing.id);
      tell(targetId);
    },
    changed({ userId, thing, targetId }) {
      tell(userId, thing.id);
      tell(targetId, thing.id);
    },
    // Its owner takes it back from anyone; anyone else, only from themselves (declining, leaving).
    leaving(userId, id, targetId) {
      const project = projectOf(id);
      if (!project) throw notFound('project_not_found');
      if (targetId !== userId) getProject(userId, id, 'owner');
      return { thing: project, ownerId: project.owner_id };
    },
    // Told while they still have it: afterwards their tabs would not hear of it.
    removing: ({ userId, thing }) => tell(userId, thing.id),
    removed({ userId, thing, ownerId, targetId }) {
      tell(targetId, thing.id);
      tell(ownerId, thing.id);
      tell(userId);
    },
    pending(userId, id) {
      const project = projectOf(id);
      if (!project) throw notFound('no_pending_invitation');
      return project;
    },
    accepted({ userId, thing }) {
      tell(userId, thing.id);
      return projectDetail(userId, thing.id, { entriesLimit: 40 });
    },
    invitation: {
      select: 'p.id, p.name, p.color, p.icon', join: 'JOIN next_projects p ON p.id = s.project_id', owner: 'p.owner_id',
      shape: (row) => ({ project: { id: row.id, name: row.name, color: row.color, icon: row.icon } }),
    },
  },
};

export const sharing = createSharing({
  // Every offer, change, withdrawal and leave goes in /admin › Activity. suite.audit is
  // read when a line is written: it may not be there yet while this file loads. Kits before 0.290.0 ignore it.
  audit: { record: (entry) => suite.audit?.record(entry) },
  module: 'next',
  db: { get, all, run },
  // In Cronum Work, the install's one brake for every module's offers.
  brake: suite.shareBrake ?? createShareBrake(),
  notify: NOTICES,
  hasPush: (userId) => (suite.push?.subscriptionsOf?.([userId]) || []).length > 0,
  requirePlan: (userId) => entitlements.require(userOf(userId), 'sharing'),
  codes: { noTarget: 'share_email_required' },
  kinds: KINDS,
});

/* ---------------------------------- flows ---------------------------------- */

/** Offers a project (`{ email | user_id, permission }`), or changes the permission of someone it was offered to. */
export const shareProject = (userId, projectId, body) => sharing.share('project', userId, projectId, body);

/** Who has a project: its owner and each person it was offered to, those waiting by their address. */
export const sharesOf = (userId, projectId) => sharing.list('project', userId, projectId);

/**
 * A new permission; a negative id is an offer by address (the engine's): counted as one made again
 * before anything changes, whether an account waits behind it or none, which takes it too. → their
 * row, as the owner's list shows it.
 */
export const setSharePermission = (userId, projectId, targetId, permission) => sharing.setPermission('project', userId, projectId, targetId, permission);

/**
 * Takes back, declines or leaves. A negative id is an offer by address (the engine's): with an
 * account waiting behind it, taken back as any share is; with none, the row alone and the same
 * notices for nobody.
 */
export const removeShare = (userId, projectId, targetId) => sharing.remove('project', userId, projectId, targetId);

/** Takes up an invitation. → the project, as the board has it. */
export const acceptProject = (userId, projectId) => sharing.accept('project', userId, projectId);

/** What was offered to the person that they have not answered yet, newest first. */
export function invitationsOf(userId) {
  sharing.claimAddressOffers(userId);
  return sharing.pending(userId);
}

/**
 * Everything the person shares and everything shared with them, for Settings › Sharing (the kit's
 * shared.js, as Tasks' and Notes' have it). `mine`: each project of theirs offered to anyone,
 * accepted or not (by address too), with who has it, as the share dialog shows them to its owner;
 * `with_me`: every project offered to them, answered or not, with whose it is and what it lets
 * them do. A project is { kind: 'project', id, name, color, icon }.
 */
export function sharingOverview(userId) {
  sharing.claimAddressOffers(userId);
  const item = (p) => ({ kind: 'project', id: p.id, name: p.name, color: p.color ?? null, icon: p.icon || null, path: null });
  const mine = all(`SELECT * FROM next_projects p WHERE p.owner_id = ?
      AND (EXISTS (SELECT 1 FROM next_project_shares s WHERE s.project_id = p.id)
        OR EXISTS (SELECT 1 FROM next_address_offers o WHERE o.project_id = p.id))
    ORDER BY p.name COLLATE NOCASE, p.id`, userId)
    .map((p) => ({
      ...item(p),
      people: sharesOf(userId, p.id).shares.map(({ user, permission, accepted }) => ({ user, permission, accepted: Boolean(accepted) })),
    }));
  const withMe = all(`SELECT p.*, s.permission AS offered, s.accepted FROM next_project_shares s
      JOIN next_projects p ON p.id = s.project_id
    WHERE s.user_id = ? ORDER BY s.accepted, p.name COLLATE NOCASE, p.id`, userId)
    .map((p) => ({
      ...item(p), owner: sharing.personOf(p.owner_id), permission: p.offered === 'edit' ? 'edit' : 'view', accepted: Boolean(p.accepted),
    }));
  return { mine, with_me: withMe };
}

/**
 * The people one shares with, for the share dialog's chips: not whoever one only offered
 * something to —an offer not accepted makes nobody known, as in Notes and Tasks—, else a chip
 * would show up only for an address with an account.
 */
export const knownPeople = (userId) => sharing.peopleOf(userId);

/* ---------------------------------- routes --------------------------------- */

/** An id in the path; a share's may be negative (an offer by address). */
function pathId(ctx, name, { negative = false } = {}) {
  const raw = Number(ctx.params[name]);
  if (negative && Number.isSafeInteger(raw) && raw < 0) return raw;
  const id = idOrNull(ctx.params[name], name);
  if (!id) throw notFound();
  return id;
}

export function shareRoutes(api) {
  api.get('/api/projects/:id/shares', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, sharesOf(user.id, pathId(ctx, 'id')));
  });
  api.post('/api/projects/:id/shares', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, shareProject(user.id, pathId(ctx, 'id'), {
      email: body.email, user_id: body.user_id, permission: body.permission,
    }));
  });
  api.patch('/api/projects/:id/shares/:userId', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    sendJson(ctx.res, 200, setSharePermission(user.id, pathId(ctx, 'id'), pathId(ctx, 'userId', { negative: true }), body.permission));
  });
  api.delete('/api/projects/:id/shares/:userId', async (ctx) => {
    const user = requireUser(ctx);
    removeShare(user.id, pathId(ctx, 'id'), pathId(ctx, 'userId', { negative: true }));
    sendJson(ctx.res, 200, { ok: true });
  });
  api.post('/api/projects/:id/accept', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, acceptProject(user.id, pathId(ctx, 'id')));
  });
  api.get('/api/invitations', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, { invitations: invitationsOf(user.id) });
  });
  // Everything shared, both ways: Settings › Sharing.
  api.get('/api/sharing', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, sharingOverview(user.id));
  });
  api.get('/api/sharing/people', async (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, { people: knownPeople(user.id) });
  });
}
