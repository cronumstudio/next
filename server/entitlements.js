/**
 * What each person may do: the suite's entitlements (suite/entitlements.js)
 * with the features Next can limit, declared in suite.config.js.
 *
 * Next is free and has no limits, and it stays so unless PLANS is set: then
 * the barriers are already in place, so charging becomes a matter of
 * configuration (and of whatever writes the grants: the admin panel, a
 * billing webhook). See the suite's docs/architecture.md, section 8.
 */
import { suite } from './platform.js';

export const { entitlements } = suite;
