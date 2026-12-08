/**
 * Where Next is: on its own page (boot.js) the page's address is its, and its routes are the
 * page's hash; in a window of Cronum Work's one-document shell, beside other modules that have
 * routes of their own, its route is the window's (the `ctx` the shell gives mount()). Every route
 * read and every move goes through here (the kit's createPlace) instead of `location` and
 * `history`, so two modules in one document don't fight over the one hash.
 *
 * A route is written as the hash it is on its own: `#/p/12`, `#/overview`, '' for the board.
 */
import { createPlace } from '../suite/mount.js';

/** The window's route as Next last knew it, in the shell's page: what it moved to or was sent to. */
let known = '';
/** Who wants to know when the route changes in a window: on its own the page's `hashchange` tells them. */
const watchers = new Set();

/** The route moved under it (the shell's Back, a link from another window): told once per change. */
function moved(route) {
  if (route === known) return;
  known = route;
  for (const fn of watchers) fn(route);
}

const here = createPlace({
  hash: true,
  reload: true,
  own: {
    /** The route: `#/p/12`. */
    get hash() { return here.place.embedded ? known : here.route(); },
    /** Goes to a route, as a new step back can undo. */
    set hash(hash) {
      here.navigate(hash);
      // In a window the shell is told, for its address and its Back; Next follows it at once, as `hashchange` would.
      if (here.place.embedded) moved(hash);
    },
    /** The route says something else, with no step back to it and no change of view (openFromRoute). */
    replace(hash) {
      if (here.place.embedded) known = hash;
      here.navigate(hash, { replace: true });
    },
    /** Called whenever the route changes, until `signal` aborts. */
    watch(fn, { signal } = {}) {
      if (!here.place.embedded) {
        here.onRoute(fn, { signal });
        return;
      }
      if (signal?.aborted) return;
      watchers.add(fn);
      signal?.addEventListener('abort', () => watchers.delete(fn), { once: true });
    },
    /**
     * The shell sends the window somewhere (the handle's `open(route)`): the route is followed as
     * one Next moved to itself, and the shell is told only if it doesn't know yet.
     */
    open(route) {
      if (!here.place.embedded) {
        here.navigate(route);
        return;
      }
      if (here.route() !== route) here.navigate(route);
      moved(route);
    },
    /**
     * Whether newer code took over the page in Cronum Work (the shell's `ctx.lateCode()`, which then
     * shows its notice of the new version): a module imported now would come from the new copy and
     * meet the old ones already in memory, so what Next loads late (Settings) waits for that reload.
     * Never on its own page, nor with a shell from before it.
     */
    get lateCode() { return here.lateCode(); },
    /** Another module's Settings sent the person to one of Next's sections (`?settings=`), on its own page. */
    get asksSettings() { return !here.place.embedded && new URL(window.location.href).searchParams.has('settings'); },
  },
});

/**
 * `place`: the route and its moves above, and the kit's `embedded`, `root`, `services`, `active`,
 * `retitle()` and `reload()` (the page again, as at the start: the only way back to the sign-in
 * once the session is gone).
 */
export const { place } = here;

/**
 * Set by mount(): `context` is null on its own page, the shell's ctx in one of its windows. The
 * shell's route changes (`onRoute`) are listened to until its signal aborts.
 */
export function placeIn(where, context = null, { signal } = {}) {
  here.placeIn(where, context, { signal });
  watchers.clear();
  known = context ? here.route() : '';
  if (context) here.onRoute((route) => moved(String(route ?? '')), { signal });
}
