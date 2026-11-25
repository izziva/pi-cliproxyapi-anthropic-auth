import net from 'node:net';

// Local, unauthenticated SOCKS5 CONNECT tunnel; DNS and TLS stay end-to-end
// from the proxy and client respectively. Never inspect application data.
const allowedHosts = new Set(['api.anthropic.com', 'platform.claude.com']);
const port = Number(process.env.SOCKS_PORT ?? 18418);
const failure = code => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
const server = net.createServer(client => {
  let pending = Buffer.alloc(0);
  let greeted = false;
  let upstream;
  function reject(reply) {
    client.removeListener('data', handshake);
    client.end(reply);
  }
  function handshake(chunk) {
    pending = Buffer.concat([pending, chunk]);
    if (!greeted) {
      if (pending.length < 2) return;
      if (pending[0] !== 5 || !pending[1]) return client.destroy();
      const end = 2 + pending[1];
      if (pending.length < end) return;
      if (!pending.subarray(2, end).includes(0)) return reject(Buffer.from([5, 255]));
      client.write(Buffer.from([5, 0]));
      pending = pending.subarray(end);
      greeted = true;
    }
    if (pending.length < 4) return;
    if (pending[0] !== 5 || pending[2] !== 0) return reject(failure(1));
    if (pending[1] !== 1) return reject(failure(7));
    if (pending[3] !== 3) return reject(failure(8)); // Require remote DNS for hostname allowlist.
    if (pending.length < 5) return;
    const end = 5 + pending[4];
    if (pending.length < end + 2) return;
    const name = pending.toString('latin1', 5, end).toLowerCase();
    if (!allowedHosts.has(name) || pending.readUInt16BE(end) !== 443) return reject(failure(2));
    client.pause();
    client.removeListener('data', handshake);
    const remainder = pending.subarray(end + 2);
    pending = Buffer.alloc(0);
    upstream = net.connect(443, name);
    let connected = false;
    upstream.on('error', () => connected ? client.destroy() : reject(failure(5)));
    upstream.once('connect', () => {
      connected = true;
      client.setTimeout(180_000);
      client.write(failure(0));
      if (remainder.length) upstream.write(remainder);
      client.pipe(upstream);
      upstream.pipe(client);
      console.info(`CONNECT ${name}:443`);
    });
  }
  client.setTimeout(10_000, () => client.destroy());
  client.on('error', () => client.destroy());
  client.once('close', () => upstream?.destroy());
  client.on('data', handshake);
});
server.maxConnections = 64;
server.listen(port, '127.0.0.1', () => console.info(`SOCKS5 on 127.0.0.1:${port} (Anthropic only)`));
