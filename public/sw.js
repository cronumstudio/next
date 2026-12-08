/* Service worker: the suite's (web kit, /suite/sw-core.js), with Next's shell.
   Data (/api, /mcp), sign-in and /version always go to the network; code,
   styles and texts network first, with the copy offline.

   Bumping VERSION wipes the previous cache when it activates. v2: the files
   were renamed when the code base moved to English. v11: v10 kept the graphite
   icon, taken from the browser's HTTP cache when it installed. v12:
   app-version.js joins the shell. v14: the suite's web kit (its files join the
   shell by themselves); live.js is the kit's now. v15: the chevron icon, with
   versioned URLs (?v=2) so browsers and installed apps fetch it anew. v16:
   texts are the kit's (/suite/i18n.js) and Next's dates go in dates.js. v17:
   paths relative to the worker, so the same file serves Next on its own (/)
   and as a module of a host (/next/); the kit adds its base.js. v18: the
   kit's links.js, the Linked row of a step in Cronum Work. v19: device.js, the
   copy of the last views each start draws from. v22: the theme before the
   first paint is the kit's suite/theme.js, which brings itself. v23: boot.js
   starts the page and place.js holds the routes (main.js only mounts). v24:
   search.js, the results of the sidebar's search. v25: buttons, fields, chips,
   swatches and empty views are the kit's classes. v26: offline.js and changes.js, the changes
   made without signal (the kit's outbox.js and local.js come with sw-core). v27: panel.css,
   a branch's card and a finished branch's (a chip on the line). v28: sharing.js, a project shared
   with someone and its public page's link (the public page itself, shared.html, is never kept).
   v29: fresh.js, the device's copy kept up to date while Next is not on screen in Cronum Work.
   v30: drafts.js, what was being written in a dialog and not sent. v31: stored.js and lines.js,
   what fresh.js needs of util.js and graph.js without the rest. */
importScripts('suite/sw-core.js');

suiteWorker({
  version: 'next-v31',
  shell: [
    './',
    'index.html',
    'css/styles.css',
    'css/panel.css',
    'js/boot.js',
    'js/main.js',
    'js/place.js',
    'js/api.js',
    'js/state.js',
    'js/device.js',
    'js/offline.js',
    'js/changes.js',
    'js/fresh.js',
    'js/dates.js',
    'js/util.js',
    'js/stored.js',
    'js/lines.js',
    'js/graph.js',
    'js/board.js',
    'js/project.js',
    'js/overview.js',
    'js/search.js',
    'js/sidebar.js',
    'js/dialogs.js',
    'js/drafts.js',
    'js/sharing.js',
    'js/settings.js',
    'js/standing.js',
    // Written by the server, not in public/js, but the kit's update.js imports
    // it: without it in the copy, the app opened blank offline after an update.
    'js/app-version.js',
    'i18n/en.json',
    'i18n/es.json',
    'i18n/fr.json',
    'i18n/de.json',
    'i18n/it.json',
    'manifest.webmanifest',
    'icons/icon-192.png?v=2',
    'icons/favicon.png?v=2',
    'icons/favicon-32.png?v=2',
    'icons/favicon.svg?v=2',
  ],
});
