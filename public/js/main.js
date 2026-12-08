/**
 * Application start-up: language, session, routes and rendering.
 *
 * The frame, sign-in, Settings, the live channel and the new-version notice
 * are the suite's web kit (/suite/); what is Next's own is drawn inside it:
 * the board, the project view with its line of steps, and the overview.
 *
 * Importing it does nothing: mount() draws Next into a root, the page's body on its own
 * (boot.js) or a window of Cronum Work's one-document shell, and what it answers takes it
 * away again. Everything it starts on the page goes with that: listeners, timers, the live
 * channel and what it hung in its root.
 */
import { API, SessionExpired, errorMessage, dropEarly } from './api.js';
import {
  state, subscribe, reload, applyLive, device, placeKept, forgetDevice, refreshNav, placeNav, NAV_KEY, setQueued,
  isComplete, loadWholeProject, refreshInvitations, notify, readFirst,
} from './state.js';
import { viewKey } from './device.js';
import { isTemp } from './changes.js';
import { dropDrafts } from './drafts.js';
import { loadLanguage, changeLanguage, savedLanguage, currentLanguage, t, reportLanguage } from '../suite/i18n.js';
import { renderBoard } from './board.js';
import { renderProject } from './project.js';
import { renderOverview } from './overview.js';
import { renderSearch } from './search.js';
import { renderNav, navStale, initSidebarDrag, groupDialog } from './sidebar.js';
import { logStepDialog, stepCard, branchCard, entryDialog, refreshLinks } from './dialogs.js';
import { closeBubble, settleBubble, attachGraph } from './graph.js';
import { toast, projectTitle } from './util.js';
import {
  openOutbox, closeOutbox, loadQueued, adopt, sendWaiting, dropQueued, watchSignal, unsent,
} from './offline.js';
import { confirmDialog, offlineBanner } from '../suite/ui.js';
import { createShell } from '../suite/shell.js';
import { redrawInPlace } from '../suite/drag.js';
import { signIn, signOut, confirmEmailFromLink } from '../suite/signin.js';
import { connectLive } from '../suite/live.js';
import { reportTimeZone } from '../suite/time-zone.js';
import { applyAppTheme, followSystemTheme, watchAppVersion } from '../suite/app-start.js';
import { drawableFor } from '../suite/local.js';
import { place, placeIn } from './place.js';

/**
 * For Cronum Work's shell while Next is not on screen (never mounted, or paused):
 * `refreshDevice({ user, events = null })` brings the device's copy up to date, drawing nothing.
 */
export { refreshDevice } from './fresh.js';

export const APP = { id: 'next', name: 'Next', icon: '/icons/favicon.svg?v=2' };

// In Cronum Work, another module's Settings may send the person here, to one of Next's sections
// (`?settings=`): read off the address as it mounts, opened once the session has started.
let askedSettings = null;

/* --------------------------------- session -------------------------------- */

/**
 * What this install is like, asked once: how people sign in, who may sign up,
 * whether mail leaves the server and the shortest password. Without network
 * the usual is assumed. Asked the first time something needs it (the sign-in
 * screen, Settings), not on every start.
 */
let configAsking = null;
async function installConfig() {
  if (!state.config) {
    configAsking ??= API.authConfig().then((config) => { state.config = config; }, () => {}).finally(() => { configAsking = null; });
    await configAsking;
  }
  return state.config || {};
}

/**
 * Leaves `data-theme` always resolved to "light" or "dark", never "system", and saves it as
 * `next.theme` so the <head> script gets it right on the next start, the kit's way
 * (app-start.js). In Cronum Work the page's theme is the shell's, the same in every window: a theme
 * chosen in Next's Settings is told to it. The account's own Next applies only on its own page: in
 * a window the shell has it already, at its start and whenever the account changes.
 */
const applyTheme = (theme) => applyAppTheme('next', theme, place);

/* ---------------------------------- frame --------------------------------- */

