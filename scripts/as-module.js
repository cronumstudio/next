/**
 * Next as a module of a host (suite-core host.js), the way the app that brings
 * the suite's apps together runs it: Next at /next/, and the host's database,
 * sign-in and /admin at the root. For the smoke test, and to try it by hand:
 *
 *   PORT=3470 DATA_DIR=./data-host ADMIN_PASSWORD=… node scripts/as-module.js
 *
 * The host here is a bare one, only for this: it has no pages of its own, so /
 * opens Next.
 */
import { createHost } from '../server/suite/host.js';

const host = await createHost({
  config: {
    app: { id: 'host', name: 'Host', port: 3470, languages: ['en', 'es', 'fr', 'de', 'it'] },
    // What Next uses that is one for the whole host: billing (off until an install sets a provider),
    // and push, as Cronum Work has it.
    modules: { billing: true, live: true, push: true },
  },
  modules: [{ mount: 'next', entry: new URL('../server/module.js', import.meta.url) }],
});
await host.listen();
