/**
 * No secret or password known in advance: an install started with the example values of
 * .env.example ignores them, generates a session secret and prints a random admin password.
 * On an install of its own; moved out of the smoke test (section 10), checks unchanged.
 */
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('An install with the example values of .env.example', async (t) => {
  const { check, assertPassed } = createHarness();
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'next-examples-',
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'change-this-password', SESSION_SECRET: 'change-me' },
  });
  t.after(app.stop);
  check('Starts with the example values of .env.example', !app.down, `${app.down}\n${app.log}`);
  assertPassed('The server did not start');

  check('…ignoring the example SESSION_SECRET', /SESSION_SECRET holds an example value/.test(app.log));
  const generated = app.log.match(/│\s{6}(\S+)\s*│/)?.[1];
  check('…and printing a random admin password instead of the example one',
    Boolean(generated) && generated !== 'change-this-password', app.log);
  const tryLogin = (password) => fetch(`${app.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  check('The example password does not open the account', (await tryLogin('change-this-password')).status === 401);
  check('The printed one does', generated ? (await tryLogin(generated)).status === 200 : false);
  assertPassed(`checks failed; the server's log:\n${app.log}\n`);
});
