import { loginUser, verifyPassword, sanitizeUser } from '../auth.js';
import { sanitizeRules } from '../roomManager.js';
import { listPublicVariants, COMMON_RULE_FIELDS } from '../engine/variants/index.js';
import { sendJson, readJsonBody, requireAuthUser } from './api.js';

function requireAdmin(db, req, res) {
  const auth = requireAuthUser(db, req, res);
  if (!auth) return null;
  if (auth.user.role !== 'admin') {
    sendJson(res, 403, { error: '需要管理员权限' });
    return null;
  }
  return auth;
}

export async function handleAdminApi(req, res, pathname, urlObj, { db, roomManager }) {
  const method = req.method || 'GET';

  if (method === 'POST' && pathname === '/api/admin/login') {
    const body = await readJsonBody(req);
    const result = loginUser(db, { ...body, requireAdmin: true });
    if (!result.ok) return sendJson(res, result.status, { error: result.error });
    db.logAudit({
      adminId: result.user.id,
      adminUsername: result.user.username,
      action: 'ADMIN_LOGIN',
      targetType: 'system',
      targetId: String(result.user.id),
      details: {},
    });
    return sendJson(res, 200, {
      user: result.user,
      token: result.token,
      defaultPasswordWarning: db.isUsingDefaultAdminPassword(),
    });
  }

  if (!pathname.startsWith('/api/admin/')) {
    return false;
  }

  const auth = requireAdmin(db, req, res);
  if (!auth) return true;
  const admin = auth.user;

  if (method === 'GET' && pathname === '/api/admin/overview') {
    const online = roomManager.getOnlineMetrics();
    const matchStats = db.getMatchStats();
    const recentAudits = db.listAuditLogs({ page: 1, limit: 8 }).items;
    return sendJson(res, 200, {
      ...online,
      totalUsers: db.countUsers(),
      totalMatches: matchStats.totalMatches,
      todayRounds: matchStats.todayRounds,
      uptimeMs: Date.now() - roomManager.startedAt,
      port: roomManager.port,
      defaultPasswordWarning: db.isUsingDefaultAdminPassword(),
      recentAudits,
    });
  }

  if (method === 'GET' && pathname === '/api/admin/rooms') {
    return sendJson(res, 200, { rooms: roomManager.getAdminRoomSummaryList() });
  }

  if (method === 'POST' && pathname === '/api/admin/rooms') {
    const body = await readJsonBody(req);
    const result = roomManager.createRoom(admin, {
      ...body,
      adminCreated: true,
    });
    if (!result.ok) return sendJson(res, 400, { error: result.error });
    db.logAudit({
      adminId: admin.id,
      adminUsername: admin.username,
      action: 'CREATE_ROOM',
      targetType: 'room',
      targetId: result.code,
      details: { name: body.name, fillBots: Boolean(body.fillBots) },
    });
    return sendJson(res, 201, {
      code: result.code,
      room: roomManager.getAdminRoomDetail(result.code),
    });
  }

  const roomMatch = pathname.match(/^\/api\/admin\/rooms\/([^/]+)(?:\/(bot|kick|dissolve|notice))?$/);
  if (roomMatch) {
    const code = decodeURIComponent(roomMatch[1]);
    const subAction = roomMatch[2] || '';

    if (method === 'GET' && !subAction) {
      const detail = roomManager.getAdminRoomDetail(code);
      if (!detail) return sendJson(res, 404, { error: '房间不存在' });
      return sendJson(res, 200, { room: detail });
    }

    if (method === 'POST' && subAction === 'bot') {
      const body = await readJsonBody(req);
      const op = body.op === 'remove' ? 'remove' : 'add';
      const result =
        op === 'remove'
          ? roomManager.removeBot(admin, code, body.seat)
          : roomManager.addBot(admin, code, body.seat, body.level || 'normal');
      if (!result.ok) return sendJson(res, 400, { error: result.error });
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: op === 'remove' ? 'REMOVE_BOT' : 'ADD_BOT',
        targetType: 'room',
        targetId: code,
        details: { seat: body.seat, level: body.level },
      });
      return sendJson(res, 200, { ok: true, room: roomManager.getAdminRoomDetail(code) });
    }

    if (method === 'POST' && subAction === 'kick') {
      const body = await readJsonBody(req);
      const result = roomManager.kickSeat(admin, code, body.seat);
      if (!result.ok) return sendJson(res, 400, { error: result.error });
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'KICK_SEAT',
        targetType: 'room',
        targetId: code,
        details: { seat: body.seat },
      });
      return sendJson(res, 200, { ok: true, room: roomManager.getAdminRoomDetail(code) });
    }

    if (method === 'POST' && subAction === 'dissolve') {
      const body = await readJsonBody(req);
      const reason = String(body.reason || '管理员强制解散了房间').trim();
      const result = roomManager.adminDissolveRoom(code, reason);
      if (!result.ok) return sendJson(res, 404, { error: result.error });
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'DISSOLVE_ROOM',
        targetType: 'room',
        targetId: code,
        details: { reason },
      });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && subAction === 'notice') {
      const body = await readJsonBody(req);
      const result = roomManager.adminSendRoomNotice(code, body.message);
      if (!result.ok) return sendJson(res, 400, { error: result.error });
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'ROOM_NOTICE',
        targetType: 'room',
        targetId: code,
        details: { message: body.message },
      });
      return sendJson(res, 200, { ok: true });
    }
  }

  if (method === 'GET' && pathname === '/api/admin/users') {
    const q = urlObj.searchParams.get('q') || '';
    const filter = urlObj.searchParams.get('filter') || 'all';
    const page = Number(urlObj.searchParams.get('page') || 1);
    const limit = Number(urlObj.searchParams.get('limit') || 20);
    const data = db.listUsers({ q, filter, page, limit });
    return sendJson(res, 200, {
      ...data,
      items: data.items.map((u) => ({
        ...sanitizeUser(u),
        online: roomManager.userSockets.has(u.id),
        activeRoomCode: roomManager.getActiveRoomCodeForUser(u.id),
      })),
    });
  }

  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)(?:\/(chips|status|password))?$/);
  if (userMatch) {
    const targetId = Number(userMatch[1]);
    const subAction = userMatch[2] || '';
    const target = db.getUserById(targetId);
    if (!target) return sendJson(res, 404, { error: '用户不存在' });

    if (method === 'PATCH' && subAction === 'chips') {
      const body = await readJsonBody(req);
      let newChips = target.chips;
      if (body.set !== undefined && body.set !== null && body.set !== '') {
        newChips = Math.max(0, Math.floor(Number(body.set)));
      } else if (body.delta !== undefined) {
        newChips = Math.max(0, target.chips + Math.trunc(Number(body.delta) || 0));
      } else {
        return sendJson(res, 400, { error: '请提供 delta 或 set 参数' });
      }
      const updated = db.setUserChips(targetId, newChips);
      roomManager._sendToUser(targetId, { type: 'USER_SYNC', user: sanitizeUser(updated) });
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'ADJUST_CHIPS',
        targetType: 'user',
        targetId: String(targetId),
        details: {
          username: target.username,
          before: target.chips,
          after: updated.chips,
          reason: body.reason || '',
        },
      });
      return sendJson(res, 200, { user: sanitizeUser(updated) });
    }

    if (method === 'PATCH' && subAction === 'status') {
      const body = await readJsonBody(req);
      const status = body.status === 'banned' ? 'banned' : 'active';
      const reason = String(body.reason || '').trim();
      if (target.role === 'admin' && status === 'banned') {
        return sendJson(res, 400, { error: '不能封禁管理员账号' });
      }
      const updated = db.setUserStatus(targetId, status, reason);
      if (status === 'banned') {
        roomManager.adminKickUser(targetId, reason ? `账号已被封禁（${reason}）` : '账号已被封禁');
      }
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: status === 'banned' ? 'BAN_USER' : 'UNBAN_USER',
        targetType: 'user',
        targetId: String(targetId),
        details: { username: target.username, reason },
      });
      return sendJson(res, 200, { user: sanitizeUser(updated) });
    }

    if (method === 'PATCH' && subAction === 'password') {
      const body = await readJsonBody(req);
      const newPassword = String(body.password || '');
      if (newPassword.length < 4 || newPassword.length > 64) {
        return sendJson(res, 400, { error: '新密码长度需在 4-64 位之间' });
      }
      db.setUserPassword(targetId, newPassword);
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'RESET_USER_PASSWORD',
        targetType: 'user',
        targetId: String(targetId),
        details: { username: target.username },
      });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && !subAction) {
      if (target.role === 'admin') {
        return sendJson(res, 400, { error: '不能删除管理员账号' });
      }
      roomManager.adminKickUser(targetId, '账号已被管理员删除');
      db.deleteUser(targetId);
      db.logAudit({
        adminId: admin.id,
        adminUsername: admin.username,
        action: 'DELETE_USER',
        targetType: 'user',
        targetId: String(targetId),
        details: { username: target.username },
      });
      return sendJson(res, 200, { ok: true });
    }
  }

  if (method === 'GET' && pathname === '/api/admin/matches') {
    const page = Number(urlObj.searchParams.get('page') || 1);
    const limit = Number(urlObj.searchParams.get('limit') || 20);
    const status = urlObj.searchParams.get('status') || 'all';
    return sendJson(res, 200, db.listMatches({ page, limit, status }));
  }

  const matchDetail = pathname.match(/^\/api\/admin\/matches\/(\d+)$/);
  if (method === 'GET' && matchDetail) {
    const matchId = Number(matchDetail[1]);
    const match = db.getMatchById(matchId);
    if (!match) return sendJson(res, 404, { error: '对局记录不存在' });
    const rounds = db.getMatchRounds(matchId);
    return sendJson(res, 200, { match, rounds });
  }

  if (method === 'GET' && pathname === '/api/admin/settings') {
    const settings = db.getAllSettings();
    return sendJson(res, 200, {
      settings: { ...settings, default_rules: sanitizeRules(settings.default_rules) },
      variants: listPublicVariants(),
      common_rule_fields: COMMON_RULE_FIELDS,
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/settings') {
    const body = await readJsonBody(req);
    const current = db.getAllSettings();
    const patch = {};
    if (body.default_rules !== undefined) {
      patch.default_rules = sanitizeRules(body.default_rules, current.default_rules);
    }
    if (body.initial_chips !== undefined) {
      patch.initial_chips = Math.max(0, Math.floor(Number(body.initial_chips) || 0));
    }
    if (body.allow_guest !== undefined) patch.allow_guest = Boolean(body.allow_guest);
    if (body.allow_register !== undefined) patch.allow_register = Boolean(body.allow_register);
    if (body.bot_delay_ms !== undefined) {
      patch.bot_delay_ms = Math.min(5000, Math.max(50, Math.floor(Number(body.bot_delay_ms) || 700)));
    }
    if (body.announcement !== undefined) {
      patch.announcement = String(body.announcement || '').trim().slice(0, 300);
    }
    if (body.maintenance_mode !== undefined) {
      patch.maintenance_mode = Boolean(body.maintenance_mode);
    }

    const updated = db.updateSettings(patch);
    roomManager.broadcastAll({
      type: 'GLOBAL_SETTINGS',
      announcement: updated.announcement || '',
      maintenanceMode: Boolean(updated.maintenance_mode),
    });

    db.logAudit({
      adminId: admin.id,
      adminUsername: admin.username,
      action: 'UPDATE_SETTINGS',
      targetType: 'settings',
      targetId: 'global',
      details: patch,
    });

    return sendJson(res, 200, { settings: updated });
  }

  if (method === 'POST' && pathname === '/api/admin/broadcast') {
    const body = await readJsonBody(req);
    const message = String(body.message || '').trim().slice(0, 300);
    if (!message) return sendJson(res, 400, { error: '广播内容不能为空' });

    if (body.saveAsAnnouncement) {
      db.updateSettings({ announcement: message });
    }
    roomManager.broadcastAll({
      type: 'SYSTEM_BROADCAST',
      message,
      announcement: body.saveAsAnnouncement ? message : undefined,
      ts: Date.now(),
    });
    db.logAudit({
      adminId: admin.id,
      adminUsername: admin.username,
      action: 'GLOBAL_BROADCAST',
      targetType: 'system',
      targetId: 'all',
      details: { message, saveAsAnnouncement: Boolean(body.saveAsAnnouncement) },
    });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/admin/change-password') {
    const body = await readJsonBody(req);
    const oldPass = String(body.oldPassword || '');
    const newPass = String(body.newPassword || '');
    if (!verifyPassword(oldPass, admin.password_hash)) {
      return sendJson(res, 400, { error: '原密码不正确' });
    }
    if (newPass.length < 4 || newPass.length > 64) {
      return sendJson(res, 400, { error: '新密码长度需在 4-64 位之间' });
    }
    db.setUserPassword(admin.id, newPass);
    db.logAudit({
      adminId: admin.id,
      adminUsername: admin.username,
      action: 'CHANGE_ADMIN_PASSWORD',
      targetType: 'user',
      targetId: String(admin.id),
      details: {},
    });
    return sendJson(res, 200, { ok: true, defaultPasswordWarning: db.isUsingDefaultAdminPassword() });
  }

  if (method === 'GET' && pathname === '/api/admin/audit-logs') {
    const page = Number(urlObj.searchParams.get('page') || 1);
    const limit = Number(urlObj.searchParams.get('limit') || 30);
    return sendJson(res, 200, db.listAuditLogs({ page, limit }));
  }

  return false;
}
