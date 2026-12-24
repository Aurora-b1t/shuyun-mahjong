import { wsUrl } from './runtimeConfig.js';

export class GameWsClient {
  constructor(options = {}) {
    this.token = options.token || '';
    this.adminSubscribe = Boolean(options.adminSubscribe);
    this.ws = null;
    this.listeners = new Map();
    this.manualClose = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
    return () => this.listeners.get(type)?.delete(handler);
  }

  _emit(type, payload) {
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of set) {
        try {
          fn(payload);
        } catch (err) {
          console.error('WS listener error:', err);
        }
      }
    }
  }

  connect(token = this.token) {
    this.token = token;
    this.manualClose = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const params = { token: this.token };
    if (this.adminSubscribe) params.admin = '1';
    const url = wsUrl('/ws', params);

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      this._emit('OPEN', {});
      this._startPing();
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || !msg.type) return;
      this._emit(msg.type, msg);
      this._emit('*', msg);
    });

    ws.addEventListener('close', (ev) => {
      this._stopPing();
      this._emit('CLOSE', { code: ev.code, reason: ev.reason });
      if (!this.manualClose && ev.code !== 4003) {
        const delay = Math.min(5000, 800 * (1.5 ** this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = setTimeout(() => this.connect(), delay);
      }
    });

    ws.addEventListener('error', () => {
      this._emit('ERROR', {});
    });
  }

  reconnectNow() {
    if (this.manualClose || !this.token) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'PING' });
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    this.connect(this.token);
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ type: 'PING' });
    }, 20000);
  }

  _stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  close() {
    this.manualClose = true;
    this._stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, 'Client closing');
      this.ws = null;
    }
  }
}