/**
 * The kit's frame, with the sidebar as in the rest of the suite (sidebar.js): the overview, then
 * the projects, loose or in the person's groups. A project is Next's collection, as a notebook is
 * Notes': a new one, or a new group, is made at the sidebar's foot, which has no trash (Next has
 * none). A step is the item: "Log progress" is the floating button, at every width. Built again
 * when the language changes, so its labels follow.
 */
let shell = null;
let live = null;
let updates = null;
/** The sidebar's drags (sidebar.js), made again with the frame. */
let sidebarDrag = null;

/** What the sidebar asks of the rest of Next: a new project, in a group when made from its menu. */
const navActions = { newProject: ({ groupId = null } = {}) => logStepDialog({ fresh: true, groupId }) };
/** Settings while they are open: they go with Next if it is taken away. */
let settingsOpen = null;
/**
 * Next while it is mounted: its signal takes away every listener, timer and observer it started.
 * What an earlier mount left on its way (a session still being asked for) checks it is still this
 * one before drawing anything.
 */
let mounted = null;
/**
 * Put away by the shell (a hidden window, a resize under way): what changes is drawn on resume().
 * `stale`: something is to be drawn again; `heard`: a live notice came, or the page came back to the
 * foreground, and nothing was asked for: the shell keeps the device's copy up to date meanwhile
 * (fresh.js), and the open view is asked for once, on resume.
 */
let paused = null;
/** What the last mount() answered. */
let lastMount = null;
/** The name the shell last heard for the window (viewTitle): told again only when it changes. */
let titled = null;

function buildShell() {
  if (!mounted) return;
  shell?.destroy?.();
  shell?.element.remove();
  shell = createShell({
    panes: 'single',
    app: APP,
    create: { label: t('actions.log'), onClick: newStep },
    // A project or a group, at the sidebar's foot as every module makes its collections.
    foot: {
      create: {
        items: () => [
          { label: t('project.new'), iconName: 'plus', onClick: () => navActions.newProject() },
          { label: t('kit.group.new'), iconName: 'folder', onClick: () => groupDialog() },
        ],
      },
    },
    // Its projects, branches and steps, found as one types (the results are a view of their own).
    // Told by the kit as every module's search (a moment after the last key, at once with Enter).
    search: { label: t('search.label'), onSearch: (text) => searchFor(text) },
    // «n», the kit's in every module: a new step.
    onNew: newStep,
    onSettings: (start) => settings(start),
    // The lines of steps and the overview's timeline are drawn to the width.
    onFold: () => render(),
    // Its window in Cronum Work, without the rail of modules, the account or the version notice,
    // which the shell has once for every window; the page's body on its own.
    root: place.root,
    embedded: place.embedded,
  });
  sidebarDrag?.destroy();
  sidebarDrag = initSidebarDrag(shell.nav);
  navStale();
  // The views keep their own padding and the room the floating button needs.
  shell.list.classList.add('main-area');
  shell.setLive(live?.state || 'closed');
  render();
  // A new shell: the banner drawn in it, even with the words of the last one.
  paintOffline(true);
}

/* --------------------------------- search --------------------------------- */

/** The route the search was started from: where emptying it goes back to. */
let searchedFrom = '#/';

/**
 * The results of `text` in the main pane, at `#/search/<text>`: started from another view it is a
 * new step back can undo, and what is typed after only changes that step, so Back leaves the search
 * in one go and comes back to it from a result. Emptied, it goes back to where the search started.
 */
function searchFor(text) {
  if (!mounted) return;
  const query = text.trim();
  const searching = state.route.view === 'search';
  if (!query) {
    if (!searching) return;
    place.replace(searchedFrom);
    onRouteChange();
    return;
  }
  const route = `#/search/${encodeURIComponent(query)}`;
  if (!searching) {
    searchedFrom = place.hash || '#/';
    place.hash = route;
  } else if (query !== state.route.query) {
    place.replace(route);
    onRouteChange();
  }
}

/** The field says what the results are of, and is empty away from them; never changed under the typing. */
function paintSearchField() {
  const field = shell?.search;
  if (!field || field === document.activeElement) return;
  const query = state.route.view === 'search' ? state.route.query : '';
  if (field.value !== query) field.value = query;
}

