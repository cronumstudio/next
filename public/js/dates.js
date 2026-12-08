/**
 * How Next writes the dates of its steps: days, "how long ago" and the labels of
 * the line, by Intl in the language in use, so month and day names are never
 * translated by hand. Texts, the language and the formats themselves are the
 * suite's (/suite/i18n.js), as in every app.
 */
import {
  t, currentLanguage, dateFormat, capitalize, shortDate as kitShortDate, timeText, timeAgo as kitTimeAgo,
} from '../suite/i18n.js';
import { dayKey } from '../suite/days.js';

/** YYYY-MM-DD key of the day in the browser's local time: the kit's, as every module counts it. */
export { dayKey };

/** Calendar days from a date until today (0 = today). */
export function daysSince(iso) {
  if (!iso) return null;
  const a = new Date(`${dayKey(iso)}T00:00:00`);
  const b = new Date(`${dayKey(Date.now())}T00:00:00`);
  return Math.round((b - a) / 86400000);
}

const thisYear = (d) => d.getFullYear() === new Date().getFullYear();

/** "14 Mar" · "14 Mar 2027" when not the current year: the kit's, as every module writes it. */
export const shortDate = (iso) => kitShortDate(iso);

/** "Mon, 14 Mar, 10:32": what shows when tapping a dot of the line. */
export function longDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = dateFormat({
    weekday: 'short', day: 'numeric', month: 'short',
    ...(thisYear(d) ? {} : { year: 'numeric' }),
  }).format(d);
  // The time as the kit writes it everywhere (timeText): one way per language.
  return `${day}, ${timeText(d)}`;
}

/** "10:32", in the language's time format: the kit's. */
export const timeOf = (iso) => timeText(iso);

/** Header of a day in the lists: "Today", "Yesterday" or "Monday, 14 March". */
export function dayName(iso) {
  const days = daysSince(iso);
  if (days === 0 || days === 1) {
    return capitalize(new Intl.RelativeTimeFormat(currentLanguage(), { numeric: 'auto' }).format(-days, 'day'));
  }
  const d = new Date(iso);
  return capitalize(dateFormat({
    weekday: 'long', day: 'numeric', month: 'long', ...(thisYear(d) ? {} : { year: 'numeric' }),
  }).format(d));
}

/** "today", "yesterday", "3 days ago", "2 months ago"…; "never" with no date. */
export function timeAgo(iso) {
  if (!iso) return t('time.never');
  // The kit's, as every module says it; a date that isn't one says nothing.
  return kitTimeAgo(iso);
}

/**
 * How long ago a day was, `days` before today, in the row over the line zoomed out: "today",
 * "1 day ago" … "6 days ago", then weeks, months and years, rounded down so a label is never
 * later than the day it is over.
 */
export function dayAgo(days) {
  if (!Number.isFinite(days)) return '';
  const rtf = new Intl.RelativeTimeFormat(currentLanguage(), { numeric: 'always' });
  if (days <= 0) return new Intl.RelativeTimeFormat(currentLanguage(), { numeric: 'auto' }).format(0, 'day');
  if (days < 7) return rtf.format(-days, 'day');
  if (days < 30) return rtf.format(-Math.floor(days / 7), 'week');
  if (days < 365) return rtf.format(-Math.floor(days / 30), 'month');
  return rtf.format(-Math.floor(days / 365), 'year');
}

/** "5 min ago", "2 hr. ago", "3 days ago": for what is measured in minutes, like a step someone is on. */
export function recentAgo(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (!Number.isFinite(minutes)) return '';
  const rtf = new Intl.RelativeTimeFormat(currentLanguage(), { numeric: 'auto', style: 'short' });
  // "now" rather than "this minute".
  if (minutes < 1) return rtf.format(0, 'second');
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  if (minutes < 48 * 60) return rtf.format(-Math.round(minutes / 60), 'hour');
  return rtf.format(-Math.round(minutes / 1440), 'day');
}

/** For time-axis ticks: "14 Mar" or "Mar 27" depending on the scale. */
export function axisLabel(date, { monthly = false } = {}) {
  const d = new Date(date);
  return dateFormat(monthly ? { month: 'short', ...(thisYear(d) ? {} : { year: '2-digit' }) }
    : { day: 'numeric', month: 'short' }).format(d);
}
