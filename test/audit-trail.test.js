/**
 * What a person deletes from the web goes in the audit log, as what an assistant
 * does goes there as mcp.tool: who, which project and from where, never its name.
 *
 *   npm test (node --test test/audit-trail.test.js for this alone)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client as kitClient, startApp } from '../server/suite/tools/test-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('deleting a project from the web leaves an audit entry, and a refusal none', async (t) => {
  const app = await startApp(path.join(ROOT, 'server', 'index.js'), {
    prefix: 'next-audit-trail-', env: { PLANS: '', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' },
  });
  t.after(() => app.stop());
  assert.equal(app.down, '', app.log);
  const client = () => kitClient(app.base, { cookieName: 'next_sid', headers: { Origin: app.base } });
  const admin = client();
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const made = await admin('POST', '/api/admin/users', { username: 'ana', display_name: 'Ana', password: 'ana-secret-1' });
  const ana = client();
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });

  const project = (await ana('POST', '/api/projects', { name: 'Proyecto secreto', next: 'Empezar' })).data;
  const others = (await admin('POST', '/api/projects', { name: 'De admin', next: 'Empezar' })).data;
  assert.ok(project?.id && others?.id, JSON.stringify([project, others]));
  assert.ok((await ana('DELETE', `/api/projects/${others.id}`)).status >= 400);
  assert.equal((await ana('DELETE', `/api/projects/${project.id}`)).status, 200);

  const log = (await admin('GET', `/api/admin/audit?actor=${made.data.id}&action=project.`)).data.entries;
  assert.deepEqual(log.map((e) => [e.action, e.target_type, Number(e.target_id), e.meta.module]),
    [['project.delete', 'project', project.id, 'next']]);
  assert.doesNotMatch(JSON.stringify(log), /secret/i, 'no name of what was deleted');
});
