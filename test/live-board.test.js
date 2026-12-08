/**
 * A live notice on the board (another assistant logged a step): only the project it names is
 * asked for and drawn again, the rest of the board stays as it is on screen, and a line the person
 * slid back into its history stays there, with that history. Drawn in a fake page
 * (board-dom.js) with a board of 40 projects of 300 steps; scripts/bench-live-board.js measures it.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount, logStep, boardForm, sinceForm, byActivity } from './board-data.js';

let page;
let main;
let state;
let stateModule;
let graph;
let account;
let nextId = 10_000_000;
/** The entries each answer for one project carried, by its id: with `since`, only what is new. */
const carried = new Map();
const controller = new AbortController();
const requested = [];

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
    page.frame();
  }
};
const cards = () => main.querySelectorAll('article');
const articleOf = (id) => main.querySelector(`[data-ref="next:project:${id}"]`)?.parentNode ?? null;
const lineOf = (id) => articleOf(id)?.querySelector('.graph') ?? null;
const dotsOf = (id) => lineOf(id)?.querySelectorAll('.graph__dot').length ?? 0;
const notice = (projectId) => stateModule.applyLive([{ event: 'change', id: '1', data: { project_id: projectId } }]);
// The person slides a line: a scroll with no input before it is the browser's, and the line keeps to its end.
const slideTo = (line, left) => { line.dispatch('wheel'); line.scrollLeft = left; };
const change = (id, fn) => { account = account.map((p) => (p.id === id ? fn(p) : p)); };

before(async () => {
  page = installBoardDom();
  stateModule = await import('../public/js/state.js');
  ({ state } = stateModule);
  const { renderBoard } = await import('../public/js/board.js');
  const { renderProject } = await import('../public/js/project.js');
  graph = await import('../public/js/graph.js');
  account = makeAccount({ projects: 40, steps: 300 });
  const find = (id) => account.find((p) => p.id === id);
  page.routes.set('/api/projects?status=open&limit=40&days=60', (route) => {
    requested.push(route);
    return byActivity(account.filter((p) => p.status !== 'closed')).map((p) => boardForm(p));
  });
  // The sidebar (sidebar.js), asked with every whole reload of a view.
  page.routes.set('/api/project-groups', { groups: [], projects: [] });
  page.routes.set(/^\/api\/projects\/\d+(\?.*)?$/, (route) => {
    requested.push(route);
    const [, id, limit, since] = route.match(/^\/api\/projects\/(\d+)(?:\?limit=(\d+)(?:&days=\d+)?(?:&since=([^&]+))?)?$/) || [];
    const p = find(Number(id));
    if (!p) return { httpStatus: 404, body: { error: 'project_not_found' } };
    const answer = !limit ? p : since ? sinceForm(p, Number(limit), decodeURIComponent(since)) : boardForm(p, Number(limit));
    carried.set(p.id, answer.entries.length);
    return answer;
  });
  main = document.createElement('main');
  document.body.append(main);
  graph.attachGraph(document.body, { signal: controller.signal });
  state.route = { view: 'board', id: null };
  state.filter = 'open';
  stateModule.subscribe(() => {
    if (state.route.view === 'project') renderProject(main);
    else renderBoard(main);
    graph.settleBubble();
  });
  await stateModule.reload();
  await settle();
});

after(() => controller.abort());

test('a notice on one project asks only for it, as the board has it, and draws only its card again', async () => {
  assert.equal(cards().length, 40);
  const target = byActivity(account)[10].id;
  const others = new Map([...cards()].map((a) => [a, a.querySelector('.graph')]));
  change(target, (p) => logStep(p, { id: ++nextId }));
  page.reset();
  requested.length = 0;
  await notice(target);
  await settle();
  // Only what is new since the latest entry the board has of it: the one step, not its 40 latest again.
  assert.equal(requested.length, 1);
  assert.ok(requested[0].startsWith(`/api/projects/${target}?limit=40&days=60&since=`), requested[0]);
  assert.ok(carried.get(target) <= 2, `the answer carried the new step (and the latest it had, a minute's margin), not its 40 latest: ${carried.get(target)}`);
  assert.equal(page.counts.gets, 1);
  assert.equal(page.counts.svgs, 1, 'one line drawn, not the 40 of the board');
  assert.equal(page.counts.articles, 1);
  // The new step put it first, as the server orders the board.
  assert.ok(cards()[0] === articleOf(target), 'it is first');
  assert.equal(dotsOf(target), 40);
  // Every other card is the very same node, with the very same line.
  for (const article of cards()) {
    if (article === articleOf(target)) continue;
    assert.ok(others.has(article), 'an untouched card was not made again');
    assert.ok(article.querySelector('.graph') === others.get(article), 'with the same line');
  }
});

