/**
 * Next's part of Cronum Work's sample data (server/sample-data.js), called as a host calls it
 * (suite-core sample-data.js): inside the person's zone and a transaction, with the items it was
 * given back as the host keeps them (ids as text). For each of the two stories, the café's and
 * the app's: its project with its line as the board draws it, its dates in the past and none of
 * it marked as edited; taking it away whole, whatever the person logged or changed in it, and
 * nothing of theirs outside it; in every language, from the catalogs; on Free at its cap; beside
 * a project of the same name. And two accounts apart, an example that isn't one, and a project of
 * the example shared with someone. Run with the suite's plans (PLANS=cronum-work), so the caps
 * and the retention are Free's.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the store opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-sample-'));
process.env.PLANS = 'cronum-work';
const { suite } = await import('../server/platform.js');
const { createModule } = await import('../server/module.js');
const { SAMPLE_EXAMPLES } = await import('../server/sample-data.js');
const store = await import('../server/store.js');
const groups = await import('../server/groups.js');
const { day } = await import('../server/day.js');
const { TITLE_MAX: MCP_TITLE_MAX } = await import('../server/mcp-tools.js');
const { inZoneOf, todayFor, addDays, daySpan, zoneOf } = await import('../server/suite/time.js');

const { run, get, all, tx } = suite.database;
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it'];
const catalog = Object.fromEntries(LANGUAGES.map((lang) => [lang,
  JSON.parse(readFileSync(new URL(`../public/i18n/${lang}.json`, import.meta.url), 'utf8'))]));
const es = catalog.es;

const { sampleData, cards } = createModule();

/**
 * The two stories, as they should come out: each step's key (`<prefix>step.<key>`, its text
 * `<key>Text`) and its day from today, oldest first; each branch's step of the main line it
 * leaves from, its next step and its anchor; the done one's note.
 */
const STORIES = {
  cafe: {
    prefix: 'sample.cafe.', color: 'brown', icon: '☕', anchor: 'opening',
    main: [['found', -24], ['lease', -20], ['plan', -16], ['budget', -10]], next: ['open', 'openSummary'],
    branches: [
      { key: 'funding', from: 1, steps: [['loanAsked', -17], ['loanGranted', -10]], note: 'fundingNote' },
      { key: 'works', from: 2, steps: [['plansOk', -12], ['paintBudget', -5]], next: ['electrician', 'electricianSummary'], anchor: 'works' },
      { key: 'menu', from: 2, steps: [['dishes', -9], ['tasting', -4]], next: ['prices', 'pricesSummary'], anchor: 'menu' },
      { key: 'brand', from: 3, steps: [['logo', -8], ['instagram', -2]], next: ['video', 'videoSummary'], anchor: 'social' },
    ],
  },
  app: {
    prefix: 'sample.app.', color: 'blue', icon: '📱', anchor: 'launch',
    main: [['idea', -26], ['prototype', -21], ['plan', -15], ['betaOpen', -9]], next: ['launch', 'launchSummary'],
    branches: [
      { key: 'design', from: 1, steps: [['styleGuide', -19], ['finalScreens', -9]], note: 'designNote' },
      { key: 'app', from: 2, steps: [['login', -12], ['streaks', -5]], next: ['notifications', 'notificationsSummary'], anchor: 'scope' },
      { key: 'launch', from: 2, steps: [['landing', -6], ['screenshots', -1]], next: ['releaseNotes', 'releaseNotesSummary'], anchor: 'release-notes' },
      { key: 'beta', from: 3, steps: [['testers', -7], ['betaMeeting', -2]], next: ['fixes', 'fixesSummary'], anchor: 'beta' },
    ],
  },
};
const keysOf = (example) => Object.keys(es).filter((key) => key.startsWith(STORIES[example].prefix));

let people = 0;
/** An account of its own, in Madrid's time: on Free, as nothing grants it more. */
function account() {
  people += 1;
  const user = suite.accounts.create({ username: `sample${people}`, password: `sample${people}-secret-1`, email: `sample${people}@example.com`, displayName: `Sample ${people}` });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz: 'Europe/Madrid' }), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
}

