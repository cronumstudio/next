/**
 * Next on the suite: its services, created once from suite.config.js and the
 * environment by suite-core (suite/app.js), for the rest of the server to
 * import — the database with Next's migrations and then the suite's, sessions,
 * accounts, MCP tokens, the audit log, the brute-force brake, plans, the
 * built-in OAuth and, with AUTH_PROVIDER=workos, WorkOS.
 *
 * A mistake in the configuration or the environment (a misspelled plan, WorkOS
 * half set up) stops the start here, saying what is wrong.
 */
import product from './suite.config.js';
import { createSuite } from './suite/app.js';
import { joinHost } from './suite/host.js';
import { MIGRATIONS } from './migrations.js';
import { textsFor } from './i18n.js';

const options = {
  config: product,
  migrations: MIGRATIONS,
  hooks: {
    // The OAuth consent screen in the person's language; the suite dresses it with app.color.
    texts: textsFor,
  },
};

/**
 * As a module of a host (suite-core host.js, the app that brings several
 * together), the host's suite with Next's own parts in it: its database,
 * session and accounts are the host's. On its own, as always: joinHost() is
 * null and Next makes its own.
 */
export const suite = joinHost(options) ?? createSuite(options);
