/**
 * What a live notice costs on the board: a board of 40 projects with long histories (300 steps
 * each), drawn in a fake page (test/board-dom.js), and another assistant logging steps on them.
 * For each notice it counts the requests to the server and what they brought, the lines (<svg>)
 * and project cards (<article>) built again, and the time it took; and it checks what a person
 * looking at the board keeps: a line slid back into its loaded history stays there.
 *
 *   node scripts/bench-live-board.js [--projects 40] [--steps 300] [--events 20]
 */
import { installBoardDom } from '../test/board-dom.js';
import { makeAccount, logStep, boardForm, byActivity } from '../test/board-data.js';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
};
const PROJECTS = arg('projects', 40);
const STEPS = arg('steps', 300);
const EVENTS = arg('events', 20);

const page = installBoardDom();
const { state, subscribe, reload, ...stateModule } = await import('../public/js/state.js');
const { renderBoard } = await import('../public/js/board.js');
const graph = await import('../public/js/graph.js');

// The server: the board, each project whole, and each one as the board has it.
let account = makeAccount({ projects: PROJECTS, steps: STEPS });
let nextId = 10_000_000;
const find = (id) => account.find((p) => p.id === id);
page.routes.set('/api/projects?status=open&limit=40&days=60', () => byActivity(account).map((p) => boardForm(p)));
page.routes.set(/^\/api\/projects\/\d+(\?.*)?$/, (route) => {
  const [, id, limit] = route.match(/^\/api\/projects\/(\d+)(?:\?limit=(\d+))?$/) || [];
  const p = find(Number(id));
  if (!p) return { httpStatus: 404, body: { error: 'project_not_found' } };
  return limit ? boardForm(p, Number(limit)) : p;
});

const controller = new AbortController();
const main = document.createElement('main');
document.body.append(main);
graph.attachGraph(document.body, { signal: controller.signal });
state.route = { view: 'board', id: null };
state.filter = 'open';
subscribe(() => renderBoard(main));
// What main.js does with a live notice: this branch hands the notices over (applyLive), main reloads the view.
const live = stateModule.applyLive
  ? (events) => stateModule.applyLive(events)
  : () => reload();

const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
    page.frame();
  }
};

await reload();
await settle();

const lineOf = (id) => main.querySelector(`[data-ref="next:project:${id}"]`)?.parentNode?.querySelector('.graph');
const dotsOf = (id) => lineOf(id)?.querySelectorAll('.graph__dot').length ?? 0;

// Someone slides the line of the 5th project back to its start: its whole history comes.
const watched = byActivity(account)[4].id;
const line = lineOf(watched);
line.scrollLeft = 0;
line.dispatch('scroll');
await settle();
line.scrollLeft = 600;
await settle();
const before = { dots: dotsOf(watched), left: lineOf(watched).scrollLeft, node: lineOf(watched) };

const rows = [];
for (let i = 0; i < EVENTS; i++) {
  // Another assistant logs a step on another project (one of the board's), and on the watched one every fifth.
  const ids = byActivity(account).map((p) => p.id).filter((id) => id !== watched);
  const target = i % 5 === 4 ? watched : ids[(i * 7) % ids.length];
  account = account.map((p) => (p.id === target ? logStep(p, { id: ++nextId }) : p));
  page.reset();
  const t0 = performance.now();
  await live([{ event: 'change', id: String(i), data: { project_id: target } }]);
  await settle();
  const ms = performance.now() - t0 - page.counts.serverMs;
  rows.push({ target, watched: target === watched, ms, ...page.counts });
}

const avg = (key, list = rows) => list.reduce((s, r) => s + r[key], 0) / list.length;
const others = rows.filter((r) => !r.watched);
const own = rows.filter((r) => r.watched);
const after = { dots: dotsOf(watched), left: lineOf(watched).scrollLeft, sameNode: lineOf(watched) === before.node };

const result = {
  code: stateModule.applyLive ? 'this branch' : 'main',
  board: `${PROJECTS} projects × ${STEPS} steps`,
  perNotice: {
    gets: avg('gets'),
    kilobytes: Math.round(avg('bytes') / 1024),
    kilobytesOtherProject: Math.round(avg('bytes', others) / 1024),
    kilobytesWatchedProject: Math.round(avg('bytes', own) / 1024),
    linesBuilt: avg('svgs'),
    cardsBuilt: avg('articles'),
    elementsMade: Math.round(avg('elements')),
    ms: Number(avg('ms').toFixed(1)),
    msOtherProject: Number(avg('ms', others).toFixed(1)),
    msWatchedProject: Number(avg('ms', own).toFixed(1)),
  },
  slidBackLine: {
    dotsBefore: before.dots,
    dotsAfter: after.dots,
    scrollLeftBefore: before.left,
    scrollLeftAfter: after.left,
  },
};
console.log(JSON.stringify(result, null, 2));
controller.abort();
