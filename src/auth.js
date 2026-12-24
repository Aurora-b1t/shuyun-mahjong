import crypto from 'node:crypto';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(String(password), salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

const AVATAR_COLORS = [
  '#c94038',
  '#2d7d63',
  '#2c6b9e',
  '#9c6b27',
  '#7d3c98',
  '#b95729',
  '#2e867c',
  '#4d5b9e',
];

export function pickAvatarColor(seed = '') {
  if (!seed) {
    return AVATAR_COLORS[crypto.randomInt(0, AVATAR_COLORS.length)];
  }
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function extractToken(req) {
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  const cookie = req.headers?.cookie;
  if (typeof cookie === 'string' && cookie) {
    for (const part of cookie.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'mj_token' && v) {
        return decodeURIComponent(v);
      }
    }
  }
  if (req.url) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const qt = url.searchParams.get('token');
      if (qt) return qt;
    } catch {
      // ignore malformed URL
    }
  }
  return null;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    avatarColor: user.avatar_color,
    role: user.role,
    isGuest: Boolean(user.is_guest),
    chips: user.chips,
    gamesPlayed: user.games_played,
    roundsPlayed: user.rounds_played,
    wins: user.wins,
    totalScore: user.total_score,
    status: user.status,
    banReason: user.ban_reason || '',
    createdAt: user.created_at,
    lastSeenAt: user.last_seen_at,
  };
}

export function registerUser(db, { username, password, nickname }) {
  const settings = db.getAllSettings();
  if (settings.allow_register === false) {
    return { ok: false, status: 403, error: '当前暂未开放账号注册' };
  }

  const cleanUser = String(username || '').trim();
  const cleanNick = String(nickname || cleanUser).trim();
  const rawPass = String(password || '');

  if (!/^[a-zA-Z0-9_]{3,24}$/.test(cleanUser)) {
    return { ok: false, status: 400, error: '用户名需为 3-24 位字母、数字或下划线' };
  }
  if (rawPass.length < 4 || rawPass.length > 64) {
    return { ok: false, status: 400, error: '密码长度需在 4-64 位之间' };
  }
  if (cleanNick.length < 1 || cleanNick.length > 20) {
    return { ok: false, status: 400, error: '昵称长度需在 1-20 个字符之间' };
  }

  const existing = db.getUserByUsername(cleanUser);
  if (existing) {
    return { ok: false, status: 409, error: '用户名已被注册' };
  }

  const initialChips = Number.isFinite(Number(settings.initial_chips))
    ? Math.max(0, Math.floor(Number(settings.initial_chips)))
    : 1000;

  const user = db.createUser({
    username: cleanUser,
    nickname: cleanNick,
    passwordHash: hashPassword(rawPass),
    avatarColor: pickAvatarColor(cleanUser),
    role: 'player',
    isGuest: false,
    chips: initialChips,
  });

  const token = createSession(db, user.id);
  return { ok: true, user: sanitizeUser(user), token };
}

export function loginUser(db, { username, password, requireAdmin = false }) {
  const cleanUser = String(username || '').trim();
  const rawPass = String(password || '');
  if (!cleanUser || !rawPass) {
    return { ok: false, status: 400, error: '请输入用户名和密码' };
  }

  const user = db.getUserByUsername(cleanUser);
  if (!user || !verifyPassword(rawPass, user.password_hash)) {
    return { ok: false, status: 401, error: '用户名或密码错误' };
  }

  if (user.status === 'banned') {
    const reason = user.ban_reason ? `（原因：${user.ban_reason}）` : '';
    return { ok: false, status: 403, error: `账号已被封禁${reason}` };
  }

  if (requireAdmin && user.role !== 'admin') {
    return { ok: false, status: 403, error: '需要管理员权限' };
  }

  db.touchUserSeen(user.id);
  const freshUser = db.getUserById(user.id);
  const token = createSession(db, user.id);
  return { ok: true, user: sanitizeUser(freshUser), token };
}

export function createGuestUser(db, { nickname } = {}) {
  const settings = db.getAllSettings();
  if (settings.allow_guest === false) {
    return { ok: false, status: 403, error: '当前暂未开放游客模式，请注册或登录账号' };
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  const username = `guest_${suffix}`;
  let cleanNick = String(nickname || '').trim();
  if (!cleanNick) {
    cleanNick = `茶客_${suffix.slice(0, 4).toUpperCase()}`;
  }
  cleanNick = cleanNick.slice(0, 20);

  const initialChips = Number.isFinite(Number(settings.initial_chips))
    ? Math.max(0, Math.floor(Number(settings.initial_chips)))
    : 1000;

  const user = db.createUser({
    username,
    nickname: cleanNick,
    passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')),
    avatarColor: pickAvatarColor(username),
    role: 'player',
    isGuest: true,
    chips: initialChips,
  });

  const token = createSession(db, user.id);
  return { ok: true, user: sanitizeUser(user), token };
}

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.createSession(token, userId, now, now + SESSION_TTL_MS);
  return token;
}

export function getUserByToken(db, token) {
  if (!token) return null;
  const session = db.getSession(token);
  if (!session) return null;
  if (session.expires_at < Date.now()) {
    db.deleteSession(token);
    return null;
  }
  const user = db.getUserById(session.user_id);
  if (!user) {
    db.deleteSession(token);
    return null;
  }
  db.touchUserSeen(user.id);
  return user;
}

export function logoutToken(db, token) {
  if (!token) return;
  db.deleteSession(token);
}
