import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword, pickAvatarColor } from './auth.js';
import { getDefaultRules } from './engine/variants/index.js';

// 默认玩法（四川麻将）的默认规则，含 variant 字段；具体字段由玩法的 ruleFields 决定
export const DEFAULT_RULES = getDefaultRules();

export const DEFAULT_SETTINGS = {
  default_rules: DEFAULT_RULES,
  initial_chips: 1000,
  allow_guest: true,
  allow_register: true,
  bot_delay_ms: 700,
  announcement: '',
  maintenance_mode: false,
};

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function initDb(dbPath = path.resolve('data/majiang.db'), options = {}) {
  const onMutate = typeof options.onMutate === 'function' ? options.onMutate : null;
  const notifyMutate = () => {
    if (onMutate) onMutate();
  };

  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      nickname TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'player',
      is_guest INTEGER NOT NULL DEFAULT 0,
      chips INTEGER NOT NULL DEFAULT 1000,
      games_played INTEGER NOT NULL DEFAULT 0,
      rounds_played INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      total_score INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      ban_reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_code TEXT NOT NULL,
      room_name TEXT NOT NULL,
      rules_json TEXT NOT NULL,
      players_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'playing',
      rounds_completed INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS match_rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      round_number INTEGER NOT NULL,
      dealer_seat INTEGER NOT NULL,
      end_reason TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      admin_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_matches_started ON matches(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_match_rounds_match ON match_rounds(match_id, round_number);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
  `);

  const now = Date.now();
  const initialSettings = {
    ...DEFAULT_SETTINGS,
    ...(options.botDelayMs !== undefined ? { bot_delay_ms: options.botDelayMs } : {}),
  };

  const insertSettingStmt = sqlite.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)'
  );
  for (const [k, v] of Object.entries(initialSettings)) {
    insertSettingStmt.run(k, JSON.stringify(v), now);
  }
  if (options.botDelayMs !== undefined) {
    sqlite
      .prepare('INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('bot_delay_ms', JSON.stringify(options.botDelayMs), now);
  }

  const defaultAdminUser = process.env.ADMIN_USER || 'admin';
  const defaultAdminPass = process.env.ADMIN_PASS || 'admin123';
  const adminRow = sqlite.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (!adminRow) {
    sqlite
      .prepare(
        `INSERT INTO users (
          username, nickname, password_hash, avatar_color, role, is_guest,
          chips, games_played, rounds_played, wins, total_score, status, ban_reason, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, 'admin', 0, 99999, 0, 0, 0, 0, 'active', '', ?, ?)`
      )
      .run(
        defaultAdminUser,
        '茶馆掌柜',
        hashPassword(defaultAdminPass),
        pickAvatarColor(defaultAdminUser),
        now,
        now
      );
  }

  // Prepared statements
  const stmts = {
    getUserById: sqlite.prepare('SELECT * FROM users WHERE id = ?'),
    getUserByUsername: sqlite.prepare('SELECT * FROM users WHERE username = ?'),
    insertUser: sqlite.prepare(`
      INSERT INTO users (
        username, nickname, password_hash, avatar_color, role, is_guest,
        chips, games_played, rounds_played, wins, total_score, status, ban_reason, created_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'active', '', ?, ?)
    `),
    touchUserSeen: sqlite.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?'),
    updateUserChips: sqlite.prepare('UPDATE users SET chips = ? WHERE id = ?'),
    updateUserStatus: sqlite.prepare('UPDATE users SET status = ?, ban_reason = ? WHERE id = ?'),
    updateUserPassword: sqlite.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
    updateUserStats: sqlite.prepare(`
      UPDATE users
      SET chips = MAX(0, chips + ?),
          rounds_played = rounds_played + ?,
          wins = wins + ?,
          total_score = total_score + ?,
          games_played = games_played + ?
      WHERE id = ?
    `),
    deleteUser: sqlite.prepare("DELETE FROM users WHERE id = ? AND role != 'admin'"),

    createSession: sqlite.prepare(
      'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ),
    getSession: sqlite.prepare('SELECT * FROM sessions WHERE token = ?'),
    deleteSession: sqlite.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteSessionsByUser: sqlite.prepare('DELETE FROM sessions WHERE user_id = ?'),

    getAllSettings: sqlite.prepare('SELECT key, value FROM system_settings'),
    upsertSetting: sqlite.prepare(
      'INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)'
    ),

    createMatch: sqlite.prepare(`
      INSERT INTO matches (room_code, room_name, rules_json, players_json, status, rounds_completed, started_at, ended_at)
      VALUES (?, ?, ?, ?, 'playing', 0, ?, NULL)
    `),
    getMatchById: sqlite.prepare('SELECT * FROM matches WHERE id = ?'),
    updateMatchProgress: sqlite.prepare(
      'UPDATE matches SET rounds_completed = ?, players_json = ? WHERE id = ?'
    ),
    finishMatch: sqlite.prepare(
      'UPDATE matches SET status = ?, rounds_completed = ?, players_json = ?, ended_at = ? WHERE id = ?'
    ),
    insertMatchRound: sqlite.prepare(`
      INSERT INTO match_rounds (match_id, round_number, dealer_seat, end_reason, summary_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    getMatchRounds: sqlite.prepare(
      'SELECT * FROM match_rounds WHERE match_id = ? ORDER BY round_number ASC'
    ),

    insertAuditLog: sqlite.prepare(`
      INSERT INTO audit_logs (admin_id, admin_username, action, target_type, target_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
  };

  function getAllSettings() {
    const rows = stmts.getAllSettings.all();
    const result = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      result[row.key] = safeJsonParse(row.value, row.value);
    }
    return result;
  }

  function updateSettings(patch) {
    const ts = Date.now();
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      stmts.upsertSetting.run(k, JSON.stringify(v), ts);
    }
    notifyMutate();
    return getAllSettings();
  }

  return {
    sqlite,
    close() {
      sqlite.close();
    },
    getUserById(id) {
      return stmts.getUserById.get(id) || null;
    },
    getUserByUsername(username) {
      return stmts.getUserByUsername.get(username) || null;
    },
    createUser({ username, nickname, passwordHash, avatarColor, role = 'player', isGuest = false, chips = 1000 }) {
      const ts = Date.now();
      const res = stmts.insertUser.run(
        username,
        nickname,
        passwordHash,
        avatarColor || pickAvatarColor(username),
        role,
        isGuest ? 1 : 0,
        chips,
        ts,
        ts
      );
      notifyMutate();
      return stmts.getUserById.get(Number(res.lastInsertRowid));
    },
    touchUserSeen(userId) {
      stmts.touchUserSeen.run(Date.now(), userId);
    },
    setUserChips(userId, chips) {
      const clean = Math.max(0, Math.floor(Number(chips) || 0));
      stmts.updateUserChips.run(clean, userId);
      notifyMutate();
      return stmts.getUserById.get(userId);
    },
    setUserStatus(userId, status, banReason = '') {
      stmts.updateUserStatus.run(status, banReason || '', userId);
      if (status === 'banned') {
        stmts.deleteSessionsByUser.run(userId);
      }
      notifyMutate();
      return stmts.getUserById.get(userId);
    },
    setUserPassword(userId, newPassword) {
      stmts.updateUserPassword.run(hashPassword(newPassword), userId);
      notifyMutate();
      return stmts.getUserById.get(userId);
    },
    applyUserMatchDelta(userId, { chipsDelta = 0, roundsDelta = 0, winsDelta = 0, scoreDelta = 0, gamesDelta = 0 }) {
      stmts.updateUserStats.run(
        Math.trunc(chipsDelta),
        Math.trunc(roundsDelta),
        Math.trunc(winsDelta),
        Math.trunc(scoreDelta),
        Math.trunc(gamesDelta),
        userId
      );
      notifyMutate();
      return stmts.getUserById.get(userId);
    },
    deleteUser(userId) {
      const res = stmts.deleteUser.run(userId);
      if (res.changes > 0) notifyMutate();
      return res.changes > 0;
    },
    listUsers({ q = '', filter = 'all', page = 1, limit = 20 } = {}) {
      const clauses = [];
      const params = [];
      if (q && q.trim()) {
        const like = `%${q.trim()}%`;
        clauses.push('(username LIKE ? OR nickname LIKE ?)');
        params.push(like, like);
      }
      if (filter === 'active') {
        clauses.push("status = 'active'");
      } else if (filter === 'banned') {
        clauses.push("status = 'banned'");
      } else if (filter === 'guest') {
        clauses.push('is_guest = 1');
      } else if (filter === 'registered') {
        clauses.push("is_guest = 0 AND role != 'admin'");
      } else if (filter === 'admin') {
        clauses.push("role = 'admin'");
      }

      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const totalRow = sqlite
        .prepare(`SELECT COUNT(*) AS cnt FROM users ${where}`)
        .get(...params);
      const total = Number(totalRow?.cnt || 0);
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * safeLimit;
      const rows = sqlite
        .prepare(`SELECT * FROM users ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, safeLimit, offset);

      return { items: rows, total, page: safePage, limit: safeLimit };
    },
    countUsers() {
      const row = sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get();
      return Number(row?.cnt || 0);
    },
    isUsingDefaultAdminPassword() {
      const admin = sqlite.prepare("SELECT username, password_hash FROM users WHERE role = 'admin' LIMIT 1").get();
      if (!admin) return false;
      return admin.username === 'admin' && verifyPassword('admin123', admin.password_hash);
    },

    createSession(token, userId, createdAt, expiresAt) {
      stmts.createSession.run(token, userId, createdAt, expiresAt);
      notifyMutate();
    },
    getSession(token) {
      return stmts.getSession.get(token) || null;
    },
    deleteSession(token) {
      stmts.deleteSession.run(token);
      notifyMutate();
    },

    getAllSettings,
    updateSettings,

    createMatch({ roomCode, roomName, rules, players }) {
      const res = stmts.createMatch.run(
        roomCode,
        roomName,
        JSON.stringify(rules),
        JSON.stringify(players),
        Date.now()
      );
      notifyMutate();
      return Number(res.lastInsertRowid);
    },
    getMatchById(id) {
      const row = stmts.getMatchById.get(id);
      if (!row) return null;
      return {
        ...row,
        rules: safeJsonParse(row.rules_json, {}),
        players: safeJsonParse(row.players_json, []),
      };
    },
    updateMatchProgress(matchId, roundsCompleted, players) {
      stmts.updateMatchProgress.run(roundsCompleted, JSON.stringify(players), matchId);
      notifyMutate();
    },
    finishMatch(matchId, status, roundsCompleted, players) {
      stmts.finishMatch.run(status, roundsCompleted, JSON.stringify(players), Date.now(), matchId);
      notifyMutate();
    },
    addMatchRound({ matchId, roundNumber, dealerSeat, endReason, summary }) {
      const res = stmts.insertMatchRound.run(
        matchId,
        roundNumber,
        dealerSeat,
        endReason,
        JSON.stringify(summary),
        Date.now()
      );
      notifyMutate();
      return Number(res.lastInsertRowid);
    },
    getMatchRounds(matchId) {
      return stmts.getMatchRounds.all(matchId).map((row) => ({
        ...row,
        summary: safeJsonParse(row.summary_json, {}),
      }));
    },
    listMatches({ page = 1, limit = 20, status = 'all' } = {}) {
      const clauses = [];
      const params = [];
      if (status && status !== 'all') {
        clauses.push('status = ?');
        params.push(status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const total = Number(
        sqlite.prepare(`SELECT COUNT(*) AS cnt FROM matches ${where}`).get(...params)?.cnt || 0
      );
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * safeLimit;
      const rows = sqlite
        .prepare(`SELECT * FROM matches ${where} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...params, safeLimit, offset);
      return {
        items: rows.map((row) => ({
          ...row,
          rules: safeJsonParse(row.rules_json, {}),
          players: safeJsonParse(row.players_json, []),
        })),
        total,
        page: safePage,
        limit: safeLimit,
      };
    },
    listUserMatches(userId, limit = 20) {
      const rows = sqlite
        .prepare('SELECT * FROM matches ORDER BY started_at DESC, id DESC LIMIT 100')
        .all();
      const matched = [];
      for (const row of rows) {
        const players = safeJsonParse(row.players_json, []);
        if (players.some((p) => !p.isBot && Number(p.userId) === Number(userId))) {
          matched.push({
            ...row,
            rules: safeJsonParse(row.rules_json, {}),
            players,
          });
          if (matched.length >= limit) break;
        }
      }
      return matched;
    },
    getMatchStats() {
      const totalMatches = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM matches').get()?.cnt || 0);
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayRounds = Number(
        sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM match_rounds WHERE created_at >= ?')
          .get(startOfDay.getTime())?.cnt || 0
      );
      return { totalMatches, todayRounds };
    },

    logAudit({ adminId, adminUsername, action, targetType, targetId = '', details = {} }) {
      const res = stmts.insertAuditLog.run(
        adminId ?? null,
        adminUsername || 'system',
        action,
        targetType,
        String(targetId),
        JSON.stringify(details),
        Date.now()
      );
      notifyMutate();
      return Number(res.lastInsertRowid);
    },
    listAuditLogs({ page = 1, limit = 30 } = {}) {
      const total = Number(sqlite.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get()?.cnt || 0);
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
      const safePage = Math.max(1, Number(page) || 1);
      const offset = (safePage - 1) * safeLimit;
      const rows = sqlite
        .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
        .all(safeLimit, offset);
      return {
        items: rows.map((row) => ({
          ...row,
          details: safeJsonParse(row.details_json, {}),
        })),
        total,
        page: safePage,
        limit: safeLimit,
      };
    },
  };
}
