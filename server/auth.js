/**
 * Who is signed in: the suite's accounts, as platform.js set them up —the cookie (next_sid), the
 * shortest password, the proxies trusted— plus the helper Next's own routes use.
 *
 * Sessions live while they are used (30 days since the last use, a year at
 * most), signing in closes the browser's previous session, and each one notes
 * the device it came from. Signing in, signing out, the password and the
 * profile routes other than PATCH /api/me are the suite's (suite/api.js).
 */
/** The person asking, for a route only someone signed in may use: the suite's guard (401 `unauthorized`). */
export { requireUser } from './suite/http.js';
