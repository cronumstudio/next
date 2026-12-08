/**
 * The database: the suite's handle (suite/db.js) — WAL, foreign keys,
 * transactions that nest, and app_meta for the installation's own settings —
 * opened by platform.js with Next's migrations (migrations.js) and then the
 * suite's.
 */
import { suite } from './platform.js';

export const { all, get, run, tx } = suite.database;
