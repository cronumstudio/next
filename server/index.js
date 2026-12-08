/**
 * Next's server: the suite's (suite/app.js) with Next's routes, MCP tools and
 * pages. createApp dispatches in the suite's order — security headers, the
 * check against cross-site writes, /health and /version, /mcp, the suite's
 * API and Next's, sign-in with WorkOS or the built-in OAuth, then the PWA's
 * files — and takes care of the first administrator, the periodic clean-ups,
 * hot reload (HOT_RELOAD=true) and an orderly shutdown.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite } from './platform.js';
import { createApp } from './suite/app.js';
import { createModule } from './module.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

createApp({
  suite,
  // Its pages, routes, MCP, how the browser sees an account and its data (module.js),
  // the same a host takes when Next is one of its modules.
  ...createModule(),
  // Hot reload watches server/, suite-core included.
  watchRoot: HERE,
}).listen();
