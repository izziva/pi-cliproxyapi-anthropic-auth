import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';

// Inspect the CLIProxyAPI -> Anthropic leg without retaining prompts or credentials.
export function createProxy(origin = new URL('https://api.anthropic.com'), log = console.log) {
  const transport = origin.protocol === 'https:' ? https : http;
  const hop = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
  function headers(source) {
    const skip = new Set([...hop, ...(source.connection ?? '').toLowerCase().split(',').map(s => s.trim())]);
    return Object.fromEntries(Object.entries(source).filter(([name]) => !skip.has(name)));
  }
  let sequence = 0;
  let inspecting = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return res.writeHead(200).end('ok\n');
    const path = req.url.split('?')[0];
    if (req.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(path)) return res.writeHead(404).end();
    const id = ++sequence;
    const started = Date.now();
    const out = transport.request(origin, { method: 'POST', path: req.url, headers: headers(req.headers) }, reply => {
      log(JSON.stringify({ id, path, status: reply.statusCode, sse: reply.headers['content-type']?.startsWith('text/event-stream') ?? false, firstHeadersMs: Date.now() - started }));
      res.writeHead(reply.statusCode, headers(reply.headers));
      reply.on('error', () => res.destroy());
      reply.pipe(res);
    });
    log(JSON.stringify({ id, path, event: 'request' }));
    out.setTimeout(180_000, () => out.destroy(new Error('timeout')));
    out.on('error', () => {
      log(JSON.stringify({ id, path, event: 'upstream_error' }));
      if (!res.headersSent) res.writeHead(502).end('upstream unavailable\n');
      else res.destroy();
    });
    res.on('close', () => out.destroy());
    req.on('error', () => out.destroy());
    // Limit inspection memory across concurrent requests. Forward even when inspection is skipped.
    const size = Number(req.headers['content-length']);
    if (!req.headers['content-encoding'] && Number.isSafeInteger(size) && size > 0 && size <= 512 * 1024 && inspecting + size <= 4 * 1024 * 1024) {
      inspecting += size;
      const body = Buffer.alloc(size);
      let used = 0;
      req.on('data', chunk => { used += chunk.copy(body, used); });
      req.once('end', () => {
        try {
          const data = JSON.parse(body.toString('utf8'));
          log(JSON.stringify({ id, model: typeof data.model === 'string' ? data.model.slice(0, 160) : null, systemBlocks: Array.isArray(data.system) ? data.system.length : Number(typeof data.system === 'string'), messages: Array.isArray(data.messages) ? data.messages.length : null }));
        } catch { log(JSON.stringify({ id, event: 'invalid_json' })); }
      });
      req.once('close', () => { body.fill(0); inspecting -= size; });
    } else log(JSON.stringify({ id, event: 'body_not_inspected' }));
    req.pipe(out);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createProxy().listen(18417, '127.0.0.1', () => console.log('listening http://127.0.0.1:18417 -> https://api.anthropic.com'));
}
