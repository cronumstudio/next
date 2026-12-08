/**
 * What Cronum Work's shell loads of Next to keep its copy up to date while it isn't on screen
 * (public/js/fresh.js) and everything it imports: never the drawing (graph.js) nor the kit's ui.js,
 * which brings its dialogs and drag with it. They came in for hasWholeLine and readStored, and were
 * 160 KB of the 300 the shell loaded for Next at every start.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const KIT = path.join(ROOT, 'server', 'suite', 'web');

/** The files a static import of `file` brings, by their path in the page (`js/x.js`, `suite/x.js`). */
function closure(file) {
  const seen = new Map();
  const walk = (where) => {
    if (seen.has(where)) return;
    const disk = where.startsWith('suite/') ? path.join(KIT, where.slice(6)) : path.join(PUBLIC, where);
    const source = readFileSync(disk, 'utf8');
    seen.set(where, Buffer.byteLength(source));
    for (const [, spec] of source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'(\.[^']+)'|^\s*import\s+'(\.[^']+)'/gm)) {
      walk(path.posix.normalize(path.posix.join(path.posix.dirname(where), spec)));
    }
  };
  walk(file);
  return seen;
}

test('fresh.js brings neither the drawing nor the kit’s ui.js', () => {
  const files = closure('js/fresh.js');
  for (const heavy of ['js/graph.js', 'js/util.js', 'suite/ui.js', 'suite/drag.js', 'js/dialogs.js', 'js/board.js']) {
    assert.ok(!files.has(heavy), `${heavy} comes in through fresh.js`);
  }
  const bytes = [...files.values()].reduce((a, b) => a + b, 0);
  // 180 KB until place.js took the kit's createPlace: mount.js counts here, though Cronum Work's shell
  // has it already (shell/owner.js), and the four modules' place.js share it.
  assert.ok(bytes < 185_000, `${Math.round(bytes / 1024)} KB`);
});
