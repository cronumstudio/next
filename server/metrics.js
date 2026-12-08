/**
 * What Next gives the admin's Usage tab (suite-core metrics.js, through createModule().metrics):
 * whether Next is used, and how. Counts only, never a name, a step or any text of anyone's, and
 * in a fixed number of statements however many people there are (GROUP BY, one per figure).
 *
 * - `made`: the steps logged (IS_STEP: something done; the entry a branch opens with, carrying only
 *   its pending step, is none), by whose they are and by the UTC day they were logged. Whose a step
 *   is: the account it was logged from (`entries.logged_by`, whatever assistant wrote it for them),
 *   or the project's owner when it has no author, as day.js reads it.
 * - `figures`: over the period from `since`, five of them: the projects that got a step, the ones
 *   started, the branches opened, the steps logged by someone other than the project's owner (a
 *   project shared to edit) and, as it is now, the projects shared with someone. Next does not
 *   record whether a step was typed or written by an assistant, so that split is the host's:
 *   it counts the assistants' calls from the audit log.
 *
 * `excluded` (test accounts and administrators) leaves out whoever made a step, owns a project
 * or a branch, or shares one. Every date is the ISO text it is stored as, so `since` compares as it is.
 */
import { all } from './db.js';
import { IS_STEP } from './store.js';

const L = (en, es, fr, de, it) => ({ en, es, fr, de, it });

/** The words, by language: the host picks the administrator's, else English (the admin's own page, not the catalogs'). */
const WORDS = {
  made: L('Steps logged', 'Pasos registrados', 'Étapes enregistrées', 'Protokollierte Schritte', 'Passi registrati'), // i18n-exempt: the admin's page reads these, in its language
  active: L('Projects with a step', 'Proyectos con algún paso', 'Projets avec une étape', 'Projekte mit einem Schritt', 'Progetti con un passo'), // i18n-exempt: the admin's page reads these, in its language
  started: L('Projects started', 'Proyectos empezados', 'Projets commencés', 'Begonnene Projekte', 'Progetti iniziati'), // i18n-exempt: the admin's page reads these, in its language
  branches: L('Branches opened', 'Ramas abiertas', 'Branches ouvertes', 'Geöffnete Zweige', 'Rami aperti'), // i18n-exempt: the admin's page reads these, in its language
  others: L('Steps by someone else', 'Pasos de otra persona', 'Étapes de quelqu’un d’autre', 'Schritte von jemand anderem', 'Passi di un’altra persona'), // i18n-exempt: the admin's page reads these, in its language
  othersHint: L('in a project shared to edit', 'en un proyecto compartido para editar', 'dans un projet partagé en modification', 'in einem zum Bearbeiten geteilten Projekt', 'in un progetto condiviso in modifica'), // i18n-exempt: the admin's page reads these, in its language
  shared: L('Projects shared', 'Proyectos compartidos', 'Projets partagés', 'Geteilte Projekte', 'Progetti condivisi'), // i18n-exempt: the admin's page reads these, in its language
  sharedHint: L('with someone, now', 'con alguien, ahora', 'avec quelqu’un, maintenant', 'mit jemandem, jetzt', 'con qualcuno, ora'), // i18n-exempt: the admin's page reads these, in its language
  period: L('over the period shown', 'en el periodo mostrado', 'sur la période affichée', 'im gezeigten Zeitraum', 'nel periodo mostrato'), // i18n-exempt: the admin's page reads these, in its language
};

const NOT_EXCLUDED = (column) => `${column} NOT IN (SELECT value FROM json_each(?))`;

export function metrics({ since, excluded } = {}) {
  const from = String(since ?? '');
  const out = JSON.stringify([...(excluded ?? [])].map(Number));

  const rows = all(
    `SELECT COALESCE(e.logged_by, p.owner_id) AS user_id, substr(e.created_at, 1, 10) AS day, COUNT(*) AS count
     FROM entries e JOIN next_projects p ON p.id = e.project_id
     WHERE e.created_at >= ? AND ${IS_STEP('e.')} AND ${NOT_EXCLUDED('COALESCE(e.logged_by, p.owner_id)')}
     GROUP BY user_id, day ORDER BY day, user_id`,
    from, out,
  ).map((r) => ({ user_id: r.user_id, day: r.day, count: Number(r.count) }));

  // Of the steps in the period: the projects that got one, and those logged by another account
  // than their project's owner. Whose they are is who logged them, as in `made`.
  const steps = all(
    `SELECT COUNT(DISTINCT e.project_id) AS projects,
            COALESCE(SUM(e.logged_by IS NOT NULL AND e.logged_by <> p.owner_id), 0) AS others
     FROM entries e JOIN next_projects p ON p.id = e.project_id
     WHERE e.created_at >= ? AND ${IS_STEP('e.')} AND ${NOT_EXCLUDED('COALESCE(e.logged_by, p.owner_id)')}`,
    from, out,
  )[0] ?? {};
  const started = all(
    `SELECT COUNT(*) AS n FROM next_projects p WHERE p.created_at >= ? AND ${NOT_EXCLUDED('p.owner_id')}`,
    from, out,
  )[0]?.n ?? 0;
  // The main branch is born with its project: only the ones opened after it are a choice.
  const branches = all(
    `SELECT COUNT(*) AS n FROM branches b JOIN next_projects p ON p.id = b.project_id
     WHERE b.is_main = 0 AND b.created_at >= ? AND ${NOT_EXCLUDED('p.owner_id')}`,
    from, out,
  )[0]?.n ?? 0;
  const shared = all(
    `SELECT COUNT(DISTINCT s.project_id) AS n FROM next_project_shares s JOIN next_projects p ON p.id = s.project_id
     WHERE s.accepted = 1 AND ${NOT_EXCLUDED('p.owner_id')}`,
    out,
  )[0]?.n ?? 0;

  return {
    made: { label: WORDS.made, rows },
    figures: [
      { label: WORDS.active, value: Number(steps.projects ?? 0), hint: WORDS.period },
      { label: WORDS.started, value: Number(started), hint: WORDS.period },
      { label: WORDS.branches, value: Number(branches), hint: WORDS.period },
      { label: WORDS.others, value: Number(steps.others ?? 0), hint: WORDS.othersHint },
      { label: WORDS.shared, value: Number(shared), hint: WORDS.sharedHint },
    ],
  };
}