test('a line slid back into its whole history keeps it, and where it was, when another project changes', async () => {
  const watched = byActivity(account)[4].id;
  const line = lineOf(watched);
  slideTo(line, 0);
  await settle();
  assert.equal(dotsOf(watched), 300, 'sliding back to its start brought the whole history');
  slideTo(line, 900);
  const other = byActivity(account).find((p) => p.id !== watched).id;
  change(other, (p) => logStep(p, { id: ++nextId }));
  await notice(other);
  await settle();
  assert.ok(lineOf(watched) === line, 'the same line');
  assert.equal(dotsOf(watched), 300);
  assert.equal(line.scrollLeft, 900);
});

test('a notice on that very line asks for it whole, and the step in view stays in view', async () => {
  const watched = byActivity(account)[4].id;
  const line = lineOf(watched);
  slideTo(line, 900);
  const firstInView = line.querySelectorAll('.graph__dot').find((dot) => Number(dot.querySelector('circle').getAttribute('cx')) >= 900);
  const label = firstInView.getAttribute('aria-label');
  const offset = Number(firstInView.querySelector('circle').getAttribute('cx')) - 900;
  change(watched, (p) => logStep(p, { id: ++nextId }));
  requested.length = 0;
  await notice(watched);
  await settle();
  assert.deepEqual(requested, [`/api/projects/${watched}`]);
  const drawn = lineOf(watched);
  assert.ok(drawn !== line, 'its line was drawn again, with the new step');
  assert.equal(dotsOf(watched), 301);
  const same = drawn.querySelectorAll('.graph__dot').find((dot) => dot.getAttribute('aria-label') === label);
  assert.equal(Number(same.querySelector('circle').getAttribute('cx')) - drawn.scrollLeft, offset);
});

test('the whole board again (back to the app) keeps that history, and draws nothing that says the same', async () => {
  const watched = byActivity(account)[0].id;
  const line = lineOf(watched);
  page.reset();
  await stateModule.reload();
  await settle();
  assert.equal(page.counts.gets, 2, 'the board and the sidebar beside it');
  assert.ok(page.counts.svgs <= 1, `${page.counts.svgs} lines drawn again`);
  assert.equal(dotsOf(watched), 301);
  if (page.counts.svgs === 0) assert.ok(lineOf(watched) === line, 'the same line');
});

test('notices in a row go together: the ones that come while one is asked for, in one more round', async () => {
  const [a, b, c] = byActivity(account).slice(20, 23).map((p) => p.id);
  for (const id of [a, b, c]) change(id, (p) => logStep(p, { id: ++nextId }));
  requested.length = 0;
  page.reset();
  const first = notice(a);
  notice(b);
  notice(c);
  await first;
  await settle();
  assert.deepEqual(requested.map((r) => r.replace(/&since=.*$/, '')).sort(), [a, b, c].map((id) => `/api/projects/${id}?limit=40&days=60`).sort());
  assert.ok(page.counts.svgs <= 3);
});

test('a project deleted, or out of the filter, leaves the board; a new one comes in', async () => {
  const [gone, paused, closed] = byActivity(account).slice(30, 33).map((p) => p.id);
  account = account.filter((p) => p.id !== gone);
  change(closed, (p) => ({ ...p, status: 'closed' }));
  change(paused, (p) => ({ ...p, status: 'paused' }));
  await stateModule.applyLive([gone, closed, paused].map((id) => ({ event: 'change', data: { project_id: id } })));
  await settle();
  assert.ok(articleOf(gone) === null, 'deleted, gone');
  assert.ok(articleOf(closed) === null, 'closed, gone');
  assert.ok(articleOf(paused), 'a paused project is still on the open board');
  assert.equal(cards().length, 38);

  const fresh = { ...makeAccount({ projects: 1, steps: 3 })[0], id: 99 };
  account = [...account, logStep(fresh, { id: ++nextId, date: '2026-10-26T00:00:00.000Z' })];
  await notice(99);
  await settle();
  assert.ok(cards()[0] === articleOf(99), 'the new one first');
  assert.equal(cards().length, 39);
  assert.deepEqual(state.board.map((p) => p.id), byActivity(account.filter((p) => p.status !== 'closed')).map((p) => p.id));
});

