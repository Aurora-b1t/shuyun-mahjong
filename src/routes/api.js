import {
  extractToken,
  getUserByToken,
  registerUser,
  loginUser,
  createGuestUser,
  logoutToken,
  sanitizeUser,
} from '../auth.js';
import { sanitizeRules, listPublicVariants, COMMON_RULE_FIELDS } from '../engine/variants/index.js';

export const DEFAULT_CORS_ORIGINS = [
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
];

export function parseCorsOrigins(raw) {
  if (raw === undefined || raw === null) {
    return [...DEFAULT_CORS_ORIGINS];
  }
  const parsed = String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_CORS_ORIGINS];
}

export function applyCorsHeaders(req, res, allowedOrigins = DEFAULT_CORS_ORIGINS) {
  const origin = req.headers?.origin;
  if (!origin) return false;
  if (!allowedOrigins.includes('*') && !allowedOrigins.includes(origin)) {
    return false;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  return true;
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function requireAuthUser(db, req, res) {
  const token = extractToken(req);
  const user = getUserByToken(db, token);
  if (!user) {
    sendJson(res, 401, { error: '请先登录' });
    return null;
  }
  if (user.status === 'banned') {
    const reason = user.ban_reason ? `（原因：${user.ban_reason}）` : '';
    sendJson(res, 403, { error: `账号已被封禁${reason}` });
    return null;
  }
  return { user, token };
}

export async function handlePlayerApi(req, res, pathname, { db, roomManager }) {
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/public/config') {
    const settings = db.getAllSettings();
    return sendJson(res, 200, {
      allow_guest: Boolean(settings.allow_guest),
      allow_register: Boolean(settings.allow_register),
      default_rules: sanitizeRules(settings.default_rules),
      variants: listPublicVariants(),
      common_rule_fields: COMMON_RULE_FIELDS,
      announcement: settings.announcement || '',
      maintenance_mode: Boolean(settings.maintenance_mode),
    });
  }

  if (method === 'POST' && pathname === '/api/auth/guest') {
    const body = await readJsonBody(req);
    const result = createGuestUser(db, body);
    if (!result.ok) return sendJson(res, result.status, { error: result.error });
    return sendJson(res, 200, { user: result.user, token: result.token });
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const result = registerUser(db, body);
    if (!result.ok) return sendJson(res, result.status, { error: result.error });
    return sendJson(res, 201, { user: result.user, token: result.token });
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const result = loginUser(db, body);
    if (!result.ok) return sendJson(res, result.status, { error: result.error });
    return sendJson(res, 200, { user: result.user, token: result.token });
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const token = extractToken(req);
    logoutToken(db, token);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/me') {
    const auth = requireAuthUser(db, req, res);
    if (!auth) return true;
    const activeRoomCode = roomManager.getActiveRoomCodeForUser(auth.user.id);
    return sendJson(res, 200, {
      user: sanitizeUser(auth.user),
      activeRoomCode,
    });
  }

  if (method === 'GET' && pathname === '/api/rooms') {
    const auth = requireAuthUser(db, req, res);
    if (!auth) return true;
    return sendJson(res, 200, { rooms: roomManager.getPublicRoomList() });
  }

  if (method === 'POST' && pathname === '/api/rooms') {
    const auth = requireAuthUser(db, req, res);
    if (!auth) return true;
    const body = await readJsonBody(req);
    const resCreate = roomManager.createRoom(auth.user, body);
    if (!resCreate.ok) return sendJson(res, 400, { error: resCreate.error });
    return sendJson(res, 201, { code: resCreate.code, room: resCreate.room });
  }

  if (method === 'GET' && pathname.startsWith('/api/rooms/')) {
    const code = decodeURIComponent(pathname.slice('/api/rooms/'.length));
    const preview = roomManager.getRoomPreview(code);
    if (!preview) return sendJson(res, 404, { error: '房间不存在或已结束' });
    return sendJson(res, 200, { room: preview });
  }

  if (method === 'GET' && pathname === '/api/history') {
    const auth = requireAuthUser(db, req, res);
    if (!auth) return true;
    const matches = db.listUserMatches(auth.user.id, 20).map((m) => ({
      ...m,
      rounds: db.getMatchRounds(m.id),
    }));
    return sendJson(res, 200, { matches });
  }

  return false;
}