/** In a project view, the button opens the card of its main line (or its first open branch). */
function newStep() {
  const p = state.route.view === 'project' ? state.project : null;
  const open = p?.branches?.filter((b) => b.status === 'open') || [];
  const branch = open.find((b) => b.is_main) || open[0];
  if (p && !p.notFound && branch) stepCard({ project: p, branch });
  else logStepDialog();
}

async function settings(start = null) {
  // Newer code took over the page (Cronum Work): Settings would load from it against the old kit in
  // memory and fail without a word. The shell's notice of the new version is on screen instead.
  if (place.lateCode) return;
  const [{ openNextSettings }] = await Promise.all([import('./settings.js'), installConfig()]);
  if (!mounted) return;
  settingsOpen = openNextSettings({
    app: APP, start, live, updates, applyTheme,
    // In Cronum Work the kit tells the shell, which changes it in every window.
    setLanguage: async (lang) => {
      await changeLanguage(lang);
      buildShell();
    },
    onSignOut: () => leave(),
    signal: mounted.signal,
  });
}

async function leave() {
  // Changes made without signal that never reached the server go with the session: asked first.
  // In Cronum Work the kit goes through the shell's way out, which asks counting every module's.
  if (!place.embedded && state.pending && !await confirmDialog(t('signOut.pending'), { confirm: t('kit.account.signOut'), parent: place.root })) return;
  await signOut({
    ask: place.embedded,
    // Once the server has heard: without a signal the session still counts there, and so does the device's copy.
    before: async () => {
      live?.stop();
      await dropQueued();
      // Whoever signs in next on this device doesn't see this person's projects, not even for a moment.
      await forgetDevice({ close: true });
      // Nor what they were writing in a dialog (drafts.js), kept in this tab.
      dropDrafts();
    },
  });
}

/* --------------------------------- routes --------------------------------- */

/**
 * Hash routes, so the phone's back button works without the server having to
 * know anything about them:
 *   #/          overview, its lines: every project's line (the board)
 *   #/overview  overview, its summary: stuck paths, the timeline and the steps taken
 *   #/p/12      project view, its lines
 *   #/p/12/summary  …its summary
 *   #/p/12/b/7  …with the card of branch 7 open
 *   #/p/12/s/30 …with the step entry 30 proposed: its card while it is pending, the entry after
 *   (the addresses links in Cronum Work open, suite-core links.js and server/cards.js)
 *   #/search/x  what the sidebar's search finds for "x"
 */
const VIEWS = {
  board: renderBoard,
  project: renderProject,
  overview: renderOverview,
  search: renderSearch,
};

/** The text of a search's route; a malformed one is taken as it is. */
function searchText(raw) {
  try { return decodeURIComponent(raw).trim(); } catch { return raw.trim(); }
}

