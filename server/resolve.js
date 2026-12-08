/**
 * Loose name resolution, for the MCP server.
 *
 * Whoever talks to an AI doesn't say "project 7", they say "the shop". This
 * turns that into an identifier, and when there is more than one reasonable
 * candidate it doesn't pick at random: it returns the options so the AI asks.
 *
 * The scoring and the folding of names are suite-core's (resolve.js), the
 * same in every module of Cronum Work: "approximate" means the same in all of
 * them. What is Next's own is here: its filler words, how a project is found
 * for logging, and branches.
 */
import { all } from './db.js';
import { branchesOf, tipOf, SEEN } from './store.js';
import {
  ResolveError, nameKey, numberRef, byNumber, score, optionOf, stopwords,
  matchByName as suiteMatchByName,
} from './suite/resolve.js';

/** Resolution error: reaches the AI as useful text, not as a failure (suite-core's). */
export { ResolveError };

// The suite's filler words of four languages, plus Next's own nouns: people
// name their projects in whatever language they speak.
const STOPWORDS = stopwords('project', 'projects', 'branch', 'branches', 'proyecto', 'proyectos', 'rama', 'ramas');

/** Lowercase, without accents or punctuation, every alphabet and emoji kept (suite-core's nameKey). */
export const norm = nameKey;

/**
 * Best match for `ref` among `items` (suite-core resolve.js): a bare number
 * ("#12", "12") is an id and nothing else; a name is matched approximately.
 * `strict`, for the tools that write: only a clear match counts, and any tie
 * is asked about.
 * @throws {ResolveError} when there is none, several tie, or (strict) none is clear
 */
const matchByName = (items, ref, { label = 'item', getName = (i) => i.name, strict = false } = {}) =>
  suiteMatchByName(items, String(ref ?? '').trim().replace(/^#(?!\s*\d+$)/, ''), {
    label, getName, strict, stopwords: STOPWORDS,
  });

/* --------------------------------- groups --------------------------------- */

/**
 * One of the person's sidebar groups (groups.js) by approximate name: for putting a new project in
 * it (strict, as every writing tool) or listing what it holds. Groups are made in the app, not here.
 * @throws {ResolveError} without groups, or when none (or several) match: the options go with it
 */
export function resolveGroup(userId, ref, { strict = false } = {}) {
  const groups = all('SELECT * FROM next_groups WHERE user_id = ? ORDER BY position, id', userId);
  if (!groups.length) {
    throw new ResolveError('The user has no groups yet: they make them in the app\'s sidebar. Leave out '
      + '"group", or ask them to make it first. Nothing was saved.');
  }
  return matchByName(groups, ref, { label: 'the group', strict });
}

/* -------------------------------- projects -------------------------------- */

/** One's own projects and those one accepted (store.js SEEN): what one may write is store.js's to say. */
const projectsOf = (userId) =>
  all(`SELECT * FROM next_projects p WHERE ${SEEN} ORDER BY last_activity_at DESC`, userId, userId);

/** `strict` for the tools that write (see matchByName). */
export function resolveProject(userId, ref, { strict = false } = {}) {
  const projects = projectsOf(userId);
  if (!projects.length) {
    throw new ResolveError('There are no projects yet. One is created by using log_progress.');
  }
  return matchByName(projects, ref, { label: 'the project', strict });
}

/**
 * For logging: the project `ref` refers to, or null if it is a new one.
 *
 * Here tolerance has to be more careful than when reading, because a mistake
 * doesn't show: logging on the wrong project changes a next step nobody
 * touched. So (suite-core's matchByName with `create`):
 *   · a clear match (exact, or the reference at the start of or inside the
 *     name), and only one → that project
 *   · several alike, even with the same name once accents and signs are gone
 *     ("Cafe" and "Café") → ask, with their ids
 *   · the name only inside a longer reference ("Go" in "Google Ads"), or only
 *     some word in common → ask: it is often a new project
 *   · nothing in common → it's a new project
 */
export function projectForLogging(userId, ref, { isNew = false } = {}) {
  const raw = String(ref ?? '').trim();
  if (!raw) throw new ResolveError('Missing the project.');
  const projects = projectsOf(userId);

  // A bare number is a #id (or a whole name like "2026"), never looked for inside the names.
  const number = numberRef(raw);
  if (number != null) {
    const byId = projects.find((p) => String(p.id) === number);
    if (byId) return byId;
    const named = projects.filter((p) => norm(p.name) === number);
    if (isNew) {
      if (named.length) throw new ResolveError(`A project called "${named[0].name}" already exists.`);
      return null;
    }
    const found = byNumber(projects, number);
    if (found) return found;
    throw new ResolveError(`Can't find the project #${number}. A bare number is the #id the tools show, `
      + 'never part of a name: say which one, by its #id or its name. If it is a new project called that, '
      + 'call again with new=true.', projects.map((p) => optionOf(p)));
  }

  if (isNew) {
    const exact = score(projects, raw, { stopwords: STOPWORDS })[0];
    if (exact?.points === 100) throw new ResolveError(`A project called "${exact.item.name}" already exists.`);
    return null;
  }
  return suiteMatchByName(projects, raw, {
    label: 'the project', stopwords: STOPWORDS, create: 'If it is a new project, call again with new=true.',
  });
}

/* -------------------------------- branches -------------------------------- */

const MAIN_ALIASES = new Set(['main', 'principal', 'master', 'trunk', 'tronco', 'default']);

export const branchName = (b) => (b.is_main ? 'main' : b.name);

/**
 * A branch of a project. Without `ref`, the only open one; with several open
 * it asks, showing each one's pending step so the choice can be made.
 */
export function resolveBranch(project, ref, { openOnly = true, strict = false } = {}) {
  const branches = branchesOf(project.id);
  const candidates = openOnly ? branches.filter((b) => b.status === 'open') : branches;
  const raw = String(ref ?? '').trim();

  if (!raw) {
    if (candidates.length === 1) return candidates[0];
    throw new ResolveError(`"${project.name}" has several open branches: say which one `
      + '(branch parameter).', candidates.map((b) => {
      const pending = tipOf(b.id)?.next;
      return pending ? `${branchName(b)} (next: ${pending})` : branchName(b);
    }));
  }
  if (MAIN_ALIASES.has(norm(raw))) return branches.find((b) => b.is_main);

  return matchByName(candidates, raw, {
    label: `the branch in "${project.name}"`, getName: branchName, strict,
  });
}

/** Looks for a branch among done and abandoned ones too, so it can be reopened. */
export const resolveAnyBranch = (project, ref, { strict = false } = {}) =>
  resolveBranch(project, ref, { openOnly: false, strict });
