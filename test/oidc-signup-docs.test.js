/**
 * With AUTH_PROVIDER=oidc, SIGNUP decides who gets a new account on a first sign-in (suite-core's
 * accounts.fromIdentity): unless it is "open", the provider letting someone in is not enough. The
 * docs a self-hoster follows (docs/oidc.md, .env.example, the README's table) must say so, with the
 * default and the values Next's own configuration takes, so an install neither stops admitting
 * people by surprise nor sets up a provider that lets nobody but the admin in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../server/suite/config.js';
import product from '../server/suite.config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const signupDefault = resolveConfig(product, {}).accounts.signup;
/** The values SIGNUP takes, as the configuration's own error lists them. */
const signupValues = (() => {
  const [error] = resolveConfig(product, { SIGNUP: 'not-a-mode' }).errors.filter((e) => e.startsWith('SIGNUP'));
  return error.replace(/^.*use /, '').split(/,\s*|\s+or\s+/).map((v) => v.trim()).filter(Boolean);
})();

test('The configuration still gives SIGNUP a default and a set of values to check against', () => {
  assert.ok(signupValues.includes('open'), String(signupValues));
  assert.ok(signupValues.includes(signupDefault), `${signupDefault} in ${signupValues}`);
});

test('"docs/oidc.md" says who gets a new account on a first sign-in', () => {
  const doc = read('docs/oidc.md');
  if (signupDefault !== 'open') {
    assert.doesNotMatch(doc, /Accounts are created on the first sign-in\./,
      'not everyone the provider lets in gets an account by default');
    assert.match(doc, /`SIGNUP=open`/, 'names the setting that lets the provider alone decide');
    assert.match(doc, /signup_closed/, 'says where anyone else ends up');
    assert.match(doc, new RegExp(`\`${signupDefault}\`[^.]*the default`), 'names the default');
    assert.match(doc, /ADMIN_EMAIL/);
    const upgrade = doc.split(/\n\s*\n/).find((paragraph) => paragraph.startsWith('Before Next '));
    assert.match(upgrade ?? '', /SIGNUP=open/, 'tells an install that upgrades what to do');
  }
  assert.match(doc, /^ {3}# SIGNUP=open/m, 'the set-up steps show SIGNUP next to the other variables');
});

test('".env.example" describes every value of SIGNUP and its effect with OIDC', () => {
  const example = read('.env.example');
  const block = example.slice(0, example.indexOf('# SIGNUP=')).split(/\n\s*\n/).pop();
  for (const value of signupValues) assert.match(block, new RegExp(`\\b${value} \\(`), `describes "${value}"`);
  assert.match(block, /AUTH_PROVIDER=oidc/, 'says it also holds with OIDC');
  assert.match(block, /docs\/oidc\.md/);
  assert.match(example, new RegExp(`^# SIGNUP=${signupDefault}$`, 'm'), 'shows the default');
});

test('The README\'s table of settings lists SIGNUP', () => {
  const row = read('README.md').split('\n').find((line) => line.startsWith('| `SIGNUP` |'));
  assert.ok(row, 'a row for SIGNUP');
  for (const value of signupValues) assert.match(row, new RegExp(`\`${value}\``), `names "${value}"`);
  assert.match(row, /oidc/);
});
