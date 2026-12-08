/**
 * The development compose file starts a real server with an administrator account and nothing in
 * front of it. So it listens on this machine only, and it believes no X-Forwarded-For header by
 * default: with no proxy to write it, any client could, and pick the address the sign-in brake
 * counts. .env.example, which that file reads, says the same.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');
const live = (text) => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

test('the dev compose publishes its port on 127.0.0.1 only', () => {
  const compose = live(read('docker-compose.dev.yml'));
  const ports = compose.match(/^\s*ports:\s*\n((?:\s*-\s*.+\n)+)/m)?.[1] ?? '';
  const published = [...ports.matchAll(/-\s*"?([^"\n]+)"?/g)].map((m) => m[1].trim());
  assert.ok(published.length > 0, 'the dev compose publishes a port');
  for (const port of published) assert.match(port, /^127\.0\.0\.1:/, `${port} is reachable from other machines`);
});

test('the dev compose and .env.example trust no proxy by default', () => {
  assert.match(live(read('docker-compose.dev.yml')), /^\s*TRUST_PROXY: \$\{TRUST_PROXY:-false\}\s*$/m);
  assert.match(live(read('.env.example')), /^TRUST_PROXY=false\s*$/m);
});
