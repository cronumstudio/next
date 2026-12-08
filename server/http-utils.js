/**
 * The HTTP layer: the suite's (suite/http.js) — errors as codes, the router,
 * reading requests, cookies, static files and field validation — plus the one
 * rule that is Next's own, about the date of an entry.
 */
import { badRequest } from './suite/http.js';

export {
  HttpError, badRequest, unauthorized, forbidden, notFound, conflict,
  sendJson, readJson, createRouter,
  oneOf, idOrNull, idParam,
} from './suite/http.js';

/**
 * Date and time of an entry. Accepts full ISO or just the day (YYYY-MM-DD)
 * and always returns ISO in UTC, which is how it is stored. A bare day is
 * placed at noon UTC: that way it lands on the same day in any timezone of
 * Europe and the Americas, which is all that matters for a hand-written date.
 */
export function isoDate(value, field = 'date') {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw badRequest('field_invalid', { field });
  const input = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value;
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) throw badRequest('field_invalid', { field });
  // A step "from the future" would break the order of the line and the count
  // of how long each project has been idle. One day of slack for timezones.
  if (d.getTime() > Date.now() + 36 * 3600 * 1000) throw badRequest('date_in_future', { field });
  return d.toISOString();
}