test('a notice that names no project reloads the whole board, as before', async () => {
  requested.length = 0;
  await stateModule.applyLive([{ event: 'change', data: null }]);
  assert.deepEqual(requested, ['/api/projects?status=open&limit=40&days=60']);
});

test('the bubble of a dot whose line was drawn again closes; one on a line left alone stays open', async () => {
  const [kept, redrawn] = byActivity(account).slice(5, 7).map((p) => p.id);
  const bubble = document.body.querySelector('[data-part="bubble"]');
  const keptDot = lineOf(kept).querySelector('.graph__dot');
  keptDot.parentNode.dispatch('click', { target: { closest: () => keptDot } });
  assert.equal(bubble.hidden, false);
  change(redrawn, (p) => logStep(p, { id: ++nextId }));
  await notice(redrawn);
  await settle();
  assert.equal(bubble.hidden, false, 'its dot is still there');

  const dot = lineOf(redrawn).querySelector('.graph__dot');
  dot.parentNode.dispatch('click', { target: { closest: () => dot } });
  assert.equal(bubble.hidden, false);
  change(redrawn, (p) => logStep(p, { id: ++nextId }));
  await notice(redrawn);
  await settle();
  assert.equal(bubble.hidden, true, 'its dot went with the line drawn again');
});

test('in the view of a project, a notice on another project asks for nothing; on this one, its line stays where it was', async () => {
  const id = byActivity(account)[3].id;
  state.route = { view: 'project', id };
  state.project = null;
  await stateModule.reload();
  await settle();
  const line = main.querySelector('.graph');
  // Its latest entries (state.js PROJECT_ENTRIES), as the view asks for them.
  const latest = `/api/projects/${id}?limit=${stateModule.PROJECT_ENTRIES}&days=60`;
  assert.equal(line.querySelectorAll('.graph__dot').length, boardForm(account.find((p) => p.id === id), stateModule.PROJECT_ENTRIES).entries.length);
  slideTo(line, 1200);
  requested.length = 0;
  const other = byActivity(account).find((p) => p.id !== id).id;
  change(other, (p) => logStep(p, { id: ++nextId }));
  await notice(other);
  assert.deepEqual(requested, []);

  const label = line.querySelectorAll('.graph__dot').find((dot) => Number(dot.querySelector('circle').getAttribute('cx')) >= 1200).getAttribute('aria-label');
  change(id, (p) => logStep(p, { id: ++nextId }));
  await notice(id);
  await settle();
  assert.deepEqual(requested, [latest]);
  const drawn = main.querySelector('.graph');
  assert.ok(drawn !== line, 'drawn again, with the new step');
  const first = drawn.querySelectorAll('.graph__dot').find((dot) => Number(dot.querySelector('circle').getAttribute('cx')) >= drawn.scrollLeft);
  assert.equal(first.getAttribute('aria-label'), label, 'the same step first in view');
});

/* ------------------------------ chips and zoom ------------------------------ */

