// The local server behind the setup page. Bound to 127.0.0.1. Every request must name this
// server by host (no DNS rebinding) and come from no foreign origin (no CSRF); the page
// needs the key from the terminal link, and every API call needs it in a header.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const PAGE_FILES = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'model.mjs': 'text/javascript; charset=utf-8', 'style.css': 'text/css; charset=utf-8' };
const CSP = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:";
const MAX_BODY = 262144;

export const DEFAULT_PORTS = Array.from({ length: 10 }, (_, i) => 4321 + i);

export function createSetupServer({ handlers, pageDir, key }) {
  const server = createServer(async (req, res) => {
    const send = (status, body, type = 'text/plain; charset=utf-8') => {
      const headers = { 'content-type': type, 'cache-control': 'no-store' };
      if (type.startsWith('text/html')) headers['content-security-policy'] = CSP;
      res.writeHead(status, headers);
      res.end(body);
    };
    const json = (status, value) => send(status, JSON.stringify(value), 'application/json; charset=utf-8');

    const port = server.address()?.port;
    const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
    const origin = req.headers.origin;
    if (!allowed.includes(req.headers.host) || (origin !== undefined && !allowed.map((h) => `http://${h}`).includes(origin))) {
      req.resume();
      send(403, 'Forbidden');
      return;
    }

    const url = new URL(req.url, 'http://localhost');
    const path = req.url.split('?')[0];

    try {
      if (req.method === 'GET' && path === '/setup') {
        if (url.searchParams.get('k') !== key) return send(403, 'Open the link printed in the terminal.');
        return send(200, await readFile(join(pageDir, 'index.html')), PAGE_FILES['index.html']);
      }
      if (req.method === 'GET' && path.startsWith('/setup/')) {
        // Matched on the raw segment, before any decoding; the request path is never joined.
        const name = path.slice('/setup/'.length);
        if (!Object.hasOwn(PAGE_FILES, name)) return send(404, 'Not found');
        return send(200, await readFile(join(pageDir, name)), PAGE_FILES[name]);
      }
      if (req.method === 'POST' && path.startsWith('/api/')) {
        if (req.headers['x-setup-key'] !== key) {
          req.resume();
          return send(403, 'Forbidden');
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size <= MAX_BODY) chunks.push(chunk);
        }
        if (size > MAX_BODY) return json(413, { error: 'Request too large.' });
        const name = path.slice('/api/'.length);
        if (!Object.hasOwn(handlers, name)) return json(404, { error: 'Not found' });
        let body = {};
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.trim()) {
          try {
            body = JSON.parse(text);
          } catch {
            return json(400, { error: 'Bad request.' });
          }
        }
        try {
          return json(200, (await handlers[name](body)) ?? {});
        } catch (e) {
          return json(500, { error: e?.message || 'Something went wrong.' });
        }
      }
      req.resume();
      return send(404, 'Not found');
    } catch {
      if (!res.headersSent) send(500, 'Something went wrong.');
    }
  });
  return server;
}

export async function listen(server, { ports = DEFAULT_PORTS } = {}) {
  for (const port of ports) {
    const ok = await new Promise((resolve, reject) => {
      const onError = (e) => {
        server.off('listening', onListening);
        if (e.code === 'EADDRINUSE' || e.code === 'EACCES') resolve(false);
        else reject(e);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (ok) return server.address().port;
  }
  throw new Error(`No free port between ${ports[0]} and ${ports.at(-1)}.`);
}