function readRoute() {
  const route = place.hash.replace(/^#/, '');
  // A project made on this device and not sent yet has a provisional id (offline.js) until it is.
  const project = route.match(/^\/p\/(\d+|tmp-[\w-]+)(?:\/([bs])\/(\d+)|\/(summary))?/);
  if (project) {
    const id = /^\d+$/.test(project[1]) ? Number(project[1]) : project[1];
    return {
      view: 'project', id, tab: project[4] ? 'summary' : 'lines',
      ...(project[2] ? { open: { kind: project[2], id: Number(project[3]) } } : {}),
    };
  }
  const search = route.match(/^\/search\/(.+)/);
  if (search && searchText(search[1])) return { view: 'search', id: null, query: searchText(search[1]) };
  if (route.startsWith('/overview')) return { view: 'overview', id: null };
  return { view: 'board', id: null };
}

function onRouteChange() {
  // Somewhere else now: what was being typed doesn't take the person back to the search.
  const next = readRoute();
  const changed = next.view !== state.route.view || next.id !== state.route.id || next.query !== state.route.query
    || next.tab !== state.route.tab;
  state.route = next;
  if (changed && next.view === 'project' && state.project?.id !== next.id) state.project = null;
  closeBubble();
  render();
  if (changed && shell) shell.list.scrollTop = 0;
  reload().then(openFromRoute).catch(onError);
}

/**
 * A branch's card or a step, asked for in the address (a link from another module): opened once
 * the project is in, and the address goes back to the project's, so closing it leaves the view.
 */
function openFromRoute() {
  const { open, id } = state.route;
  const p = state.project;
  if (!mounted || !open || !p || p.notFound || p.id !== id) return;
  state.route = { view: 'project', id, tab: 'lines' };
  place.replace(`#/p/${id}`);
  const branches = p.branches || [];
  const branch = open.kind === 'b'
    ? branches.find((b) => b.id === open.id)
    : branches.find((b) => b.status === 'open' && b.tip?.id === open.id);
  if (branch) {
    // A finished branch is a chip on the line, and opens as one.
    if (branch.status === 'open') stepCard({ project: p, branch });
    else branchCard({ project: p, branch });
    return;
  }
  const entry = (p.entries || []).find((e) => e.id === open.id);
  if (entry) entryDialog(p, entry);
  // An earlier step than the view's latest entries: its whole history, and the step from it.
  else if (!isComplete(p)) {
    loadWholeProject().then((whole) => {
      const found = mounted && whole?.id === id && state.route.view === 'project' && state.route.id === id
        ? (whole.entries || []).find((e) => e.id === open.id) : null;
      if (found) entryDialog(whole, found);
    }).catch(onError);
  }
}

/* -------------------------------- rendering ------------------------------- */

function render() {
  if (!shell) return;
  if (paused) {
    paused.stale = true;
    return;
  }
  const { view } = state.route;
  // The overview's entry while it is open, a project's while it is; the search's results are neither's.
  renderNav(shell, navActions);
  paintSearchField();
  // Each view starts with the kit's head (shell.head), which says where one is. It is drawn
  // again on every change, also when another assistant logs a step (a live notice): the kit
  // keeps it scrolled where it was (redrawInPlace, drag.js), the board makes again only the
  // projects that changed and a line drawn again stays where it was slid to (board.js, graph.js);
  // another view starts at its top (onRouteChange).
  redrawInPlace(shell.list, () => (VIEWS[view] || renderBoard)(shell.list, shell.head));
  // The detail of a dot whose line was drawn again doesn't stay open over something else.
  settleBubble();
  paintOffline();
  retitle();
}

/** The window's name changed (the language, the view, the project once it loads): the shell's tab follows. */
function retitle() {
  const title = viewTitle();
  if (title === titled) return;
  titled = title;
  place.retitle();
}

/* --------------------------------- notices -------------------------------- */

/**
 * Offline, Next shows what it last loaded of each view (device.js), and the changes made since,
 * kept on the device (offline.js): said in the kit's banner (offlineBanner, the same in every
 * module), with how many wait and a discreet "Try again". Back online, while they are being sent,
 * how many are left, and a notice once they all arrived. Made on mounting, gone on putting Next away.
 */
let signalBanner = null;
function paintOffline(again = false) {
  if (state.offline) watchSignal();
  signalBanner?.paint(again);
}
function watchOffline(signal) {
  signalBanner = offlineBanner({
    shell: () => shell,
    // With a signal they go once the server said whose they are (startSession): not «being sent» before.
    pending: () => (state.confirmed || state.offline || navigator.onLine === false ? unsent() : 0),
    offline: () => state.offline,
    retry: refresh,
    // Said arrived only once they can go: back online before that, none «waiting» isn't all sent.
    announce: () => state.confirmed,
  });
  signal.addEventListener('abort', () => { signalBanner?.stop(); signalBanner = null; });
}

/**
 * An installed app has no reload button, so without a notice an old version
 * of the code could be in use for days without anyone knowing. The banner
 * stays until it is acted on or closed, and comes back on the next round.
 */
function watchVersion() {
  updates = watchAppVersion({ app: APP, show: (id, options) => shell?.showBanner(id, options) });
}

/**
 * The account as it is now, after it changed elsewhere (event: account):
 * whatever is open that shows it repaints itself on `next:user`. Signed out
 * everywhere, the sign-in screen.
 */
async function refreshUser() {
  try {
    const { user } = await API.me();
    if (!user) throw new SessionExpired();
    state.user = user;
    // Chosen on another device: Settings saves the theme in the account.
    if (user.theme && !place.embedded) applyTheme(user.theme);
    device.remember(user);
    window.dispatchEvent(new CustomEvent('next:user'));
  } catch (err) {
    if (err instanceof SessionExpired) onError(err);
  }
}

/**
 * The view's name for the shell's window: the project open, or the board or the overview. None
 * before the frame is drawn, in the person's language: the shell names the window after Next.
 */
function viewTitle() {
  if (!shell) return null;
  const { view } = state.route;
  if (view === 'project') return state.project?.name ? projectTitle(state.project) : APP.name;
  if (view === 'search') return t('search.title');
  return t('nav.overview');
}

function onError(err) {
  if (err instanceof SessionExpired) {
    // The session ended (signed out everywhere, or it expired): sign in again.
    live?.stop();
    forgetDevice({ close: true }).then(() => place.reload());
    return;
  }
  toast(errorMessage(err), { error: true });
}

/* ------------------------------ interactions ------------------------------ */

function wireInterface({ signal }) {
  place.watch(onRouteChange, { signal });

  // The overview timeline is drawn to the width: when the phone is rotated or
  // the window resized, it is drawn again. Only the width counts; on the phone
  // opening the keyboard changes the height all the time. In Cronum Work the
  // width is its window's, which changes with the columns and the screen alike.
  let redraw = null;
  const widthChanged = () => {
    closeBubble();
    clearTimeout(redraw);
    redraw = setTimeout(() => { if (state.route.view === 'overview') render(); }, 180);
  };
  signal.addEventListener('abort', () => { clearTimeout(redraw); });
  if (place.embedded) {
    let lastWidth = null;
    const box = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (lastWidth !== null && width !== lastWidth) widthChanged();
      lastWidth = width;
    });
    box.observe(place.root);
    signal.addEventListener('abort', () => box.disconnect());
    // Its links are routes of its window, not of the page: `#/p/12` goes there in the window.
    place.root.addEventListener('click', (ev) => {
      const link = ev.target.closest?.('a[href^="#"]');
      if (!link || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      place.hash = link.getAttribute('href');
    }, { signal });
  } else {
    let lastWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      widthChanged();
    }, { signal });
    followSystemTheme('next', { theme: () => state.user?.theme || 'system', signal });
  }

  // When coming back to the app, what is on screen may have been there for
  // hours. The live channel drops when the phone sleeps, so this isn't redundant.
  // Put away in Cronum Work (paused), nobody sees it: resume asks instead, once. It asked for everything in a window nobody looked at, and again when it was shown.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Put away by the shell, it is asked for when it is shown again, once.
    if (paused) paused.heard = true;
    else refresh();
  }, { signal });
  window.addEventListener('online', refresh, { signal });
  // Drawn again too: an invitation's buttons are greyed out without signal (sharing.js).
  window.addEventListener('offline', () => { state.offline = true; paintOffline(); notify(); }, { signal });
  watchOffline(signal);
}

