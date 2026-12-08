/**
 * API client: the suite's (suite/api.js), with Next's routes.
 *
 * Its errors are the kit's (`Offline`, `SessionExpired`, `ApiError`) and so is
 * `errorMessage`, so an error thrown by a piece of the kit Next mounts (the
 * Linked row) reads the same as one of Next's. A read gives up after
 * PATIENCE_MS and counts as no network: the board stays on the device's copy
 * and the offline banner shows, rather than wait a minute on a weak signal.
 * Next's writes go through the device's outbox (offline.js), which sends them
 * with `sendWrite`: each carries the change's id as its Idempotency-Key, so
 * sent again after no answer, the server makes it once.
 */
import { api, setPatience, Offline, SessionExpired, ApiError, errorMessage } from '../suite/api.js';

export { Offline, SessionExpired, ApiError, errorMessage };

/**
 * How long a read, or a write with a key, waits for its answer. Told to the kit by each call
 * (importing Next changes nothing), so the kit's own pieces Next shows wait as long.
 */
export const PATIENCE_MS = 8000;
const patient = () => setPatience(PATIENCE_MS);

/**
 * The text an answer came as, for the objects it was read into: a view drawn from the device's
 * copy compares it with what the server says now and isn't drawn again when it is the same.
 */
const texts = new WeakMap();
export const answerText = (data) => (data && typeof data === 'object' ? texts.get(data) ?? null : null);

async function read(route) {
  patient();
  const { data, text } = await api.get(route, { text: true });
  if (data && typeof data === 'object') texts.set(data, text);
  return data;
}

/*
 * The start's first reads, asked together with who is signed in instead of after its answer: each read asked inside `readEarly(asks)` is kept by its route, and
 * the first read of that route afterwards takes its answer; `dropEarly` forgets those nobody took
 * (nobody signed in, someone else, or another view by then).
 */
const early = new Map();
let asking = false;
export function readEarly(asks) {
  asking = true;
  try {
    asks();
  } finally {
    asking = false;
  }
}
export const dropEarly = () => early.clear();

function GET(route) {
  const kept = early.get(route);
  if (asking) {
    if (kept) return kept;
    const answer = read(route);
    answer.catch(() => {});
    early.set(route, answer);
    return answer;
  }
  if (!kept) return read(route);
  early.delete(route);
  return kept;
}
function PATCH(route, body) {
  patient();
  return api.patch(route, body);
}

/** A change of the outbox (offline.js), sent: `key`, its id, as its Idempotency-Key. */
export function sendWrite(method, route, body, key) {
  patient();
  return api.write(method, route, body, { key });
}

export const API = {
  // session and profile
  // (Signing in, two-step verification, tokens, connected apps and copies of the data are the
  // kit's: signin.js and settings.js, with the same api.js.)
  authConfig: () => GET('/api/auth/config'),
  me: () => GET('/api/auth/me'),
  updateProfile: (changes) => PATCH('/api/me', changes),

  // projects
  // The latest `limit` entries of each project, and those of its latest `days` with steps:
  // enough to fill a line across the widest screen at the farthest zoom.
  projects: (status = 'open', limit = 40, days = 60) =>
    GET(`/api/projects?status=${encodeURIComponent(status)}&limit=${limit}&days=${days}`),
  // `limit` and `days`: only its latest entries (and the tips of its open branches), as the board has it.
  // `since` (with them): only the entries written or edited since, and the ids of all (changes.js mergeSince).
  project: (id, limit = null, days = 60, since = null) =>
    GET(`/api/projects/${id}${limit == null ? '' : `?limit=${limit}&days=${days}${since ? `&since=${encodeURIComponent(since)}` : ''}`}`),
  // The sidebar's search: projects, branches and steps that have `text`.
  searchProjects: (text) => GET(`/api/projects/search?q=${encodeURIComponent(text)}`),
  // Projects, entries and branches are written through the outbox (offline.js `writes`).

  // overview
  overview: (days) => GET(`/api/overview?days=${days}`),

  // The sidebar: the person's groups and every open project they see, with where they keep it
  // (server/groups.js). Groups are the person's arrangement, written straight to the server.
  nav: () => GET('/api/project-groups'),
  createGroup: (body) => api.post('/api/project-groups', body),
  updateGroup: (id, body) => PATCH(`/api/project-groups/${id}`, body),
  deleteGroup: (id) => api.delete(`/api/project-groups/${id}`),
  orderGroups: (ids) => api.post('/api/project-groups/order', { ids }),
  placeProject: (id, body) => api.put(`/api/projects/${id}/place`, body),

  // Projects offered to the person and not answered yet (sharing.js answers them).
  invitations: () => GET('/api/invitations'),

  // Whether an assistant is connected (the card's Continue with AI): the apps they authorized
  // and their MCP tokens, the kit's routes, as Settings › Your AI lists them.
  connectedApps: () => GET('/api/me/apps'),
  mcpTokens: () => GET('/api/me/tokens'),

  // Offline, whether the server is back: the lightest thing it answers.
  ping: () => {
    patient();
    return api.get('/version');
  },
};
