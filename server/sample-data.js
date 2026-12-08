/**
 * Next's part of Cronum Work's sample data (suite-core sample-data.js, Settings › Sample data):
 * with one button an account gets one example in every module, to try the app or record it
 * without typing anything, and with another it goes. The person chooses one of two stories
 * (`example`), and in Next each is one project with its main line and four branches, three of
 * them open side by side and one done, so the board shows what a project of Next looks like
 * after a few weeks of work:
 *   · `cafe`: the log of a small café that opens in about five weeks;
 *   · `app`: the log of a small team that ships version 1.0 of a habit app in a month.
 * Both are told in EXAMPLES, and made by the same code.
 *
 * Every text comes from the catalogs (`sample.cafe.*`, `sample.app.*` in public/i18n/<lang>.json),
 * in the language the host asks for. Every date is some days before `today` (the person's, in
 * their zone), at a time of that day, so the line reads as weeks of work and the daily summary
 * finds each step on its day.
 *
 * The rows are written here, not through createProject, forkBranch and addEntry, because the
 * story is in the past and those write the present: they date the project, the branches and the
 * entries now, a fork leaves from the tip it finds at the moment it is made, and the entry a fork
 * opens with would be one more entry the story doesn't have. So each row is written as those
 * functions write it, with the story's dates:
 *   · created_at of each entry is its date, as when a step is logged on the day: what was
 *     written "since" (session_review, a page's `?since=`, the admin's last activity) doesn't
 *     take an example made now for a session's work;
 *   · updated_at stays empty, so an edit of the person's shows as one;
 *   · nobody has a step taken (working_by), and each branch opens right after the step it
 *     leaves from, which was its branch's tip then;
 *   · every branch starts with a step taken, with no entry carrying only a next step: the line
 *     has exactly the story's dots;
 *   · without the plan's cap on projects (projects.max): an example must fit any account, Free
 *     at its cap included. It counts against the cap from then on, as any project does.
 * The branch that is done ends on the day of its last step, which is also when the plan's
 * retention (sweep) counts from: on Free (90 days) it stays for months.
 *
 * Taking it away deletes the whole project of the example, with whatever the person logged,
 * branched or changed in it since (Settings says so before): deleteProject, as their own
 * deletion does it, with its live notice, its places in the sidebar and whoever it was shared
 * with told. Next moves nothing from one project to another, so nothing of the example is
 * anywhere else, and nothing of the person's outside it is touched.
 */
import { get, run } from './db.js';
import { publish } from './events.js';
import { deleteProject, freeName } from './store.js';
import { translator } from './i18n.js';
import { addDays, currentZone, dayStart } from './suite/time.js';

const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;

/**
 * A step of a story: on which day before today and at what time of it, its title and text,
 * and, on a branch's latest, its next step. The keys are written whole, so the catalogs'
 * checks find every one of them.
 */
const step = (day, time, title, text, next = null, summary = null) => ({ day, time, title, text, next, summary });

/**
 * The two stories. Each has its project's name and look (one of PROJECT_COLORS and one emoji:
 * store.js cleanColor, cleanIcon) and its anchor; its main line, oldest first, whose last step
 * carries the project's next one; and its branches, in the order they were opened: from which
 * step of the main line (`from`, its index in `main`) and how many minutes after it (`after`),
 * their steps, their anchor and, for the one that is done, the note it closed with.
 *
 * The done branch's last step is the morning of the day the main line takes the step the last
 * branch leaves from, that afternoon. A day earlier, its lane would be free by then and the
 * last branch would take it (graph.js graphModel: a done branch frees its lane after its last
 * dot), so the board would show three lanes under the main line instead of four, and the done
 * branch's chip squeezed before the other's corner.
 */