/**
 * The shell's language, the same in every window: changed in another module's Settings (or in
 * the shell's), Next speaks it too and draws its frame again.
 */
async function followLanguage(lang) {
  if (!mounted || !lang || lang === currentLanguage()) return;
  await loadLanguage(lang);
  buildShell();
}

/* --------------------------------- start ---------------------------------- */

// In its root, like everything Next draws: in a window of Cronum Work it goes with the window.
const signInScreen = async () => {
  await installConfig();
  return signIn({ app: { ...APP, tagline: t('app.tagline') }, config: state.config, root: place.root });
};

/**
 * The person's own language, and with the browser's in charge ('auto') the server is told which
 * one it resolved (prefs.lang_seen): what it writes in where no browser takes part, as in every
 * app of the suite. Once per change, and never if they chose a language.
 */
async function speak(user) {
  const language = await loadLanguage(user.prefs?.lang || 'auto');
  reportLanguage(user, language, { send: (body) => API.updateProfile(body) });
  return language;
}

/**
 * The session, with the server's answer of who it is. `drawn`: the frame and the view are on
 * screen already, from this device's copy (drawFromDevice), and are drawn again in place with
 * what the server says: the frame is built again only if the language changed.
 */
async function startSession(user, { drawn = false } = {}) {
  const mine = mounted;
  if (!mine) return;
  state.user = user;
  // The theme saved in the account, the person's on every device; this device's copy
  // (theme.js) only painted the first moment.
  if (user.theme && !place.embedded) applyTheme(user.theme);
  // The server said who it is: from now on what it answers is kept on the device as theirs.
  state.confirmed = true;
  device.remember(user);
  // What was changed here without signal is theirs (or goes), and is sent.
  await adopt(user);
  if (mounted !== mine) return;
  const before = currentLanguage();
  const language = await speak(user);
  if (mounted !== mine) return;
  // The browser's time zone, told once per change (the kit's): "today" on the server is the person's.
  reportTimeZone(user, { send: (body) => API.updateProfile(body) });
  if (!drawn) {
    state.route = readRoute();
    buildShell();
  } else if (language !== before) {
    buildShell();
  }
  await reload();
  if (mounted !== mine) return;
  openFromRoute();
  if (askedSettings) {
    askedSettings.then((asked) => { if (asked) settings(asked); });
    askedSettings = null;
  }
  // Whatever is logged through the MCP (or from the phone) shows up without reloading.
  live = connectLive({
    onChange: (events) => {
      // Put away by the shell: only noted, for resume(); its copy is the shell's to keep (fresh.js).
      if (paused) {
        paused.heard = true;
        return;
      }
      // A link changed (Cronum Work): only the Linked rows on screen read again.
      const links = events.filter((e) => e.event === 'links');
      if (links.length) refreshLinks(links);
      // The rest name the project they touched: only that one is asked for again (state.js).
      if (links.length < events.length) {
        applyLive(events.filter((e) => e.event !== 'links')).catch(onError);
        // A project renamed, paused or shared, a group made on another screen: the sidebar too.
        refreshNav();
      }
    },
    onResync: () => {
      if (paused) paused.heard = true;
      else reload().catch(onError);
    },
    onAccount: refreshUser,
    onState: (s) => shell?.setLive(s),
  }, { events: ['links'] });
}

