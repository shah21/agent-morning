import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSetupServer, listen } from '../harness/setup/server.mjs';

const servers = [];
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function start(handlers = {}) {
  const pageDir = mkdtempSync(join(tmpdir(), 'setup-page-'));
  writeFileSync(join(pageDir, 'index.html'), '<h1>page</h1>');
  writeFileSync(join(pageDir, 'app.js'), '// app');
  writeFileSync(join(pageDir, 'secret.txt'), 'nope');
  const server = createSetupServer({ handlers, pageDir, key: 'k123' });
  servers.push(server);
  const port = await listen(server, { ports: [0] });
  return { server, port, base: `http://127.0.0.1:${port}` };
}

function raw(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('the page needs the key from the terminal link', async () => {
  const { base, server } = await start();
  assert.equal(server.address().address, '127.0.0.1');
  const denied = await fetch(`${base}/setup`);
  assert.equal(denied.status, 403);
  assert.equal(await denied.text(), 'Open the link printed in the terminal.');
  const ok = await fetch(`${base}/setup?k=k123`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '<h1>page</h1>');
  assert.match(ok.headers.get('content-type'), /text\/html/);
  assert.match(ok.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
});

test('only the page files are served', async () => {
  const { base, port } = await start();
  const app = await fetch(`${base}/setup/app.js`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type'), /text\/javascript/);
  assert.equal((await fetch(`${base}/setup/secret.txt`)).status, 404);
  assert.equal((await raw(port, { path: '/setup/../server.mjs' })).status, 404);
  assert.equal((await raw(port, { path: '/setup/%2e%2e/server.mjs' })).status, 404);
});

test('API calls need the key header and reach the named handler with the body', async () => {
  const seen = [];
  const { base } = await start({ propose: async (body) => { seen.push(body); return { ok: 1 }; } });
  const denied = await fetch(`${base}/api/propose`, { method: 'POST', body: '{}' });
  assert.equal(denied.status, 403);
  assert.equal(seen.length, 0);
  const ok = await fetch(`${base}/api/propose`, { method: 'POST', headers: { 'x-setup-key': 'k123', 'content-type': 'application/json' }, body: JSON.stringify({ a: 1 }) });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: 1 });
  assert.deepEqual(seen, [{ a: 1 }]);
});

test('requests from another site or a rebound host name are refused before any handler runs', async () => {
  const seen = [];
  const { port } = await start({ propose: async () => { seen.push(1); return {}; } });
  const evilHost = await raw(port, { method: 'POST', path: '/api/propose', headers: { host: `evil.example:${port}`, 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(evilHost.status, 403);
  const evilOrigin = await raw(port, { method: 'POST', path: '/api/propose', headers: { origin: 'https://evil.example', 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(evilOrigin.status, 403);
  const localhost = await raw(port, { method: 'POST', path: '/api/propose', headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(localhost.status, 200);
  assert.equal(seen.length, 1);
});

test('unknown handlers, failing handlers and oversized bodies get plain errors', async () => {
  const { base } = await start({ boom: async () => { throw new Error('Push rejected.'); } });
  const h = { 'x-setup-key': 'k123' };
  assert.equal((await fetch(`${base}/api/nope`, { method: 'POST', headers: h, body: '{}' })).status, 404);
  const boom = await fetch(`${base}/api/boom`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(boom.status, 500);
  assert.deepEqual(await boom.json(), { error: 'Push rejected.' });
  const big = await fetch(`${base}/api/boom`, { method: 'POST', headers: h, body: 'x'.repeat(300 * 1024) });
  assert.equal(big.status, 413);
});

test('listen moves on from a taken port and says so when none is free', async () => {
  const blocker = createServer();
  servers.push(blocker);
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = blocker.address().port;
  const s = createSetupServer({ handlers: {}, pageDir: tmpdir(), key: 'k' });
  servers.push(s);
  const port = await listen(s, { ports: [taken, 0] });
  assert.notEqual(port, taken);
  const s2 = createSetupServer({ handlers: {}, pageDir: tmpdir(), key: 'k' });
  servers.push(s2);
  await assert.rejects(listen(s2, { ports: [taken, taken] }), { message: `No free port between ${taken} and ${taken}.` });
});
