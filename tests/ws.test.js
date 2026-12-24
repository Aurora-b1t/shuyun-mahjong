import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from '../src/ws.js';

function startWsTestServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const wss = new WebSocketServer(server, { heartbeatIntervalMs: 0 });
    wss.on('connection', (client) => {
      client.on('message', (text) => {
        client.sendText(text);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, wss, port: addr.port });
    });
  });
}

function stopWsTestServer(server, wss) {
  return new Promise((resolve) => {
    wss.close();
    server.close(() => resolve());
  });
}

test('WebSocket handshake, small/medium/large messages, burst, and clean close', async () => {
  const { server, wss, port } = await startWsTestServer();

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    const sendAndReceive = (msg) =>
      new Promise((resolve, reject) => {
        const onMsg = (ev) => {
          ws.removeEventListener('message', onMsg);
          resolve(ev.data);
        };
        ws.addEventListener('message', onMsg);
        ws.addEventListener('error', reject, { once: true });
        ws.send(msg);
      });

    // Small JSON payload
    const small = JSON.stringify({ type: 'PING', seq: 1, text: '血战到底' });
    assert.equal(await sendAndReceive(small), small);

    // Medium payload (>125 bytes, 16-bit extended length)
    const medium = '川麻'.repeat(200);
    assert.equal(await sendAndReceive(medium), medium);

    // Large payload (>65535 bytes, 64-bit extended length)
    const large = 'A'.repeat(75000);
    const largeReply = await sendAndReceive(large);
    assert.equal(largeReply.length, 75000);
    assert.equal(largeReply, large);

    // Burst of 20 messages
    const burstReceived = [];
    await new Promise((resolve) => {
      const onMsg = (ev) => {
        burstReceived.push(ev.data);
        if (burstReceived.length === 20) {
          ws.removeEventListener('message', onMsg);
          resolve();
        }
      };
      ws.addEventListener('message', onMsg);
      for (let i = 0; i < 20; i += 1) {
        ws.send(`burst-${i}`);
      }
    });
    assert.deepEqual(
      burstReceived,
      Array.from({ length: 20 }, (_, i) => `burst-${i}`)
    );

    // Clean close
    await new Promise((resolve) => {
      ws.addEventListener('close', resolve, { once: true });
      ws.close(1000, 'bye');
    });
  } finally {
    await stopWsTestServer(server, wss);
  }
});

test('WebSocket rejects invalid paths and malformed upgrade requests', async () => {
  const { server, wss, port } = await startWsTestServer();

  try {
    // Wrong path
    const raw404 = await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'GET /wrong HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
        );
      });
      let data = '';
      sock.on('data', (d) => {
        data += d.toString();
      });
      sock.on('close', () => resolve(data));
    });
    assert.ok(raw404.startsWith('HTTP/1.1 404'));

    // Missing Sec-WebSocket-Key
    const raw400 = await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\n'
        );
      });
      let data = '';
      sock.on('data', (d) => {
        data += d.toString();
      });
      sock.on('close', () => resolve(data));
    });
    assert.ok(raw400.startsWith('HTTP/1.1 400'));
  } finally {
    await stopWsTestServer(server, wss);
  }
});