/**
 * The frame and the open view as this person last saw them on this device, before asking the
 * server anything: coming from another module of Cronum Work, the first paint is the whole page,
 * not a frame whose projects pop in a moment later. A view this device has no copy of shows
 * itself loading in the frame, as it did once the server answered.
 */
function drawFromDevice(kept, route) {
  if (!kept) return;
  state.user = kept.user;
  state.route = route;
  placeKept(route.view, viewKey(route, state), kept.data);
  placeNav(kept.nav);
  buildShell();
}

/** What was drawn from the device goes: someone else, or nobody, is signed in now. */
function undraw() {
  shell?.destroy?.();
  shell?.element.remove();
  shell = null;
  state.user = null;
  state.board = null;
  state.overview = null;
  state.project = null;
  state.search = null;
  state.nav = null;
}

/**
 * Asks the server who is signed in, and starts their session. With a view drawn from the device
 * (`kept`, its person): the same person, and it is drawn again in place; someone else, or nobody,
 * and this device forgets the previous one before anything else is shown. A server that can't be
 * reached (no network, or failing, as while it is deployed) leaves what was drawn to be read, with
 * the banner that says so, and is asked again from it, on coming back online or to the app.
 */
let joining = null;
let waiting = null;
function join(kept) {
  const mine = mounted;
  joining ??= (async () => {
    let user;
    // The install's settings only when something needs them (installConfig); with nobody known
    // here, most likely the sign-in screen, which does: asked with the question, as before.
    if (!kept && place.services?.user?.()?.id == null) installConfig();
    try {
      ({ user } = await API.me());
    } catch (err) {
      if (mounted !== mine) return;
      if (shell && !(err instanceof SessionExpired)) {
        waiting = kept;
        state.offline = true;
        paintOffline();
        // A view it has no copy of: the board, which it has almost surely.
        const { view } = state.route;
        if (view !== 'board' && (view === 'overview' ? state.overview : state.project) == null) place.hash = '#/';
        return;
      }
      user = null;
    }
    if (mounted !== mine) return;
    waiting = null;
    // Read ahead for someone else, or for nobody: not taken (start, readFirst).
    if (String(user?.id) !== String(kept?.user.id ?? place.services?.user?.()?.id)) dropEarly();
    if (shell && user?.id !== kept?.user.id) {
      // Signed out (elsewhere, or the session expired), or someone else is signed in now.
      await forgetDevice();
      undraw();
    }
    const person = user || await signInScreen();
    if (mounted !== mine) return;
    await startSession(person, { drawn: Boolean(shell) });
  })().finally(() => {
    if (mounted !== mine) return;
    joining = null;
    // What was read ahead and not taken by now (another view meanwhile, no signal) is not taken later.
    dropEarly();
  });
  return joining;
}