// A project of its own, drawn alone: the main line's steps 1, 2, 5–8; branch 2 opened from step 2
// with steps 3 and 4, then done or abandoned; and, if `forkAt` says from which main step, branch 3
// opened later, which takes branch 2's lane and so limits the room of its chip.
const LONG = 'A much longer branch name';
function chipsProject({ name = 'Search', status = 'done', forkAt = null } = {}) {
  const step = (id, branch, extra = {}) => ({
    id, project_id: 500, branch_id: branch, date: `2026-10-0${id}T10:00:00.000Z`,
    done_title: `Step ${id}`, done: '', next: `After ${id}`, next_summary: '', next_detail: '', ...extra,
  });
  const entries = [step(1, 1), step(2, 1), step(3, 2), step(4, 2, { next: '' }), step(5, 1), step(6, 1), step(7, 1), step(8, 1)];
  if (forkAt) entries.push({ ...step(9, 3), date: '2026-10-09T12:00:00.000Z' });
  const branch = (id, props) => {
    const own = entries.filter((e) => e.branch_id === id);
    return { id, name: null, is_main: false, status: 'open', parent_id: 1, fork_entry_id: null, close_note: null, created_at: own[0]?.date,
      closed_at: null, entries_count: own.length, last_at: own.at(-1)?.date ?? null, tip: own.at(-1) ?? null, working: null, ...props };
  };
  const branches = [branch(1, { is_main: true, parent_id: null }), branch(2, { name, status, fork_entry_id: 2, closed_at: entries[3].date })];
  if (forkAt) branches.push(branch(3, { name: 'Later', fork_entry_id: forkAt }));
  return { id: 500, name: 'Chips', color: null, icon: null, status: 'active', created_at: entries[0].date,
    last_activity_at: entries.at(-1).date, entries_count: entries.length, steps_count: entries.length, branches, entries };
}
const drawn = [];
function drawChips(options, onChip = () => {}) {
  // The line comes with its row of dates over it: the box that slides is the line itself.
  const box = graph.drawGraph(chipsProject(options), { onCard() {}, onChip });
  document.body.append(box);
  drawn.push(box);
  page.frame();
  return box.querySelector('.graph');
}
const chipOf = (line) => line.querySelector('.graph__chip');
const px = (value) => Number.parseFloat(value);

test('a done branch ends where it ended, in a chip with its name that opens it', () => {
  const opened = [];
  const line = drawChips({ name: 'Search' }, (branch) => opened.push(branch.id));
  const chip = chipOf(line);
  assert.ok(chip.classList.contains('is-done'));
  assert.ok(!chip.classList.contains('is-collapsed'));
  assert.equal(chip.querySelector('.graph__chip-name').textContent, 'Search');
  assert.equal(chip.getAttribute('type'), 'button');
  assert.ok(chip.getAttribute('aria-label'));
  assert.equal(chip.getAttribute('data-ref'), 'next:branch:2');
  chip.dispatch('click');
  assert.deepEqual(opened, [2]);
  // It leaves the main line and never goes back to it.
  assert.equal(line.querySelectorAll('.graph__connector').length, 1);
});

/** A project whose main line has two steps, and `n` branches opened from its second, each with one step the next day. */
function fanProject(n) {
  const step = (id, branch, date) => ({
    id, project_id: 600, branch_id: branch, date, done_title: `Step ${id}`, done: '', next: `After ${id}`,
    next_summary: '', next_detail: '',
  });
  const entries = [step(1, 1, '2026-10-01T10:00:00.000Z'), step(2, 1, '2026-10-02T10:00:00.000Z')];
  for (let k = 0; k < n; k++) entries.push(step(3 + k, 2 + k, `2026-10-03T1${k}:00:00.000Z`));
  const branch = (id, props) => {
    const own = entries.filter((e) => e.branch_id === id);
    return { id, name: `Branch ${id}`, is_main: false, status: 'open', parent_id: 1, fork_entry_id: 2, close_note: null,
      created_at: own[0]?.date, closed_at: null, entries_count: own.length, last_at: own.at(-1)?.date ?? null,
      tip: own.at(-1) ?? null, working: null, ...props };
  };
  const branches = [branch(1, { is_main: true, parent_id: null, fork_entry_id: null, name: null })];
  for (let k = 0; k < n; k++) branches.push(branch(2 + k));
  return { id: 600, name: 'Fan', color: null, icon: null, status: 'active', created_at: entries[0].date,
    last_activity_at: entries.at(-1).date, entries_count: entries.length, steps_count: entries.length, branches, entries };
}