/** What the host does: the seed in the person's zone and a transaction, its items kept as text. */
function seed(user, example, locale = 'es') {
  const today = todayFor(user);
  const made = inZoneOf(user, () => tx(() => sampleData.seed({ user, userId: user.id, locale, today, example })));
  assert.equal(typeof made.then, 'undefined', 'synchronous');
  const items = made.items.map((item) => ({ type: item.type, id: String(item.id) }));
  const project = get('SELECT * FROM next_projects WHERE id = ?', Number(made.anchors[STORIES[example].anchor].id));
  return { ...made, items, today, project };
}

function remove(user, items) {
  const answer = inZoneOf(user, () => tx(() => sampleData.remove({ user, userId: user.id, items })));
  assert.equal(typeof answer.then, 'undefined', 'synchronous');
  return answer.removed;
}

const branchesOf = (projectId) => all('SELECT * FROM branches WHERE project_id = ? ORDER BY id', projectId);
const entriesOf = (branchId) => all('SELECT * FROM entries WHERE branch_id = ? ORDER BY date, id', branchId);
const mainOf = (projectId) => branchesOf(projectId).find((b) => b.is_main);
const branchOf = (project, example, key, c = es) => branchesOf(project.id).find((b) => b.name === c[`${STORIES[example].prefix}branch.${key}`]);
const gone = (projectId) => !get('SELECT 1 AS x FROM next_projects WHERE id = ?', projectId)
  && !get('SELECT 1 AS x FROM branches WHERE project_id = ?', projectId)
  && !get('SELECT 1 AS x FROM entries WHERE project_id = ?', projectId);
const sorted = (refs) => refs.map((r) => `${r.type}:${r.id}`).sort();
/** Everything of a project, to tell it was left as it was. */
const snapshot = (projectId) => ({
  project: get('SELECT * FROM next_projects WHERE id = ?', projectId),
  branches: branchesOf(projectId),
  entries: all('SELECT * FROM entries WHERE project_id = ? ORDER BY id', projectId),
});

/** The day an instant falls on in the person's zone, from today. */
const dayOf = (user, instant) => {
  for (let offset = -40; offset <= 1; offset += 1) {
    const { from, to } = daySpan(zoneOf(user), addDays(todayFor(user), offset));
    if (instant >= from && instant < to) return offset;
  }
  return null;
};

test('there are the two stories, and an example that isn’t one is refused with nothing made', () => {
  assert.deepEqual(SAMPLE_EXAMPLES, ['cafe', 'app']);
  const user = account();
  for (const example of [undefined, '', 'shop', 'toString', 'CAFE']) {
    assert.throws(() => seed(user, example), TypeError, String(example));
  }
  assert.equal(get('SELECT COUNT(*) AS n FROM next_projects WHERE owner_id = ?', user.id).n, 0);
});