/**
 * Back to the app, back online, or Retry: what was changed without signal is sent, and the open
 * view asked for again, or the session it is still waiting for.
 */
function refresh() {
  if (waiting) return join(waiting).catch(onError);
  if (state.confirmed) {
    sendWaiting();
    // Back to the app, or the signal back: an invitation may have come or gone meanwhile, and the
    // live channel, asleep, didn't say it.
    refreshInvitations();
    return reload().catch(onError);
  }
  return null;
}

async function start() {
  const mine = mounted;
  // Before knowing who it is, the language of last time (or the browser's): the sign-in screen
  // is translated too. The kit keeps it as next.lang. Meanwhile, the view of last time from this
  // device, and whose. That is the language of the person the copy belongs to, as the last session
  // here applied it (and as Settings changed it since, which the copy's account may not have caught yet).
  let route = readRoute();
  // A project made here without signal and sent while Next was not on screen (fresh.js): the route
  // Cronum Work kept for its window still names it by its provisional id, and its copy is the real one's.
  if (route.view === 'project' && isTemp(route.id)) {
    const real = await device.realId(route.id);
    if (mounted !== mine) return;
    if (real != null) {
      place.replace(place.hash.replace(`/p/${route.id}`, `/p/${real}`));
      route = readRoute();
    }
  }
  // And the changes made here that the server doesn't have yet, drawn on top of that view.
  let [kept] = await Promise.all([
    device.start(viewKey(route, state)),
    loadLanguage(savedLanguage()).catch(() => {}),
    loadQueued(),
  ]);
  if (mounted !== mine) return;
  // In Cronum Work the shell already knows who is signed in. Someone else (the session of whoever
  // was here last ended while Next wasn't open, then another person signed in): the copy is not
  // drawn for them, not even for the moment the server takes, and this device forgets it as join()
  // does when the server says so (as Tasks' startFromCopy does). Nor are that
  // person's changes drawn on top: they wait as they are until the new session claims the outbox,
  // which lets them go (offline.js adopt, device.js claim).
  const host = place.services?.user?.();
  if (kept && !drawableFor(kept.user.id, host?.id)) {
    setQueued([]);
    await forgetDevice();
    kept = null;
    if (mounted !== mine) return;
  }
  // And the sidebar as they last saw it, drawn with the view.
  if (kept) kept.nav = await device.read(NAV_KEY, kept.user.id);
  if (mounted !== mine) return;
  wireInterface(mine);
  // In Cronum Work the notice is the shell's, once for every window.
  if (!place.embedded) watchVersion();
  // The mail's link (`?verify=`) opens Next's own page; the shell's address is the shell's.
  if (!place.embedded) await confirmEmailFromLink();
  if (mounted !== mine) return;
  // Someone is likely signed in (the copy's person, or the shell's): the open view's first reads go
  // with the question of who (join), not after its answer.
  if (kept || host?.id != null) readFirst(route);
  drawFromDevice(kept, route);
  await join(kept);
}

