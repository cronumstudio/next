/**
 * Live sync through Server-Sent Events: the suite's channel (suite/live.js),
 * which createApp() serves at GET /api/events because suite.config.js turns
 * on `modules.live`.
 *
 * Every tab gets a notice when something of theirs changes. The notice
 * **carries no data**: it only says which project changed, and the client
 * reloads what it needs.
 *
 * On purpose. Sending the data here would mean dealing with arrival order, and
 * one lost message would leave two screens telling different stories. By
 * reloading, the single source of truth is still the same query as always.
 * And since the suite numbers the notices, a tab that was away gets the ones
 * it missed, or `resync` when there are too many, and reloads everything.
 *
 * What justifies it most in Next: most entries arrive through the MCP, from a
 * conversation with an AI. With the app open in another tab or on the phone,
 * the new step shows up without touching anything.
 */
import { suite } from './platform.js';
import { all } from './db.js';

/**
 * Everyone a project's changes are for: its owner and whoever accepted it
 * (project-sharing.js). An invitation not yet answered shows nothing of it.
 */
export const audienceOf = (projectId) => all(
  `SELECT owner_id AS id FROM next_projects WHERE id = ?
   UNION SELECT user_id FROM next_project_shares WHERE project_id = ? AND accepted = 1`, projectId, projectId,
).map((r) => r.id);

/**
 * Publishes a change: to whoever has the project (audienceOf) and to whoever
 * made it. Without a project, to that person alone (their invitations).
 * @param {object} event
 * @param {number} event.userId       who changed it
 * @param {number} [event.projectId]  project affected
 * @param {number[]} [event.audience] who to tell instead, when the project is already gone
 */
export function publish({ userId, projectId = null, audience = null }) {
  const people = new Set([userId, ...(audience ?? (projectId == null ? [] : audienceOf(projectId)))]);
  suite.live.publish({ audience: [...people].filter((id) => id != null), data: { project_id: projectId, ts: Date.now() } });
}
