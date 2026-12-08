import { OAUTH_SCHEMA } from './suite/oauth.js';
import { ensureColumn } from './suite/migrate.js';

/**
 * Next's schema as numbered migrations (suite/migrate.js): each one runs once,
 * in order, in its own transaction, and is recorded in schema_migrations. The
 * suite's own tables come after them (suite/schema.js, run by platform.js).
 *
 * Number 1 is the schema as it had grown until then —tables created if
 * missing, columns added if missing—: idempotent, so an existing database
 * passes through it untouched and a new one is created whole. Every later
 * change is a new number; one that has been applied is never edited.
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    up(d) {
      d.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT,
  role          TEXT NOT NULL DEFAULT 'user',
  theme         TEXT NOT NULL DEFAULT 'system',
  prefs         TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

-- MCP connector tokens: one per client (Claude, ChatGPT…), each revocable on
-- its own. Only the hash is stored: the app can never show them again.
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user   ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id);
`);

      // Domain dates are ISO 8601 with a zone (…Z), not datetime('now')
      // format: JavaScript reads them in the browser and in the MCP, and this
      // way there is no guessing which timezone they were written in.
      d.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active',   -- active | paused | closed
  created_at       TEXT NOT NULL,
  -- Date of the most recent entry (or of creation, if there is none yet).
  -- Stored because it sorts the board and decides what is dimmed; it is
  -- recomputed whenever an entry is added, edited or deleted.
  last_activity_at TEXT NOT NULL
);

-- Branches: parallel paths inside a project, as in git. Every project is born
-- with its main branch. When the next step is blocked but progress can be made
-- some other way, a branch is opened; the source keeps its pending step. Later
-- on, a branch is done (its last step says what it achieved) or abandoned.
CREATE TABLE IF NOT EXISTS branches (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- NULL for the main branch: each language gives it its own name.
  name           TEXT,
  is_main        INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'open',       -- open | done | abandoned (migration 9)
  -- Which branch it came from and at which entry of that branch (its tip then).
  parent_id      INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  fork_entry_id  INTEGER REFERENCES entries(id)  ON DELETE SET NULL,
  -- Unused since migration 9, when branches stopped merging, and dropped by migration 18.
  merged_into_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  created_at     TEXT NOT NULL,
  closed_at      TEXT
);

-- An entry is a step taken: what was done and what comes next. The current
-- next step of a branch is the one of its latest entry; it is not stored
-- anywhere else.
CREATE TABLE IF NOT EXISTS entries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  branch_id        INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  date             TEXT NOT NULL,
  done             TEXT NOT NULL DEFAULT '',
  -- The next step: a short title, which is what the card shows, and an
  -- optional detail with whatever is needed to pick it up.
  next             TEXT NOT NULL DEFAULT '',
  next_detail      TEXT NOT NULL DEFAULT '',
  next_summary     TEXT NOT NULL DEFAULT '',
  -- Unused since migration 9, like branches.merged_into_id, and dropped with it by migration 18.
  merged_branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_owner  ON projects(owner_id, last_activity_at);
CREATE INDEX IF NOT EXISTS idx_branches_proj   ON branches(project_id);
CREATE INDEX IF NOT EXISTS idx_entries_branch  ON entries(branch_id, date);
CREATE INDEX IF NOT EXISTS idx_entries_project ON entries(project_id, date);
`);

      // Built-in OAuth for the MCP (see suite/oauth.js): its tables are the suite's.
      d.exec(OAUTH_SCHEMA);

      // Columns that arrived later, for databases created before them.
      // next_detail: the next step was split into a short title (next) and a
      // detail; older entries keep an empty detail and their whole text as title.
      ensureColumn(d, 'entries', 'next_detail', "next_detail TEXT NOT NULL DEFAULT ''");
      // Accounts with WorkOS (suite-core): who each user is there, with
      // which verified email, and which AuthKit session a browser session comes
      // from, to close that one too on sign-out. Unused with local accounts.
      ensureColumn(d, 'users', 'email', 'email TEXT');
      ensureColumn(d, 'users', 'workos_user_id', 'workos_user_id TEXT');
      d.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_workos ON users(workos_user_id)
              WHERE workos_user_id IS NOT NULL`);
      ensureColumn(d, 'sessions', 'workos_sid', 'workos_sid TEXT');
      // next_summary: a TLDR of the next step, between its title and its detail.
      ensureColumn(d, 'entries', 'next_summary', "next_summary TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 2,
    name: 'working-on-step',
    up(d) {
      // Who has taken a branch's next step (an assistant, with start_step) and
      // when it last gave news, so that nobody else starts it too. Logging on
      // the branch hands it on or frees it; after WORKING_HOURS without news it
      // goes quiet (store.js).
      ensureColumn(d, 'branches', 'working_by', 'working_by TEXT');
      ensureColumn(d, 'branches', 'working_since', 'working_since TEXT');
    },
  },
  {
    version: 3,
    name: 'project-look',
    up(d) {
      // A project's colour (one of PROJECT_COLORS, store.js; NULL = chosen
      // from its id, so no two neighbours start alike) and an optional emoji.
      ensureColumn(d, 'projects', 'color', 'color TEXT');
      ensureColumn(d, 'projects', 'icon', 'icon TEXT');
    },
  },
  {
    version: 4,
    name: 'done-title',
    up(d) {
      // A short title for what was done, which is what a dot of the line
      // shows; `done` stays as its text. Older entries keep it empty.
      ensureColumn(d, 'entries', 'done_title', "done_title TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 5,
    name: 'indexes-for-deletes',
    up(d) {
      // Deleting a branch makes SQLite look for the entries merged from it, and
      // deleting an entry for the branches forked at it. Without an index on
      // those columns it reads the whole table, every account's, while the
      // server waits: a project of 20 branches took 19 s to delete over 120,000
      // entries, and 2 ms with these.
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_entries_merged      ON entries(merged_branch_id) WHERE merged_branch_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_branches_parent     ON branches(parent_id)       WHERE parent_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_branches_fork       ON branches(fork_entry_id)   WHERE fork_entry_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_branches_merged_into ON branches(merged_into_id) WHERE merged_into_id IS NOT NULL;
      `);
    },
  },
  {
    version: 6,
    name: 'project-closed-at',
    up(d) {
      // When a project was closed: on a plan that keeps things a while
      // (retention.days), a closed project goes that many days later. The ones
      // already closed count from now, so none goes at once for want of a date.
      ensureColumn(d, 'projects', 'closed_at', 'closed_at TEXT');
      d.run("UPDATE projects SET closed_at = ? WHERE status = 'closed' AND closed_at IS NULL", new Date().toISOString());
    },
  },
  {
    version: 7,
    name: 'next-projects',
    up(d) {
      // In Cronum Work every module shares one database, and Projects has a
      // table called projects too: Next's goes by its own name. SQLite moves
      // the references of branches and entries, and the indexes, with it.
      d.exec('ALTER TABLE projects RENAME TO next_projects');
    },
  },
  {
    version: 8,
    name: 'indexes-for-history',
    up(d) {
      // Counting each project's steps taken (store.js, IS_STEP: something done,
      // or a merge) read every entry whole to look at its texts, on every load of
      // the board and the overview: 70 ms on 12,000 entries. A partial index on
      // the same words counts them on the index alone. The expression must stay
      // written exactly as IS_STEP writes it, or SQLite won't use it.
      // And what was logged on a branch since a time (session_review), by when it
      // was written, which idx_entries_branch (branch_id, date) doesn't cover.
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_entries_steps ON entries(project_id)
          WHERE (trim(done) <> '' OR trim(done_title) <> '' OR merged_branch_id IS NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_entries_branch_created ON entries(branch_id, created_at);
      `);
    },
  },
  {
    version: 9,
    name: 'branches-as-chips',
    up(d) {
      // Branches are no longer merged: a finished one stays where it ended, as
      // a chip, done (its last step says what it achieved) or abandoned (with
      // why, in close_note). What a merge said moves to the merged branch as
      // its last step; the merge entry keeps only the target's next step. One
      // with no next step stays too, empty: deleting it would bring back the
      // target's step it had finished and unhook a branch forked at it.
      // Closed branches were the abandoned ones.
      ensureColumn(d, 'branches', 'close_note', 'close_note TEXT');
      const merges = d.all(`SELECT e.* FROM entries e JOIN branches b ON b.id = e.merged_branch_id
        WHERE e.merged_branch_id IS NOT NULL`);
      for (const e of merges) {
        if (e.done.trim() || e.done_title.trim()) {
          d.run(`INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary,
              next_detail, created_at) VALUES (?, ?, ?, ?, ?, '', '', '', ?)`,
          e.project_id, e.merged_branch_id, e.date, e.done, e.done_title, e.created_at);
        }
        d.run("UPDATE entries SET done = '', done_title = '', merged_branch_id = NULL WHERE id = ?", e.id);
      }
      d.run('UPDATE entries SET merged_branch_id = NULL WHERE merged_branch_id IS NOT NULL');
      d.run("UPDATE branches SET status = 'done' WHERE status = 'merged'");
      d.run("UPDATE branches SET status = 'abandoned' WHERE status = 'closed'");
      d.run('UPDATE branches SET merged_into_id = NULL WHERE merged_into_id IS NOT NULL');
      // IS_STEP (store.js) no longer counts merges: the partial index must say the same words.
      d.exec(`
        DROP INDEX IF EXISTS idx_entries_steps;
        CREATE INDEX IF NOT EXISTS idx_entries_steps ON entries(project_id)
          WHERE (trim(done) <> '' OR trim(done_title) <> '');
      `);
    },
  },
  {
    version: 10,
    name: 'sharing',
    up(d) {
      // A project offered to someone, to follow it (view) or to log on it too (edit): suite-core's
      // sharing.js, as Tasks' lists and Notes' notebooks. It reaches them only once they accept.
      // By email, the offer also waits under the address it went to (next_address_offers),
      // whether an account has it or not, so the owner sees the same pending row either way and
      // whoever signs up with that address later finds the invitation (project-sharing.js).
      d.exec(`
CREATE TABLE IF NOT EXISTS next_project_shares (
  project_id INTEGER NOT NULL REFERENCES next_projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'view',
  accepted   INTEGER NOT NULL DEFAULT 0,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_next_project_shares_user ON next_project_shares(user_id, accepted);
CREATE TABLE IF NOT EXISTS next_address_offers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES next_projects(id) ON DELETE CASCADE,
  email      TEXT NOT NULL COLLATE NOCASE,
  permission TEXT NOT NULL DEFAULT 'view',
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, email)
);
CREATE INDEX IF NOT EXISTS idx_next_address_offers_email ON next_address_offers(email);
      `);
    },
  },
  {
    version: 11,
    name: 'public-link',
    up(d) {
      // A project's public page (public.js): whoever has the link sees it, read only, without an
      // account. The token is the link; NULL is no page. Turned off and on again, it is a new one.
      ensureColumn(d, 'next_projects', 'public_token', 'public_token TEXT');
      ensureColumn(d, 'next_projects', 'public_since', 'public_since TEXT');
      d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_next_projects_public ON next_projects(public_token) WHERE public_token IS NOT NULL');
    },
  },
  {
    version: 12,
    name: 'entry-logged-by',
    up(d) {
      // Who logged each entry: the account it was logged from, whatever assistant wrote it for
      // them through the MCP. Cronum Work's daily summary lists the steps someone logged on a day
      // (day.js), and on a shared project other people log too. Entries from before have nobody:
      // they count as their project's owner's. Deleting an account empties it, and without an
      // index SQLite would read every account's entries to find theirs (as in migration 5).
      ensureColumn(d, 'entries', 'logged_by', 'logged_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
      d.exec('CREATE INDEX IF NOT EXISTS idx_entries_logged_by ON entries(logged_by) WHERE logged_by IS NOT NULL');
    },
  },
  {
    version: 13,
    name: 'project-groups',
    up(d) {
      // The sidebar's groups of projects ("Work", "Home"…), as Tasks' groups of lists and
      // Notes' of notebooks: each person's own, also for the projects shared with them. Where each
      // person keeps a project (in which group, and in what order) is theirs too, one row per
      // person and project: a project shared with someone sits in their group, not the owner's.
      // No row is a project loose, ordered by name. A group deleted leaves its projects loose.
      d.exec(`
CREATE TABLE IF NOT EXISTS next_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_next_groups_user ON next_groups(user_id, position);
CREATE TABLE IF NOT EXISTS next_project_places (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES next_projects(id) ON DELETE CASCADE,
  group_id   INTEGER REFERENCES next_groups(id) ON DELETE SET NULL,
  position   INTEGER,
  UNIQUE (user_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_next_project_places_project ON next_project_places(project_id);
CREATE INDEX IF NOT EXISTS idx_next_project_places_group ON next_project_places(group_id) WHERE group_id IS NOT NULL;
      `);
    },
  },
  {
    version: 14,
    name: 'owner-index',
    up(d) {
      // The projects of an owner (SEEN, the search, sweep…) by an index of their own name. An index
      // name is one in the whole database, and in Cronum Work Projects' migrations run first: their
      // idx_projects_owner went with their table to projects_projects, so the baseline's
      // CREATE INDEX IF NOT EXISTS idx_projects_owner found the name taken and made nothing, and
      // every board read every account's projects. On its own, Next's idx_projects_owner is on
      // next_projects since migration 7 and is the same index: it goes, so it isn't kept twice.
      // Only that one: in Work the name is Projects', and it stays.
      d.exec('CREATE INDEX IF NOT EXISTS idx_next_projects_owner ON next_projects(owner_id, last_activity_at)');
      const old = d.get("SELECT tbl_name FROM sqlite_master WHERE type = 'index' AND name = 'idx_projects_owner'");
      if (old?.tbl_name === 'next_projects') d.exec('DROP INDEX idx_projects_owner');
    },
  },
  {
    version: 15,
    name: 'entry-updated-at',
    up(d) {
      // When an entry was last edited (store.js updateEntry), NULL if never: a live notice asks only
      // for what was written or edited since what the page has (GET /api/projects/:id?since=), not
      // the project's 300 latest entries with all their texts again. Whatever rewrites entries from
      // now on, a migration too, sets it, or the pages that have them keep the old texts.
      ensureColumn(d, 'entries', 'updated_at', 'updated_at TEXT');
    },
  },
  {
    version: 16,
    name: 'project-owner-since',
    up(d) {
      // Since when its owner has a project, set when it passes to an heir (store.js
      // handOverSharedProjects, suite-core ownership.handOver): what a plan keeps for a while only
      // (sweep) counts from then, so an heir on a plan that keeps less loses nothing at once of what
      // came to them (as Notes' notebooks.owner_since). NULL: theirs from the start.
      ensureColumn(d, 'next_projects', 'owner_since', 'owner_since TEXT');
    },
  },
  {
    version: 17,
    name: 'share-by-id',
    up(d) {
      // Whether an offer was made by picking the person (a chip, by id) rather than by typing an
      // address (suite-core sharing.js `byId`). Offers from before: picked when
      // nothing waits under their account's address on that project, else by address.
      ensureColumn(d, 'next_project_shares', 'by_id', 'by_id INTEGER NOT NULL DEFAULT 0');
      d.run(`UPDATE next_project_shares SET by_id = 1 WHERE accepted = 0 AND NOT EXISTS (
        SELECT 1 FROM next_address_offers a JOIN users u ON u.id = next_project_shares.user_id
        WHERE a.project_id = next_project_shares.project_id AND a.email = u.email COLLATE NOCASE)`);
    },
  },
  {
    version: 18,
    name: 'no-merge-columns',
    up(d) {
      // Branches stopped merging in migration 9, which emptied these two columns; nothing has read
      // or written them since. Their indexes go first: SQLite drops no column
      // an index names. A column-level REFERENCES doesn't stop the drop. Copies made before still
      // carry them, and come in without them (portable.js `dropped`).
      d.exec(`
        DROP INDEX IF EXISTS idx_branches_merged_into;
        DROP INDEX IF EXISTS idx_entries_merged;
      `);
      if (d.columnsOf('branches').includes('merged_into_id')) d.exec('ALTER TABLE branches DROP COLUMN merged_into_id');
      if (d.columnsOf('entries').includes('merged_branch_id')) d.exec('ALTER TABLE entries DROP COLUMN merged_branch_id');
    },
  },
];
