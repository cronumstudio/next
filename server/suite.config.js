/**
 * Next as a product: what it is, the same for every install. Where and how a
 * copy runs —its address, secrets, WorkOS, plans for a hosted service— comes
 * from the environment instead (.env.example). Checked on start: a mistake
 * here stops the server, saying what is wrong. See the suite's
 * docs/architecture.md, section 5.
 *
 * It lives in server/ because that is the folder installs mount live.
 */
import { COMMON_FEATURES, pick } from './suite/plans.js';

export default {
  app: {
    id: 'next',                        // also the cookie (next_sid) and the database (next.db)
    name: 'Next',
    color: '#0A8FB8',                  // cyan: the accent of the OAuth consent screen
    icon: '/icons/favicon.svg?v=2',    // with the version of every icon URL, so a new icon is fetched anew
    port: 3458,
    languages: ['en', 'es', 'fr', 'de', 'it'],
  },

  // Each person's projects are their own, offered one by one to whoever they choose: no groups.
  // billing: the plan and its checkout in Settings, which in Cronum Work are the host's.
  // live: the suite serves the notice channel at /api/events (events.js publishes). push: the
  // invitations and the notice of a shared project deleted reach a device too, in Cronum Work as in
  // Tasks; without it there are no devices and the email goes alone.
  modules: { organizations: false, billing: true, live: true, push: true },

  // What a plan may switch off or cap. Without PLANS there is one plan with
  // every default, free and unlimited; the hosted suite names its catalog
  // (PLANS=cronum-work, suite/plans.js). projects.max counts one's own active
  // and paused projects; retention.days sweeps what was closed (projects and
  // branches) and the checkpoints that are no node (store.js, sweep); mcp.calls_per_day is the
  // suite transport's.
  features: {
    'projects.max': { type: 'limit', default: null, label: 'more active projects' },
    // publish: the public page (public-page.js), on every plan of the suite's catalog; embed: showing
    // it inside another website, Pro's.
    ...pick(COMMON_FEATURES, ['retention.days', 'mcp.calls_per_day', 'publish', 'embed']),
    mcp: { type: 'flag', default: true, label: 'using Next from an assistant' },
    // Offering one's projects to other people, to follow or to log on (project-sharing.js).
    sharing: { type: 'flag', default: true, label: 'sharing projects with other people' },
  },
};