test('branches opened from the same step leave it on rails of their own, side by side, each before its first dot', () => {
  const box = graph.drawGraph(fanProject(4), { onCard() {} });
  document.body.append(box);
  drawn.push(box);
  page.frame();
  const line = box.querySelector('.graph');
  const connectors = line.querySelectorAll('.graph__connector');
  assert.equal(connectors.length, 4);
  // Each one: from the step, down its rail («L rail y»), round its corner to its lane (the path's last point).
  const rails = connectors.map((c) => {
    const d = c.getAttribute('d');
    const [, rail] = d.match(/L ([\d.]+) [\d.]+ Q/) || [];
    const ends = d.trim().split(/\s+/);
    return { from: Number(d.match(/^M ([\d.]+)/)[1]), rail: Number(rail), x2: Number(ends.at(-2)), y2: Number(ends.at(-1)) };
  });
  assert.equal(new Set(rails.map((r) => r.from)).size, 1, 'all from the same step');
  assert.equal(new Set(rails.map((r) => r.rail)).size, 4, 'none shares a rail');
  const byLane = [...rails].sort((a, b) => a.y2 - b.y2);
  for (let i = 1; i < byLane.length; i++) {
    assert.ok(byLane[i - 1].rail - byLane[i].rail >= 6, 'the nearer lane turns off on the right, a rail apart');
  }
  assert.ok(byLane.every((r) => r.rail > r.from), 'beside the step, not under it');
  // The line made room: every rail turns before its branch's first dot.
  const dots = line.querySelectorAll('.graph__disc').map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) }));
  for (const r of byLane) {
    const first = Math.min(...dots.filter((dot) => dot.y === r.y2).map((dot) => dot.x));
    assert.ok(r.rail + 10 <= first, `rail at ${r.rail}, first dot at ${first}`);
  }
});

test('a chip takes the room on its lane up to the next branch there: whole, cut, or only its disc', () => {
  const whole = chipOf(drawChips({ name: LONG }));
  assert.equal(whole.getAttribute('title'), null, 'its whole name shows, with nothing after it');
  const cut = chipOf(drawChips({ name: LONG, forkAt: 7 }));
  assert.ok(!cut.classList.contains('is-collapsed'));
  assert.ok(px(cut.style.width) < px(whole.style.width), 'cut before the branch opened three steps later');
  assert.equal(cut.getAttribute('title'), LONG);
  const disc = chipOf(drawChips({ name: LONG, forkAt: 5 }));
  assert.ok(disc.classList.contains('is-collapsed'), 'only its disc before the branch opened right after it');
  assert.equal(disc.querySelector('.graph__chip-name'), null);
  const abandoned = drawChips({ status: 'abandoned' });
  assert.ok(chipOf(abandoned).classList.contains('is-abandoned'));
  assert.ok(abandoned.querySelector('.graph__segment.is-abandoned'), 'its line is dashed');
});

test('ctrl + wheel zooms a line keeping the step under the pointer where it was', async () => {
  const line = drawChips({ name: LONG, forkAt: 5 });
  const dotX = () => Number(line.querySelectorAll('.graph__dot')[5].querySelector('circle').getAttribute('cx'));
  const under = dotX() - line.scrollLeft;
  const width = Number(line.querySelector('svg').getAttribute('width'));
  line.dispatch('wheel', { ctrlKey: true, deltaY: -40, deltaX: 0, clientX: under });
  page.frame();
  assert.ok(Number(line.querySelector('svg').getAttribute('width')) > width, 'the line spread');
  assert.ok(Math.abs(dotX() - line.scrollLeft - under) < 0.01, 'the step under the pointer stayed there');
  // A wheel without ctrl or cmd is sliding, not zooming.
  line.dispatch('wheel', { deltaY: -40, deltaX: 0, clientX: under });
  page.frame();
  line.dispatch('wheel', { ctrlKey: true, deltaY: 40, deltaX: 0, clientX: under });
  page.frame();
  await new Promise((r) => setTimeout(r, 300));
});