const EXAMPLES = {
  cafe: {
    name: 'sample.cafe.project', color: 'brown', icon: '☕', anchor: 'opening',
    main: [
      step(-24, '10:30', 'sample.cafe.step.found', 'sample.cafe.step.foundText'),
      step(-20, '12:00', 'sample.cafe.step.lease', 'sample.cafe.step.leaseText'),
      step(-16, '17:30', 'sample.cafe.step.plan', 'sample.cafe.step.planText'),
      step(-10, '16:00', 'sample.cafe.step.budget', 'sample.cafe.step.budgetText', 'sample.cafe.next.open', 'sample.cafe.next.openSummary'),
    ],
    branches: [
      {
        name: 'sample.cafe.branch.funding', from: 1, after: 10, anchor: null,
        steps: [
          step(-17, '09:45', 'sample.cafe.step.loanAsked', 'sample.cafe.step.loanAskedText'),
          step(-10, '09:30', 'sample.cafe.step.loanGranted', 'sample.cafe.step.loanGrantedText'),
        ],
        note: 'sample.cafe.branch.fundingNote',
      },
      {
        name: 'sample.cafe.branch.works', from: 2, after: 10, anchor: 'works',
        steps: [
          step(-12, '11:15', 'sample.cafe.step.plansOk', 'sample.cafe.step.plansOkText'),
          step(-5, '10:10', 'sample.cafe.step.paintBudget', 'sample.cafe.step.paintBudgetText', 'sample.cafe.next.electrician', 'sample.cafe.next.electricianSummary'),
        ],
      },
      {
        name: 'sample.cafe.branch.menu', from: 2, after: 15, anchor: 'menu',
        steps: [
          step(-9, '18:20', 'sample.cafe.step.dishes', 'sample.cafe.step.dishesText'),
          step(-4, '17:00', 'sample.cafe.step.tasting', 'sample.cafe.step.tastingText', 'sample.cafe.next.prices', 'sample.cafe.next.pricesSummary'),
        ],
      },
      {
        name: 'sample.cafe.branch.brand', from: 3, after: 10, anchor: 'social',
        steps: [
          step(-8, '12:40', 'sample.cafe.step.logo', 'sample.cafe.step.logoText'),
          step(-2, '20:15', 'sample.cafe.step.instagram', 'sample.cafe.step.instagramText', 'sample.cafe.next.video', 'sample.cafe.next.videoSummary'),
        ],
      },
    ],
  },
  app: {
    name: 'sample.app.project', color: 'blue', icon: '📱', anchor: 'launch',
    main: [
      step(-26, '11:00', 'sample.app.step.idea', 'sample.app.step.ideaText'),
      step(-21, '16:30', 'sample.app.step.prototype', 'sample.app.step.prototypeText'),
      step(-15, '10:00', 'sample.app.step.plan', 'sample.app.step.planText'),
      step(-9, '17:00', 'sample.app.step.betaOpen', 'sample.app.step.betaOpenText', 'sample.app.next.launch', 'sample.app.next.launchSummary'),
    ],
    branches: [
      {
        name: 'sample.app.branch.design', from: 1, after: 10, anchor: null,
        steps: [
          step(-19, '12:15', 'sample.app.step.styleGuide', 'sample.app.step.styleGuideText'),
          step(-9, '09:45', 'sample.app.step.finalScreens', 'sample.app.step.finalScreensText'),
        ],
        note: 'sample.app.branch.designNote',
      },
      {
        name: 'sample.app.branch.app', from: 2, after: 10, anchor: 'scope',
        steps: [
          step(-12, '18:00', 'sample.app.step.login', 'sample.app.step.loginText'),
          step(-5, '11:30', 'sample.app.step.streaks', 'sample.app.step.streaksText', 'sample.app.next.notifications', 'sample.app.next.notificationsSummary'),
        ],
      },
      {
        name: 'sample.app.branch.launch', from: 2, after: 15, anchor: 'release-notes',
        steps: [
          step(-6, '13:00', 'sample.app.step.landing', 'sample.app.step.landingText'),
          step(-1, '19:10', 'sample.app.step.screenshots', 'sample.app.step.screenshotsText', 'sample.app.next.releaseNotes', 'sample.app.next.releaseNotesSummary'),
        ],
      },
      {
        name: 'sample.app.branch.beta', from: 3, after: 10, anchor: 'beta',
        steps: [
          step(-7, '10:20', 'sample.app.step.testers', 'sample.app.step.testersText'),
          step(-2, '18:30', 'sample.app.step.betaMeeting', 'sample.app.step.betaMeetingText', 'sample.app.next.fixes', 'sample.app.next.fixesSummary'),
        ],
      },
    ],
  },
};

/** The stories there are, for whoever asks which (the tests). */
export const SAMPLE_EXAMPLES = Object.keys(EXAMPLES);

/** Each kind of thing the seed says it made, by its table. A step is an entry, as the cards call it (cards.js). */
const TABLES = { project: 'next_projects', branch: 'branches', step: 'entries' };

