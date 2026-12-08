/**
 * Next as a module: what its server hands createApp(), for index.js to start
 * Next on its own and for a host (suite-core host.js) to mount it at its own
 * path, beside other apps of the suite. Importing it creates Next's services
 * (platform.js): on its own, its database; inside a host that is loading it,
 * the host's, with Next's tables in it.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, NEXT_PREFS } from './api.js';
import { mcp } from './mcp.js';
import { APP_VERSION } from './version.js';
import { NEXT_DATA } from './portable.js';
import { sweep, usageOf, usageAll, handOverSharedProjects } from './store.js';
import { cards } from './cards.js';
import { metrics } from './metrics.js';
import { day } from './day.js';
import { sampleData } from './sample-data.js';
import { suite } from './platform.js';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// An account that goes (deleted in the suite's /admin panel, or at its owner's request once its
// days are over) first hands its shared projects to the people using them (store.js
// handOverSharedProjects): the suite runs these hooks before the user's row goes, and with it, by
// cascade, the projects still theirs. Once, on importing this file: on its own and in a host alike.
suite.accounts.whenRemoved((userId) => {
  handOverSharedProjects(userId);
});

export function createModule() {
  return {
    publicDir: path.resolve(HERE, '..', 'public'),
    // A project's public page, which any site may put in an iframe (public-page.js): it only shows.
    embeds: ['/shared.html'],
    routes: api,
    // A host serves one MCP for all its modules: it takes this from here when it does.
    mcp,
    // Its preferences (api.js): the suite serves GET and PATCH /api/me with them and shows the
    // account as its own (publicUser, auth_provider, prefs), keeping the other modules' keys.
    prefs: NEXT_PREFS,
    version: APP_VERSION,
    // Copies of someone's data and of the whole install (Settings, /admin, scripts/data.js).
    portable: NEXT_DATA,
    // What a plan keeps for a while only: closed projects and branches, old checkpoints.
    sweep,
    // What someone has here, for the admin's Usage (suite-core host.js): counts, and the plan cap each meets.
    usage: usageOf,
    // The same for every account of the admin's list at once (suite-core usage.js, peaksOf): a few
    // statements per 500 people instead of three each. Next keeps no files, so it has no `storage`
    // and so no `storageAll` either.
    usageAll,
    // What it is used for, for the admin's Usage tab (suite-core metrics.js): steps logged by day and a few
    // figures of the period, counts only (metrics.js).
    metrics,
    // What its steps, branches and projects look like to the other modules of Cronum Work (suite-core links.js).
    cards,
    // What someone logged on a day, for Cronum Work's daily summary (day.js); nothing for its morning list.
    day,
    // Its part of Cronum Work's sample data (sample-data.js): the café's project, and taking it away
    // again while it is as it was made. A host without sample data doesn't ask for it.
    sampleData,
    // What its Settings has (public/js/settings.js): Settings › Sharing, the kit's, as in every module.
    settings: {
      sections: [{ id: 'shared', icon: 'users', label: 'kit.shared.title', hint: 'kit.shared.hint' }],
      about: true,
      // Its instruction for an assistant and what goes under it, shown in Your AI in every module,
      // and its website, linked from its card in About (public/js/standing.js).
      standing: STANDING,
      standingMore: STANDING_MORE,
      site: SITE,
    },
    // What its page asks first, which a host names with the page so it comes with the code
    // (suite-core page-hints.js): who it is, then the board as it opens (API.projects('open')).
    preload: ['/api/auth/me', '/api/projects?status=open&limit=40&days=60'],
  };
}