test('the − + buttons zoom every line: in, chips gain room for their names; the zoom is kept on the device', async () => {
  const line = drawChips({ name: LONG, forkAt: 5 });
  const control = graph.zoomControl();
  document.body.append(control);
  const [out, into] = control.querySelectorAll('button');
  const width = () => Number(line.querySelector('svg').getAttribute('width'));
  const press = async (button, times) => {
    for (let i = 0; i < times; i++) {
      button.dispatch('click');
      page.frame();
      await new Promise((r) => setTimeout(r, 1));
    }
  };
  const before = width();
  assert.ok(chipOf(line).classList.contains('is-collapsed'));
  await press(into, 5);
  assert.ok(width() > before);
  assert.ok(!chipOf(line).classList.contains('is-collapsed'), 'zoomed in, its name shows');
  assert.ok(Math.abs(Number(localStorage.getItem('next.zoom')) - 1.25 ** 5) < 0.01);
  await press(out, 8);
  assert.equal(out.disabled, true, 'as far out as it goes');
  assert.ok(width() < before);
  await press(into, 1);
  assert.equal(Number(localStorage.getItem('next.zoom')), 1);
  assert.ok(Math.abs(width() - before) < 0.5);
  control.remove();
  for (const each of drawn) each.remove();
});

test('steps of the same day share its columns: a branch gets one per step, and one opened that day starts after where it left', () => {
  const at = (id, branch, date, done = 'x') => ({ id, branch_id: branch, date, done, done_title: '' });
  const all = [
    at(1, 1, '2026-10-20T09:00:00'),
    at(2, 1, '2026-10-21T09:00:00'),
    at(3, 2, '2026-10-21T10:00:00'),
    at(4, 2, '2026-10-21T11:00:00'),
    at(5, 1, '2026-10-21T12:00:00'),
    at(6, 3, '2026-10-21T13:00:00', ''),
    at(7, 3, '2026-10-21T14:00:00'),
    at(8, 1, '2026-10-23T09:00:00'),
  ];
  // Branch 2 opened from step 1 (the day before), branch 3 from step 5 (the same day).
  const { colOf, days } = graph.dayColumns(all, new Map([[2, 1], [3, 5]]));
  assert.deepEqual(days.map((d) => [d.first, d.count]), [[0, 1], [1, 3], [4, 1]]);
  assert.equal(colOf.get(2), 1, "the main line's first step of the day");
  assert.equal(colOf.get(3), 1, 'over it, the first of another branch');
  assert.equal(colOf.get(4), 2);
  assert.equal(colOf.get(5), 2);
  assert.equal(colOf.get(6), 2, 'an entry with nothing done is where its branch left from');
  assert.equal(colOf.get(7), 3, 'after the step it was opened from');
  assert.equal(colOf.get(8), 4, 'a day without steps takes no room');
});

test('over the line, a band per day: how long ago where the days are narrow, their dates zoomed in', async () => {
  const line = drawChips({ name: 'Search' });
  const box = line.parentNode;
  const labels = () => box.querySelectorAll('.graph__date');
  assert.equal(box.querySelectorAll('.graph__day').length, 8, 'eight days with steps');
  assert.ok(labels().length > 0 && labels().every((l) => !l.classList.contains('is-exact')));
  const control = graph.zoomControl();
  document.body.append(control);
  const [out, into] = control.querySelectorAll('button');
  for (let i = 0; i < 3; i++) {
    into.dispatch('click');
    page.frame();
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.equal(labels().length, 8, 'every day with its date');
  assert.ok(labels().every((l) => l.classList.contains('is-exact')));
  for (let i = 0; i < 3; i++) {
    out.dispatch('click');
    page.frame();
    await new Promise((r) => setTimeout(r, 1));
  }
  control.remove();
  for (const each of drawn) each.remove();
});

test('a line shorter than its box, with older steps than the board brought, brings them at once', async () => {
  const whole = chipsProject({ name: 'Search' });
  // As the board has it: only its latest steps, of a history of eight.
  const latest = { ...whole, entries: whole.entries.slice(-3) };
  let asked = 0;
  const box = graph.drawGraph(latest, { onCard() {}, loadAll: async () => { asked += 1; return whole; } });
  document.body.append(box);
  drawn.push(box);
  const viewport = page.viewport;
  page.viewport = 4000;
  try {
    page.frame();
    await new Promise((r) => setImmediate(r));
    page.frame();
  } finally {
    page.viewport = viewport;
  }
  assert.equal(asked, 1, 'the rest of its history, once');
  assert.equal(box.querySelectorAll('.graph__dot').length, 8);
  for (const each of drawn) each.remove();
});
