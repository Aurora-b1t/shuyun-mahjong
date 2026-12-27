import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD = 2 * 1024 * 1024; // 2MB

function buildClosePayload(code, reason = '') {
  const reasonBuf = Buffer.from(String(reason), 'utf8').subarray(0, 123);
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code, 0);
  reasonBuf.copy(buf, 2);
  return buf;
}

function encodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    const high = Math.floor(len / 0x100000000);
    const low = len >>> 0;
    header.writeUInt32BE(high, 2);
    header.writeUInt32BE(low, 6);
  }

  return Buffer.concat([header, payload]);
}

export class WsClient extends EventEmitter {
  constructor(socket, req, options = {}) {
    super();
    this.id = crypto.randomUUID();
    this.socket = socket;
    this.req = req;
    this.maxPayloadBytes = options.maxPayloadBytes || DEFAULT_MAX_PAYLOAD;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragChunks = [];
    this.fragBytes = 0;
    this.closed = false;
    this.closeSent = false;
    this.lastActivityAt = Date.now();
    this.meta = {};

    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk) => this._onData(chunk));
    this.socket.on('close', () => this._cleanup(1006, ''));
    this.socket.on('error', (err) => {
      if (!this.closed && this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      if (!this.socket.destroyed) {
        this.socket.destroy();
      }
      this._cleanup(1006, '');
    });
  }

  get isOpen() {
    return !this.closed && !this.socket.destroyed && this.socket.writable;
  }

  _safeWrite(frameBuf) {
    if (!this.isOpen) return false;
    try {
      this.socket.write(frameBuf);
      return true;
    } catch {
      this.terminate();
      return false;
    }
  }

  sendText(text) {
    return this._safeWrite(encodeFrame(0x1, Buffer.from(String(text), 'utf8')));
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj));
  }

  ping(data = '') {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    return this._safeWrite(encodeFrame(0x9, buf.subarray(0, 125)));
  }

  pong(data = Buffer.alloc(0)) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    return this._safeWrite(encodeFrame(0xa, buf.subarray(0, 125)));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    if (!this.closeSent && this.socket.writable) {
      this.closeSent = true;
      try {
        this.socket.write(encodeFrame(0x8, buildClosePayload(code, reason)));
        this.socket.end();
      } catch {
        this.socket.destroy();
      }
    }
    this._cleanup(code, reason);
  }

  terminate() {
    if (!this.closed) {
      this.socket.destroy();
      this._cleanup(1006, '');
    }
  }

  _cleanup(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.emit('close', { code, reason });
  }

  _fail(code, reason) {
    this.close(code, reason);
  }

  _onData(chunk) {
    if (this.closed) return;
    this.lastActivityAt = Date.now();
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;

      if (rsv !== 0) {
        this._fail(1002, 'RSV bits must be 0');
        return;
      }
      if (!masked) {
        this._fail(1002, 'Client frames must be masked');
        return;
      }

      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) break;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) break;
        const high = this.buffer.readUInt32BE(offset);
        const low = this.buffer.readUInt32BE(offset + 4);
        payloadLen = high * 0x100000000 + low;
        offset += 8;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this._fail(1009, 'Payload too large');
        return;
      }

      const isControl = opcode >= 0x8;
      if (isControl && (!fin || payloadLen > 125)) {
        this._fail(1002, 'Invalid control frame');
        return;
      }

      const frameTotal = offset + 4 + payloadLen;
      if (this.buffer.length < frameTotal) break;

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const maskedPayload = this.buffer.subarray(offset + 4, frameTotal);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        payload[i] = maskedPayload[i] ^ maskKey[i & 3];
      }

      this.buffer = this.buffer.subarray(frameTotal);

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === 0x8) {
      let code = 1000;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf8');
      }
      if (!this.closeSent && this.socket.writable) {
        this.closeSent = true;
        try {
          this.socket.write(encodeFrame(0x8, buildClosePayload(code, reason)));
          this.socket.end();
        } catch {
          // ignore
        }
      }
      this._cleanup(code, reason);
      return;
    }

    if (opcode === 0x9) {
      this.pong(payload);
      this.emit('ping', payload);
      return;
    }

    if (opcode === 0xa) {
      this.emit('pong', payload);
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (this.fragOpcode !== null) {
        this._fail(1002, 'Unexpected new data frame during fragmentation');
        return;
      }
      if (fin) {
        if (opcode === 0x1) {
          this.emit('message', payload.toString('utf8'));
        } else {
          this.emit('binary', payload);
        }
      } else {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragBytes = payload.length;
      }
      return;
    }

    if (opcode === 0x0) {
      if (this.fragOpcode === null) {
        this._fail(1002, 'Unexpected continuation frame');
        return;
      }
      this.fragBytes += payload.length;
      if (this.fragBytes > this.maxPayloadBytes) {
        this._fail(1009, 'Fragmented message too large');
        return;
      }
      this.fragChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragChunks);
        const op = this.fragOpcode;
        this.fragOpcode = null;
        this.fragChunks = [];
        this.fragBytes = 0;
        if (op === 0x1) {
          this.emit('message', full.toString('utf8'));
        } else {
          this.emit('binary', full);
        }
      }
      return;
    }

    this._fail(1002, `Unsupported opcode ${opcode}`);
  }
}

export class WebSocketServer extends EventEmitter {
  constructor(httpServer, options = {}) {
    super();
    this.httpServer = httpServer;
    this.path = options.path || '/ws';
    this.maxPayloadBytes = options.maxPayloadBytes || DEFAULT_MAX_PAYLOAD;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25000;
    this.clientTimeoutMs = options.clientTimeoutMs ?? 65000;
    this.clients = new Set();

    this._onUpgrade = (req, socket, head) => this._handleUpgrade(req, socket, head);
    httpServer.on('upgrade', this._onUpgrade);

    if (this.heartbeatIntervalMs > 0) {
      this._heartbeatTimer = setInterval(() => {
        const now = Date.now();
        for (const client of this.clients) {
          if (now - client.lastActivityAt > this.clientTimeoutMs) {
            client.terminate();
          } else {
            client.ping('hb');
          }
        }
      }, this.heartbeatIntervalMs);
      this._heartbeatTimer.unref?.();
    }
  }

  _handleUpgrade(req, socket, head) {
    const onHandshakeError = () => {
      socket.destroy();
    };
    socket.on('error', onHandshakeError);

    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      try {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        // ignore write errors during failed handshake
      }
      socket.destroy();
      return;
    }

    if (pathname !== this.path) {
      try {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      } catch {
        // ignore write errors during failed handshake
      }
      socket.destroy();
      return;
    }

    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    const version = req.headers['sec-websocket-version'];

    if (upgrade !== 'websocket' || !key || version !== '13') {
      try {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        // ignore write errors during failed handshake
      }
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(String(key).trim() + WS_GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n');

    try {
      socket.write(headers);
    } catch {
      socket.destroy();
      return;
    }

    const client = new WsClient(socket, req, { maxPayloadBytes: this.maxPayloadBytes });
    socket.off('error', onHandshakeError);
    this.clients.add(client);
    client.on('close', () => {
      this.clients.delete(client);
    });

    if (head && head.length > 0) {
      client._onData(head);
    }

    this.emit('connection', client, req);
  }

  close() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this.httpServer) {
      this.httpServer.off('upgrade', this._onUpgrade);
    }
    for (const client of [...this.clients]) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}