for (const example of SAMPLE_EXAMPLES) {
  const S = STORIES[example];
  const key = (rest) => `${S.prefix}${rest}`;

  test(`${example}, seeded in Spanish: its project, its main line and four branches, dated before today`, () => {
    const user = account();
    const before = new Date().toISOString();
    const { items, anchors, project } = seed(user, example);

    assert.equal(project.name, es[key('project')]);
    assert.equal(project.owner_id, user.id);
    assert.equal(project.status, 'active');
    assert.equal(project.color, S.color);
    assert.equal(project.icon, S.icon);
    assert.ok(store.PROJECT_COLORS.includes(project.color));

    const branches = branchesOf(project.id);
    assert.equal(branches.length, 5);
    const main = mainOf(project.id);
    assert.equal(main.name, null);
    assert.equal(main.status, 'open');
    assert.deepEqual(branches.filter((b) => !b.is_main).map((b) => b.name), S.branches.map((b) => es[key(`branch.${b.key}`)]));

    // Every step on its day, with its texts; only each open branch's latest has a next step.
    let count = 0;
    for (const { branch, steps, next } of [{ branch: main, steps: S.main, next: S.next },
      ...S.branches.map((b) => ({ branch: branchOf(project, example, b.key), steps: b.steps, next: b.next }))]) {
      const entries = entriesOf(branch.id);
      assert.equal(entries.length, steps.length, branch.name);
      entries.forEach((e, i) => {
        const [name, offset] = steps[i];
        assert.equal(e.done_title, es[key(`step.${name}`)]);
        assert.equal(e.done, es[key(`step.${name}Text`)]);
        assert.equal(dayOf(user, e.date), offset, `${name} on its day`);
        assert.equal(e.created_at, e.date, 'written on its day');
        assert.equal(e.updated_at, null, 'never edited');
        assert.equal(e.logged_by, user.id);
        assert.equal(e.next_detail, '');
        const last = i === entries.length - 1;
        assert.equal(e.next, last && next ? es[key(`next.${next[0]}`)] : '', `${name}: its next step`);
        assert.equal(e.next_summary, last && next ? es[key(`next.${next[1]}`)] : '');
        count += 1;
      });
      assert.equal(branch.working_by, null);
      assert.equal(branch.working_since, null);
    }
    assert.equal(count, 12);

    // Each branch leaves the main line at its step, right after it, while that step is the tip;
    // the done one with its note, closed with its last step.
    const mainSteps = entriesOf(main.id);
    for (const s of S.branches) {
      const b = branchOf(project, example, s.key);
      assert.equal(b.parent_id, main.id);
      assert.equal(b.fork_entry_id, mainSteps[s.from].id, `${s.key} forks at its step`);
      assert.ok(b.created_at > mainSteps[s.from].date && b.created_at < entriesOf(b.id)[0].date, `${s.key} opens after it`);
      assert.ok(s.from + 1 >= mainSteps.length || b.created_at < mainSteps[s.from + 1].date, `${s.key} opens while it is the tip`);
      if (s.note) {
        assert.equal(b.status, 'done');
        assert.equal(b.close_note, es[key(`branch.${s.note}`)]);
        assert.equal(b.closed_at, entriesOf(b.id).at(-1).date);
        assert.equal(dayOf(user, b.closed_at), dayOf(user, mainSteps.at(-1).date), 'done the day the last branch leaves');
        assert.ok(b.closed_at < mainSteps.at(-1).date, '…in the morning, before that step');
      } else {
        assert.equal(b.status, 'open');
        assert.equal(b.closed_at, null);
      }
    }

    // The project began with its first step and was last worked on with its latest.
    assert.equal(project.created_at, mainSteps[0].date);
    assert.equal(main.created_at, project.created_at);
    assert.equal(project.last_activity_at, get('SELECT MAX(date) AS d FROM entries WHERE project_id = ?', project.id).d);

    // What it made, and the anchors by their part in the story, each a card the person may change.
    assert.equal(items.length, 18);
    assert.ok(items.every((i) => Object.keys(i).join() === 'type,id'), 'no stamps');
    assert.deepEqual(sorted(items), sorted([
      { type: 'project', id: project.id },
      ...branches.map((b) => ({ type: 'branch', id: b.id })),
      ...all('SELECT id FROM entries WHERE project_id = ?', project.id).map((e) => ({ type: 'step', id: e.id })),
    ]));
    assert.deepEqual(anchors, Object.fromEntries([
      [S.anchor, { type: 'project', id: project.id }],
      ...S.branches.filter((b) => b.anchor).map((b) => [b.anchor, { type: 'branch', id: branchOf(project, example, b.key).id }]),
    ]));
    for (const ref of Object.values(anchors)) assert.equal(cards[ref.type].editable(user, ref.id), true);

    // The board has it, the daily summary finds a step on its day, and nothing reads as this session's work.
    assert.ok(store.listProjects(user.id).some((p) => p.id === project.id));
    const found = inZoneOf(user, () => day.done(user, { day: addDays(todayFor(user), S.main[0][1]) }));
    assert.deepEqual(found.map((s) => s.title), [es[key(`step.${S.main[0][0]}`)]]);
    const session = store.sessionActivity(user.id, { since: before });
    assert.deepEqual([session.held.length, session.touched.length, session.closedProjects.length], [0, 0, 0]);
  });

  test(`${example}, its line as the board draws it: main and four lanes, the done one second, each fork at its step`, async () => {
    const user = account();
    const { project } = seed(user, example);
    const { installBoardDom } = await import('./board-dom.js');
    installBoardDom();
    const { graphModel } = await import('../public/js/graph.js');
    const model = graphModel(store.projectDetail(user.id, project.id));
    const lanes = [mainOf(project.id), ...S.branches.map((b) => branchOf(project, example, b.key))].map((b) => model.laneOf.get(b.id));
    assert.deepEqual(lanes, [0, 1, 2, 3, 4]);
    assert.equal(model.laneCount, 5);
    assert.equal(model.entries.length, 12, 'a dot per step, none more');
    for (const span of model.spans.filter((s) => !s.branch.is_main)) {
      assert.equal(span.origin.col, model.colOf.get(span.branch.fork_entry_id), 'the corner leaves from its step');
      assert.equal(span.cut, false);
    }
    assert.equal(model.spans[1].branch.status, 'done');
    assert.equal(model.spans[1].chip, true, 'done, with its chip');
    assert.deepEqual(model.spans.filter((s) => s.card).map((s) => s.lane), [0, 2, 3, 4], 'a card on main and each open branch');
  });

  test(`${example}, removed right after seeding: the whole project goes, and what was theirs stays as it was`, () => {
    const user = account();
    const own = store.createProject(user.id, { name: 'My shop', doneTitle: 'Opened', done: 'The shop is open.', next: 'Sell more' });
    store.addEntry(user.id, own.id, { doneTitle: 'First sale', done: 'Sold one.', next: 'Sell another' });
    const ownBefore = snapshot(own.id);
    const { items, project } = seed(user, example);
    assert.deepEqual(snapshot(own.id), ownBefore, 'seeding leaves it alone');

    assert.deepEqual(sorted(remove(user, items)), sorted(items));
    assert.ok(gone(project.id), 'no project, branch or step of it is left (Next has no trash)');
    assert.deepEqual(snapshot(own.id), ownBefore);
    // Asked again: all of it already gone, which counts as removed.
    assert.deepEqual(sorted(remove(user, items)), sorted(items));
  });

  test(`${example}, removed after the person wrote in it and used it: all of it goes, theirs included, and nothing outside`, () => {
    const user = account();
    const own = store.createProject(user.id, { name: 'My own project', doneTitle: 'Begun', done: 'Begun.', next: 'Go on' });
    const ownBefore = snapshot(own.id);
    const { items, project } = seed(user, example);
    const [first, second, third, fourth] = S.branches.map((b) => branchOf(project, example, b.key));
    // What they wrote: a step of their own, a branch of their own, a step's text, a name, a note.
    const theirs = store.addEntry(user.id, project.id, { branchId: second.id, doneTitle: 'Booked', done: 'Monday at nine.', next: 'Buy what is needed' }).entry;
    const fork = store.forkBranch(user.id, project.id, { fromBranchId: third.id, name: 'A path of mine', next: 'Ask about it' });
    store.updateEntry(user.id, entriesOf(fourth.id)[0].id, { done: 'Rewritten by me.' });
    store.updateBranch(user.id, first.id, { note: 'My own note.' });
    store.updateBranch(user.id, third.id, { name: 'Renamed by me' });
    store.updateProject(user.id, project.id, { name: 'My name for it', color: 'olive', icon: '🌱' });
    // What they did with it: a step taken, a branch abandoned, a date moved, paused, in a group.
    store.takeStep(user.id, fourth.id, { by: 'Claude Code' });
    store.updateBranch(user.id, fork.branch.id, { status: 'abandoned' });
    const moved = entriesOf(mainOf(project.id).id)[0];
    store.updateEntry(user.id, moved.id, { date: new Date(Date.parse(moved.date) - 86400000).toISOString() });
    store.updateProject(user.id, project.id, { status: 'paused' });
    const group = groups.createGroup(user.id, { name: 'Examples' });
    groups.placeProject(user.id, project.id, { groupId: group.id });
    groups.placeProject(user.id, own.id, { groupId: group.id });

    assert.deepEqual(sorted(remove(user, items)), sorted(items), 'every thing it made, changed or not');
    assert.ok(gone(project.id));
    assert.equal(get('SELECT 1 AS x FROM entries WHERE id = ?', theirs.id), undefined, 'their step went with it');
    assert.equal(get('SELECT 1 AS x FROM branches WHERE id = ?', fork.branch.id), undefined, 'their branch too');
    assert.equal(get('SELECT 1 AS x FROM next_project_places WHERE project_id = ?', project.id), undefined, 'its place in the sidebar');
    // Theirs outside it stays: their project, as it was, and their group, with their project in it.
    assert.deepEqual(snapshot(own.id), ownBefore);
    assert.ok(get('SELECT 1 AS x FROM next_groups WHERE id = ?', group.id));
    assert.equal(get('SELECT group_id FROM next_project_places WHERE project_id = ?', own.id).group_id, group.id);
  });

  test(`${example}, a step of it the person deleted counts as removed, and the rest goes`, () => {
    const user = account();
    const { items, project } = seed(user, example);
    const deleted = entriesOf(branchOf(project, example, S.branches[2].key).id)[0];
    store.deleteEntry(user.id, deleted.id);
    assert.deepEqual(sorted(remove(user, items)), sorted(items));
    assert.ok(gone(project.id));
  });

  test(`${example}, on Free with its ten projects: it comes all the same, and the cap still holds after it`, () => {
    const user = account();
    for (let i = 1; i <= 10; i += 1) store.createProject(user.id, { name: `Project ${i}`, next: 'Start it' });
    assert.throws(() => store.createProject(user.id, { name: 'Project 11' }), (err) => err.code === 'plan_limit');
    const { project, items } = seed(user, example);
    assert.equal(project.name, es[key('project')]);
    assert.equal(items.length, 18);
    assert.equal(store.activeProjectsOf(user.id), 11);
    assert.throws(() => store.createProject(user.id, { name: 'Project 12' }), (err) => err.code === 'plan_limit');
  });

  test(`${example}, on Free the plan’s sweep leaves it whole: its oldest step is weeks away from the 90 days`, () => {
    const user = account();
    const { project } = seed(user, example);
    const rows = () => [branchesOf(project.id).length, all('SELECT id FROM entries WHERE project_id = ?', project.id).length];
    store.sweep();
    assert.deepEqual(rows(), [5, 12]);
  });

  test(`${example}, beside a project of theirs already called so: it takes a free name, and theirs is left alone`, () => {
    const user = account();
    const name = es[key('project')].toLocaleLowerCase('es');
    const own = store.createProject(user.id, { name, next: 'Open it' });
    const { project } = seed(user, example);
    assert.equal(project.name, `${es[key('project')]} (2)`);
    assert.equal(get('SELECT name FROM next_projects WHERE id = ?', own.id).name, name);
  });

  test(`${example}, in each of the five languages: every text from that language’s catalog`, () => {
    const keys = keysOf(example);
    for (const lang of LANGUAGES) {
      assert.deepEqual(Object.keys(catalog[lang]).filter((k) => k.startsWith(S.prefix)), keys, `${lang}: the same keys, in the same order`);
      for (const k of keys) assert.ok(String(catalog[lang][k]).trim(), `${lang} ${k}`);
    }
    for (const lang of LANGUAGES) {
      const c = catalog[lang];
      const user = account();
      const { project } = seed(user, example, lang);
      assert.equal(project.name, c[key('project')]);
      const used = new Set([key('project')]);
      for (const { branch, steps, next, note, name } of [{ branch: mainOf(project.id), steps: S.main, next: S.next },
        ...S.branches.map((b) => ({ branch: branchOf(project, example, b.key, c), steps: b.steps, next: b.next, note: b.note, name: key(`branch.${b.key}`) }))]) {
        assert.ok(branch, `${lang} ${name}`);
        if (name) used.add(name);
        const entries = entriesOf(branch.id);
        steps.forEach(([s], i) => {
          assert.equal(entries[i].done_title, c[key(`step.${s}`)], `${lang} ${s}`);
          assert.equal(entries[i].done, c[key(`step.${s}Text`)]);
          used.add(key(`step.${s}`)).add(key(`step.${s}Text`));
        });
        if (next) {
          assert.equal(entries.at(-1).next, c[key(`next.${next[0]}`)]);
          assert.equal(entries.at(-1).next_summary, c[key(`next.${next[1]}`)]);
          next.forEach((n) => used.add(key(`next.${n}`)));
        }
        if (note) {
          assert.equal(branch.close_note, c[key(`branch.${note}`)]);
          used.add(key(`branch.${note}`));
        }
      }
      assert.deepEqual([...used].sort(), [...keys].sort(), `${lang}: every text of the story is used`);

      // Each text fits what Next takes, so a translation can't make a step the app would refuse:
      // names, titles and summaries within the store's limits, next steps within the assistant's.
      for (const k of keys) {
        const value = c[k];
        if (k === key('project') || (k.startsWith(key('branch.')) && !k.endsWith('Note'))) assert.ok(value.length <= store.NAME_MAX, `${lang} ${k}`);
        if (k.startsWith(key('step.')) && !k.endsWith('Text')) assert.ok(value.length <= store.TITLE_MAX, `${lang} ${k}`);
        if (k.startsWith(key('next.')) && k.endsWith('Summary')) assert.ok(value.length <= store.SUMMARY_MAX && !/\n/.test(value), `${lang} ${k}`);
        else if (k.startsWith(key('next.'))) assert.ok(value.length <= MCP_TITLE_MAX, `${lang} ${k}: at most ${MCP_TITLE_MAX}`);
      }
    }
  });
}