/** A text as the store saves it: trimmed; a title or a summary on one line (store.js nextStep, doneParts). */
const line = (text) => String(text ?? '').trim().replace(/\s+/g, ' ');
const block = (text) => String(text ?? '').trim();

export const sampleData = {
  /**
   * Makes the project of `example` ('cafe' or 'app') for `userId`, in `locale`, dated around
   * `today`. Any other example is refused, and nothing is made.
   * → { items: [{ type, id }], anchors: { [name]: { type, id } } }
   */
  seed({ userId, locale, today, example }) {
    const story = Object.hasOwn(EXAMPLES, example) ? EXAMPLES[example] : null;
    if (!story) throw new TypeError(`no sample example "${example}"`);
    const t = translator(locale);
    const zone = currentZone();
    const instant = (day, time) => {
      const [h, m] = time.split(':').map(Number);
      return dayStart(zone, addDays(today, day)) + h * HOUR + m * MINUTE;
    };
    const iso = (ms) => new Date(ms).toISOString();

    const times = [...story.main, ...story.branches.flatMap((b) => b.steps)].map((s) => instant(s.day, s.time));
    // Its name, free among theirs: one of their own may already be called so.
    const { lastInsertRowid: projectId } = run(
      `INSERT INTO next_projects (owner_id, name, status, created_at, last_activity_at, color, icon)
       VALUES (?, ?, 'active', ?, ?, ?, ?)`, userId, freeName(userId, line(t(story.name))),
      iso(Math.min(...times)), iso(Math.max(...times)), story.color, story.icon,
    );
    const { lastInsertRowid: mainId } = run(
      "INSERT INTO branches (project_id, name, is_main, status, created_at) VALUES (?, NULL, 1, 'open', ?)",
      projectId, iso(Math.min(...times)),
    );
    const items = [{ type: 'project', id: projectId }, { type: 'branch', id: mainId }];

    const log = (branchId, s) => {
      const at = iso(instant(s.day, s.time));
      const { lastInsertRowid: id } = run(
        `INSERT INTO entries (project_id, branch_id, date, done, done_title, next, next_summary, next_detail, created_at, logged_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
        projectId, branchId, at, block(t(s.text)), line(t(s.title)),
        s.next ? line(t(s.next)) : '', s.summary ? line(t(s.summary)) : '', at, userId,
      );
      items.push({ type: 'step', id });
      return { id, at };
    };

    const mainSteps = story.main.map((s) => log(mainId, s));
    const anchors = { [story.anchor]: { type: 'project', id: projectId } };
    for (const b of story.branches) {
      const fork = mainSteps[b.from];
      const { lastInsertRowid: branchId } = run(
        `INSERT INTO branches (project_id, name, is_main, status, parent_id, fork_entry_id, created_at)
         VALUES (?, ?, 0, 'open', ?, ?, ?)`, projectId, line(t(b.name)), mainId, fork.id, iso(Date.parse(fork.at) + b.after * MINUTE),
      );
      items.push({ type: 'branch', id: branchId });
      if (b.anchor) anchors[b.anchor] = { type: 'branch', id: branchId };
      const steps = b.steps.map((s) => log(branchId, s));
      // Done with its last step, as a step that closes a branch is (addEntry, closeBranch), with
      // what it achieved in its note.
      if (b.note) {
        run("UPDATE branches SET status = 'done', close_note = ?, closed_at = ? WHERE id = ?",
          block(t(b.note)), steps.at(-1).at, branchId);
      }
    }
    publish({ userId, projectId });
    return { items, anchors };
  },

  /**
   * Takes the example away: the project of each thing it made, whole, with everything in it
   * now, the person's own steps and branches too (deleteProject). Only a project of theirs: one
   * that is someone else's is not theirs to delete. A thing already gone counts as removed.
   * → { removed: [{ type, id }] }
   */
  remove({ userId, items = [] }) {
    const known = items.filter((item) => Object.hasOwn(TABLES, item?.type));
    const rowOf = (item) => get(`SELECT * FROM ${TABLES[item.type]} WHERE id = ?`, Number(item.id));
    const projects = new Set();
    for (const item of known) {
      const row = rowOf(item);
      if (row) projects.add(item.type === 'project' ? row.id : row.project_id);
    }
    for (const id of projects) {
      if (get('SELECT owner_id FROM next_projects WHERE id = ?', id)?.owner_id === userId) deleteProject(userId, id);
    }
    return { removed: known.filter((item) => !rowOf(item)).map(({ type, id }) => ({ type, id })) };
  },
};
