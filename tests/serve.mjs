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

const server = createServer(async (_req, res) => {
  try {
    const body = await readFile(path.join(dir, 'fixtures/host.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(err));
  }
});

// A port collision is the most likely thing to go wrong when someone runs the
// e2e suite, and an unhandled EADDRINUSE stack trace does not say what to do.
// Fail with the actual cause and the fix.
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${port} is already in use. Another fixture server is probably still running.\n` +
        `Either stop it, or use a different port: PF_PORT=9340 node tests/serve.mjs\n` +
        `(and set the matching port in tests/e2e.mjs).`
    );
    process.exit(1);
  }
  console.error('fixture server failed:', err.message);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => console.log(`fixture on http://127.0.0.1:${port}/`));
