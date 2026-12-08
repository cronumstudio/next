/**
 * A field of Next's forms is the kit's (util.js field): its label tied to the control with `for`,
 * the hint in a `small` under it, and over a group (a palette) a span with the measure of a label,
 * the class the kit gives it. Drawn in the board's fake page (board-dom.js).
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { installBoardDom } from './board-dom.js';

let util;
before(async () => {
  installBoardDom();
  util = await import('../public/js/util.js');
});

test('over a control: a label tied with `for`, and the hint under it as a small', () => {
  const input = util.el('input', { type: 'text' });
  const node = util.field('Name', input, 'As it shows on the board');
  const [label, control, hint] = node.children;
  assert.ok(node.classList.contains('kit-field'));
  assert.equal(label.tagName, 'LABEL');
  assert.equal(label.getAttribute('for'), input.getAttribute('id'));
  assert.equal(control, input);
  assert.equal(hint.tagName, 'SMALL');
  assert.equal(hint.textContent, 'As it shows on the board');
  assert.equal(input.getAttribute('aria-describedby'), `${input.getAttribute('id')}-hint`);
});

test('over a group: a span with the kit’s class, and the group keeps no id', () => {
  const palette = util.el('div', { class: 'palette' });
  const node = util.field('Colour', palette);
  const [label] = node.children;
  assert.equal(label.tagName, 'SPAN');
  assert.ok(label.classList.contains('kit-field__label'));
  assert.equal(label.textContent, 'Colour');
  assert.equal(palette.hasAttribute('id'), false);
  assert.equal(node.children.length, 2, 'no hint without one');
});
