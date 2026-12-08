/**
 * Settings: the suite's (web kit, /suite/settings.js) —profile, language and
 * theme, password and sign-in, the AI, your data, administration, about— with
 * what is Next's own among them: the standing
 * instruction to paste into the assistant and the prompts that help with it
 * (standing.js, drawn by the kit), and what Next is.
 */
import { STANDING, STANDING_MORE, SITE } from './standing.js';
import { state, notify, device, reload } from './state.js';
import { t } from '../suite/i18n.js';
import { api } from '../suite/api.js';
import { projectColor } from './util.js';
import { place } from './place.js';
import { openSettings, summaryOf } from '../suite/settings.js';
import { sharedSection } from '../suite/shared.js';
import { applyUpdate } from '../suite/update.js';

/**
 * What a copy brings, or what an account has, in words, joined as every module joins them. The
 * projects by their table's name today, next_projects (the one the server counts by), or the one
 * it had: reading only `projects` said "no projects" of a copy with some.
 */
export const dataSummary = (tables = {}) => summaryOf([
  t('settings.data.projects', { n: Number(tables.next_projects) || Number(tables.projects) || 0 }),
  t('settings.data.entries', { n: Number(tables.entries) || 0 }),
]);

/** What Next is, and a few tips: keys the kit draws under About. */
export const ABOUT = {
  text: 'settings.about.what',
  tips: ['settings.about.tips.install', 'settings.about.tips.card', 'settings.about.tips.branch', 'settings.about.tips.ai', 'settings.about.tips.live'],
};

/**
 * Settings › Sharing, the kit's page as every module has it (suite shared.js): the projects one
 * shares, with who has each, and those shared with one, answered or not (GET /api/sharing,
 * server/project-sharing.js). Each change goes through the share dialog's routes; then the page and
 * the board are read again.
 */
export function sharingSection() {
  const changed = (work) => async (...args) => {
    await work(...args);
    await reload().catch(() => {});
  };
  const path = (item) => `/api/projects/${item.id}`;
  const painted = (item) => ({ ...item, color: `var(--hue-${projectColor(item)})` });
  return sharedSection({
    load: async () => {
      const data = await api.get('/api/sharing');
      return { mine: (data.mine || []).map(painted), withMe: (data.with_me || []).map(painted) };
    },
    kinds: { project: { label: t('kit.links.kinds.project'), iconName: 'folder' } },
    setPermission: changed((item, person, permission) => api.patch(`${path(item)}/shares/${person.user.id}`, { permission })),
    remove: changed((item, person) => api.delete(`${path(item)}/shares/${person.user.id}`)),
    leave: changed((item) => api.delete(`${path(item)}/shares/${state.user.id}`)),
    accept: changed((item) => api.post(`${path(item)}/accept`, {})),
    open: (item, { close }) => {
      close();
      place.hash = `#/p/${item.id}`;
    },
  });
}

/**
 * `signal`: Next's while it is mounted; what Settings listen to goes when they close, or when
 * Next goes. Where they hang is the kit's to say: the page's body, in Cronum Work and on its own.
 */
export function openNextSettings({
  app, start = null, live = null, updates = null, applyTheme, setLanguage, onSignOut, signal = null,
}) {
  const open = new AbortController();
  signal?.addEventListener('abort', () => open.abort(), { once: true, signal: open.signal });
  const settings = openSettings({
    app: { ...app, tagline: t('app.tagline') },
    user: state.user,
    config: state.config || {},
    live, updates, applyUpdate, applyTheme, setLanguage, onSignOut, start,
    onClose: () => open.abort(),
    onUser: (user) => {
      state.user = user;
      // The copy on the device opens with the account as it is now (its name, its language).
      device.remember(user);
      notify();
    },
    // Confirmed from the mail's link in another tab: main.js says so on `next:user`.
    watchUser: (repaint) => window.addEventListener('next:user', () => repaint(state.user), { signal: open.signal }),
    // Settings › Sharing, as in every module.
    sections: [sharingSection()],
    describeData: dataSummary,
    // Said in Your data before erasing one's data or deleting the account (server/store.js
    // handOverSharedProjects), in the kit's words as every module says it; read when drawn, in the language then.
    get shareNote() { return t('kit.data.shareNote', { things: t('settings.data.sharedThings') }); },
    // The instruction for an assistant, folded under Next in Your AI with the prompts that help
    // (the kit draws them), and the website About links to (standing.js).
    standing: STANDING,
    standingMore: STANDING_MORE,
    site: SITE,
    aboutExtra: ABOUT,
  });
  return settings;
}