test('two accounts at once, one with each story: each has its own, and neither removing touches the other’s', () => {
  const ann = account();
  const bea = account();
  const a = seed(ann, 'cafe');
  const b = seed(bea, 'app');
  const c = seed(account(), 'cafe');
  assert.equal(c.project.name, es['sample.cafe.project'], 'the same name is free in each account');
  assert.ok(!store.listProjects(bea.id).some((p) => p.id === a.project.id));
  assert.ok(!store.listProjects(ann.id).some((p) => p.id === b.project.id));
  const bBefore = snapshot(b.project.id);
  // Someone else's items, as nobody but a broken host would pass them: nothing of theirs goes.
  assert.deepEqual(remove(bea, a.items), []);
  assert.ok(get('SELECT 1 AS x FROM next_projects WHERE id = ?', a.project.id));
  assert.deepEqual(sorted(remove(ann, a.items)), sorted(a.items));
  assert.ok(gone(a.project.id));
  assert.deepEqual(snapshot(b.project.id), bBefore);
});

test('a project of the example they shared goes for the others too, and whatever the others have of their own stays', () => {
  const owner = account();
  const friend = account();
  const { items, project } = seed(owner, 'app');
  run("INSERT INTO next_project_shares (project_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, ?)",
    project.id, friend.id, new Date().toISOString());
  const branch = branchOf(project, 'app', 'beta');
  store.addEntry(friend.id, project.id, { branchId: branch.id, doneTitle: 'Tried it', done: 'On my phone.', next: 'Tell them' });
  const friends = store.createProject(friend.id, { name: 'My own', next: 'Start' });
  const friendsBefore = snapshot(friends.id);

  assert.deepEqual(sorted(remove(owner, items)), sorted(items));
  assert.ok(gone(project.id));
  assert.equal(get('SELECT 1 AS x FROM next_project_shares WHERE project_id = ?', project.id), undefined);
  assert.ok(!store.listProjects(friend.id).some((p) => p.id === project.id), 'gone from their board');
  assert.deepEqual(snapshot(friends.id), friendsBefore);
});
