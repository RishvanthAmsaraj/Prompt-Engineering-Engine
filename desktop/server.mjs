/**
 * Local HTTP daemon.
 *
 * Binds to 127.0.0.1 only. The point is to give hotkey wrappers, Raycast
 * scripts, Shortcuts, AutoHotkey, and editor plugins one stable endpoint, so
 * none of them has to reimplement the compiler or hold an API key.
 *
 * Security posture
 * ----------------
 * - Loopback only. Nothing outside this machine can reach it.
 * - No key in any request or response. The key is read from the environment
 *   inside this process.
 * - A request body is capped, so a runaway caller cannot exhaust memory.
 */

import { createServer } from 'node:http';
import { compile } from './compile.mjs';
import { loadConfig } from './config.mjs';
import { PROFILE_ORDER } from '../extension/src/compiler/profiles.js';
import { MODES } from '../extension/src/compiler/compile.js';
import { PROVIDER_ORDER } from '../extension/src/lib/providers.js';
import { apiKeyFor } from './config.mjs';

const MAX_BODY = 512 * 1024; // 512 kB of text is far beyond any prompt

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {{port?: number, settings?: object}} opts
 * @returns {Promise<import('node:http').Server>}
 */
export async function startServer({ port = 8787, settings } = {}) {
  const cfg = settings || (await loadConfig()).settings;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      return json(res, 200, {
        ok: true,
        provider: cfg.providerId,
        profile: cfg.targetProfile,
        mode: cfg.mode,
        apiKeyPresent: Boolean(apiKeyFor(cfg.providerId)),
      });
    }

    if (req.method === 'GET' && url.pathname === '/options') {
      return json(res, 200, {
        profiles: PROFILE_ORDER,
        modes: Object.keys(MODES),
        providers: PROVIDER_ORDER,
      });
    }

    if (req.method === 'POST' && url.pathname === '/compile') {
      let body;
      try {
        body = JSON.parse(await readBody(req) || '{}');
      } catch (err) {
        return json(res, err.status === 413 ? 413 : 400, { ok: false, error: err.message });
      }

      if (typeof body.text !== 'string' || !body.text.trim()) {
        return json(res, 400, { ok: false, error: 'text is required' });
      }

      const result = await compile({
        raw: body.text,
        settings: cfg,
        profile: body.profile,
        mode: body.mode,
        contextHint: body.contextHint,
        localOnly: Boolean(body.local),
      });
      return json(res, result.ok ? 200 : 422, result);
    }

    return json(res, 404, { ok: false, error: 'not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} is already in use. Stop the other daemon or pass --port <n>.`
          )
        );
      } else reject(err);
    });
    server.listen(port, '127.0.0.1', resolve);
  });

  console.log(`pfc daemon on http://127.0.0.1:${port}`);
  console.log('  POST /compile  {"text": "...", "profile": "claude", "mode": "balanced"}');
  console.log('  GET  /health   GET /options');
  return server;
}

// Allow `node desktop/server.mjs` directly.
if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--port');
  const port = i !== -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : 8787;
  startServer({ port }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
