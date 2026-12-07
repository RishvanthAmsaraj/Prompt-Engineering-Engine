/**
 * Tiny static server for the e2e host page.
 * Content scripts do not run on file:// URLs, so the fixture must be served.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PF_PORT || 9334);

createServer(async (_req, res) => {
  try {
    const body = await readFile(path.join(dir, 'fixtures/host.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(err));
  }
}).listen(port, '127.0.0.1', () => console.log(`fixture on http://127.0.0.1:${port}/`));