/**
 * Draws Next into `root`: the page's body on its own (boot.js, `ctx` null), or a window of
 * Cronum Work's one-document shell, whose `ctx` gives the window's route (`route()`,
 * `navigate()`, `onRoute()`), says whether it has the focus (`active()`) and shares the
 * shell's theme and language (`services`). It answers at once, with what the shell needs to
 * hide it, show it again, send it somewhere or take it away; the session goes on starting.
 */
export function mount(root, ctx = null) {
  // One Next per page: mounted again, the one before goes first.
  lastMount?.unmount();
  const listening = new AbortController();
  const { signal } = listening;
  mounted = listening;
  paused = null;
  joining = null;
  waiting = null;
  titled = null;
  placeIn(root, ctx, { signal });
  askedSettings = place.asksSettings
    // Settings (theirs and the kit's, ~140 KB) load only when they open: the kit's settingsAsked only with a `?settings=`.
    ? import('../suite/settings.js').then((m) => m.settingsAsked()).catch(() => null) : null;
  // The detail of a dot, and the lines' observers: Next's while it is mounted (graph.js).
  attachGraph(root, { signal });
  const unsubscribe = subscribe(render);
  signal.addEventListener('abort', unsubscribe);
  // The changes made without signal: kept on the device, sent when it comes back (offline.js).
  openOutbox({
    onCount: () => paintOffline(),
    // Refused when it went (offline.js says why): not among the changes the banner says arrived.
    onRefused: () => signalBanner?.dropped(),
    // The server answers again (it was asked now and then while offline).
    onBack: () => {
      state.offline = false;
      paintOffline();
      refresh();
    },
  });
  place.services?.language?.onChange?.((lang) => { followLanguage(lang).catch(onError); }, { signal });

  function unmount() {
    if (mounted !== listening) return;
    mounted = null;
    paused = null;
    listening.abort();
    dropEarly();
    closeOutbox();
    live?.stop();
    live = null;
    updates?.stop();
    updates = null;
    settingsOpen?.close?.();
    settingsOpen = null;
    sidebarDrag?.destroy();
    sidebarDrag = null;
    shell?.destroy?.();
    shell?.element.remove();
    shell = null;
    // Its own sheets, open in its window: closed, they take themselves away (dialogs.js).
    for (const dialog of root.querySelectorAll(':scope > dialog')) {
      if (dialog.open) dialog.close();
      dialog.remove();
    }
    // The window is the shell's again, as empty as it was given.
    if (ctx) root.replaceChildren();
  }
  // Belt and braces: the shell aborts its signal once the window is gone.
  ctx?.signal?.addEventListener('abort', unmount, { once: true, signal });
  if (ctx?.signal?.aborted) {
    // Its window went before it was drawn: nothing starts.
    unmount();
    lastMount = { unmount, pause() {}, resume() {}, open() {}, title: viewTitle };
    return lastMount;
  }

  start().catch(onError);
  lastMount = {
    unmount,
    /** Hidden, or resized by the shell: no drawing until resume(), only noting what changed. */
    pause: ({ resizing = false } = {}) => {
      if (mounted !== listening) return;
      closeBubble();
      paused ??= { stale: false };
      if (resizing) paused.stale = true;
    },
    resume: () => {
      if (mounted !== listening || !paused) return;
      const { stale, heard } = paused;
      paused = null;
      if (stale) render();
      if (heard) {
        // What was heard meanwhile, at once: the open view, its sidebar and its Linked rows.
        refreshLinks(null);
        refresh();
      }
    },
    open: (route) => place.open(route),
    title: viewTitle,
  };
  return lastMount;
}
