/**
 * What Next's tools cost every conversation: `tools/list` goes whole into the assistant's
 * context on most clients (claude.ai, ChatGPT), each time. Each long parameter description is said
 * in full once and by its first sentence after (suite-core mcp-kit.js, trimRepeats), and this
 * fails when the list grows past its budget: a new tool or a longer description is then a
 * decision, with the budget raised in the same change, not an accident.
 *
 * And the list is the same wherever it is served: on its own (/mcp, createApp) and in Cronum
 * Work's host (suite-core host.js hostMcp, which takes the module's tools as they are and puts
 * `next_` before their names).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the module opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'next-budget-'));
const { createModule } = await import('../server/module.js');
const { hostMcp } = await import('../server/suite/host.js');
const { toolsListSize, trimRepeats } = await import('../server/suite/mcp-kit.js');

// The characters of tools/list in 0.50.0 (11 184, from 12 534 before trimRepeats), and 12 462 in 0.61.0 with
// edit_step (a whole schema of parts to fix); 11 801 once merge_branch went (branches are closed as
// chips, with close_branch and set_status), with a little room for a fix. 12 621 in 0.63.0 with share_project
// (inviting someone to a project by email, as share_list and share_notebook do). 9 994 in 0.72.4, with shorter
// texts so that Cronum Work's whole list fits in 45 500.
const BUDGET = 10_350;

const { mcp } = createModule();

test('tools/list stays within its budget', () => {
  const size = toolsListSize(mcp.tools);
  assert.ok(size <= BUDGET, `tools/list takes ${size} characters, over the budget of ${BUDGET}: shorten what was added, or raise BUDGET on purpose`);
});

test('each long parameter description is said in full only once', () => {
  assert.equal(toolsListSize(trimRepeats(mcp.tools)), toolsListSize(mcp.tools));
});

test("Cronum Work's host announces the same tools, with the module's prefix", () => {
  const host = hostMcp({ modules: [{ mount: 'next', parts: { mcp } }] });
  const announced = (t) => ({ description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });
  const own = host.tools.filter((t) => t.module === 'next');
  assert.deepEqual(own.map((t) => t.name), mcp.tools.map((t) => `next_${t.name}`));
  assert.deepEqual(own.map(announced), mcp.tools.map(announced));
});

test('a tool that gives someone else access is destructive, so clients ask first', () => {
  const sharing = mcp.tools.filter((t) => t.name.startsWith('share_'));
  assert.ok(sharing.length, 'share_project is among the tools');
  for (const t of sharing) {
    assert.equal(t.annotations.destructiveHint, true, `${t.name} gives access: destructiveHint`);
    assert.equal(t.annotations.readOnlyHint, false, t.name);
    // The invitation goes to an address outside Cronum Work.
    assert.equal(t.annotations.openWorldHint, true, t.name);
  }
});

// edit_step rewrites the last entry in place (an empty summary or detail clears it): the
// directories (ChatGPT's) flag it if it is not destructive. Idempotent all the same.
test('edit_step is destructive, so clients ask before they run it', () => {
  const t = mcp.tools.find((x) => x.name === 'edit_step');
  assert.deepEqual({ ...t.annotations },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
});

// set_status closes a project, which a plan with retention deletes in time (store.js sweep), or ends a
// branch: clients ask before they run it. Idempotent all the same.
test('set_status is destructive, so clients ask before they run it', () => {
  const t = mcp.tools.find((x) => x.name === 'set_status');
  assert.deepEqual({ ...t.annotations },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
});

// Which tools are destructive, all of them: a new one, or one that stops being, is a decision.
test('only sharing, rewriting a step and setting a status are destructive', () => {
  assert.deepEqual(mcp.tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort(),
    ['edit_step', 'set_status', 'share_project']);
});
