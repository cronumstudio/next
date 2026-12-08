/**
 * A dot's bubble (graph.js openBubble): the day, what was done and, small under it, what came next. Drawn in the board's fake page (board-dom.js),
 * with no dictionary: each text reads as its key.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';
import { makeAccount } from './board-data.js';

let graph;
let bubble;

before(async () => {
  installBoardDom();
  graph = await import('../public/js/graph.js');
  graph.attachGraph(document.body, { signal: new AbortController().signal });
  bubble = document.body.querySelector('[data-part="bubble"]');
});

const project = makeAccount({ projects: 1, steps: 5 })[0];
const branch = project.branches.find((b) => b.is_main);
const open = (entry) => {
  graph.closeBubble();
  graph.openBubble(document.createElement('button'), entry, branch, project);
  return bubble;
};

test('a step with something done says what came next, small, under it', () => {
  const shown = open({ id: 1, date: '2026-11-01T10:00:00.000Z', done_title: 'Shipped', done: 'All of it.', next: 'Write the post' });
  assert.equal(shown.hidden, false);
  assert.equal(shown.querySelector('.bubble__title').textContent, 'Shipped');
  assert.equal(shown.querySelector('.bubble__next').textContent, 'bubble.next');
});

test('nothing next, no line for it; nothing done, the step it left is the title, said once', () => {
  assert.equal(open({ id: 2, date: '2026-11-01T10:00:00.000Z', done_title: 'Closed', done: '', next: '' }).querySelector('.bubble__next'), null);
  const bare = open({ id: 3, date: '2026-11-01T10:00:00.000Z', done_title: '', done: '', next: 'Only pending' });
  assert.equal(bare.querySelector('.bubble__title').textContent, 'Only pending');
  assert.equal(bare.querySelector('.bubble__next'), null);
});
