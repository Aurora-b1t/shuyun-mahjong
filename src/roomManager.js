import crypto from 'node:crypto';
import {
  sanitizeRules as sanitizeVariantRules,
  resolveVariant,
  resolveSeatCount,
  createRoundForRules,
} from './engine/variants/index.js';
import { getUserByToken, pickAvatarColor, sanitizeUser } from './auth.js';

const BOT_NAMES = [
  '川妹子·幺鸡',
  '巴适哥·东风',
  '火锅侠·五筒',
  '熊猫客·九条',
  '茶馆阿伯',
  '锦里雀友',
  '春熙牌神',
  '峨眉居士',
];

const BOT_LEVEL_LABELS = {
  easy: '萌新',
  normal: '老手',
  hard: '雀神',
};

const VALID_PROP_IDS = new Set(['flower', 'egg', 'tomato', 'bomb', 'beer', 'kiss']);

/**
 * 校验房间规则（按 rules.variant 分派到对应玩法的 schema）。
 * 保留在这里导出是为了兼容现有调用方（adminApi 等）。
 */
export function sanitizeRules(input = {}, base = {}) {
  return sanitizeVariantRules(input, base);
}

export class RoomManager {
  constructor(db, options = {}) {
    this.db = db;
    this.startedAt = Date.now();
    this.lanUrls = options.lanUrls || [];
    this.port = options.port || 3000;
    this.rooms = new Map();
    this.userRoomMap = new Map();
    this.userSockets = new Map();
    this.adminSubscribers = new Set();
  }

  setServerInfo({ port, lanUrls }) {
    if (port !== undefined) this.port = port;
    if (lanUrls !== undefined) this.lanUrls = lanUrls;
  }

  _generateRoomCode() {
    for (let i = 0; i < 50; i += 1) {
      const code = String(crypto.randomInt(100000, 1000000));
      if (!this.rooms.has(code)) return code;
    }
    return String(Date.now()).slice(-6);
  }

  getActiveRoomCodeForUser(userId) {
    const code = this.userRoomMap.get(userId);
    if (!code) return null;
    if (!this.rooms.has(code)) {
      this.userRoomMap.delete(userId);
      return null;
    }
    return code;
  }

  _sendToUser(userId, payload) {
    const set = this.userSockets.get(userId);
    if (!set) return;
    const text = JSON.stringify(payload);
    for (const client of set) {
      if (client.isOpen) client.sendText(text);
    }
  }

  broadcastAll(payload) {
    const text = JSON.stringify(payload);
    for (const set of this.userSockets.values()) {
      for (const client of set) {
        if (client.isOpen) client.sendText(text);
      }
    }
    for (const client of this.adminSubscribers) {
      if (client.isOpen) client.sendText(text);
    }
  }

  _notifyAdmins(type, data) {
    if (this.adminSubscribers.size === 0) return;
    const text = JSON.stringify({ type, ...data });
    for (const client of this.adminSubscribers) {
      if (client.isOpen) client.sendText(text);
    }
  }

  _broadcastLobby() {
    const rooms = this.getPublicRoomList();
    const text = JSON.stringify({ type: 'LOBBY_ROOMS', rooms });
    for (const [userId, set] of this.userSockets.entries()) {
      if (this.userRoomMap.has(userId)) continue;
      for (const client of set) {
        if (client.isOpen) client.sendText(text);
      }
    }
    this._notifyAdmins('ADMIN_ROOMS', { rooms: this.getAdminRoomSummaryList() });
  }

  _broadcastRoomState(room) {
    for (const seat of room.seats) {
      if (seat && !seat.isBot && seat.userId) {
        const view = this._buildRoomStateForSeat(room, seat.seat);
        this._sendToUser(seat.userId, { type: 'ROOM_STATE', room: view });
      }
    }
    this._notifyAdmins('ADMIN_ROOM_UPDATED', {
      room: this.getAdminRoomDetail(room.code),
      rooms: this.getAdminRoomSummaryList(),
    });
  }

  _addSystemChat(room, text) {
    room.chatHistory.push({
      id: crypto.randomUUID(),
      seat: -1,
      nickname: '系统',
      text,
      isSystem: true,
      ts: Date.now(),
    });
    if (room.chatHistory.length > 50) room.chatHistory.shift();
  }

  _buildRoomStateForSeat(room, viewerSeat) {
    return {
      code: room.code,
      name: room.name,
      hostUserId: room.hostUserId,
      status: room.status,
      rules: room.rules,
      maxPlayers: room.seats.length,
      currentRound: room.currentRound,
      totalRounds: room.rules.totalRounds,
      dealerSeat: room.dealerSeat,
      mySeat: viewerSeat,
      serverNow: Date.now(),
      turnDeadlineAt: room.turnDeadlineAt,
      createdAt: room.createdAt,
      seats: room.seats.map((s, idx) =>
        s
          ? {
              seat: idx,
              isBot: s.isBot,
              botLevel: s.botLevel,
              userId: s.userId,
              username: s.username,
              nickname: s.nickname,
              avatarColor: s.avatarColor,
              ready: s.ready,
              readyNext: s.readyNext,
              online: s.online,
              trustee: s.trustee,
              totalScore: s.totalScore,
              wins: s.wins,
            }
          : null
      ),
      earlyEnded: Boolean(room.earlyEnded),
      completedRounds: room.completedRounds || 0,
      endVote: room.endVote
        ? {
            initiatorSeat: room.endVote.initiatorSeat,
            initiatorName: room.endVote.initiatorName,
            requiredSeats: [...room.endVote.requiredSeats],
            votes: { ...room.endVote.votes },
            expiresAt: room.endVote.expiresAt,
          }
        : null,
      game: room.round ? room.round.getPlayerView(viewerSeat) : null,
      chatHistory: room.chatHistory.slice(-30),
    };
  }

  getPublicRoomList() {
    const list = [];
    for (const room of this.rooms.values()) {
      const playerCount = room.seats.filter(Boolean).length;
      const botCount = room.seats.filter((s) => s && s.isBot).length;
      const host = room.seats.find((s) => s && s.userId === room.hostUserId);
      list.push({
        code: room.code,
        name: room.name,
        status: room.status,
        playerCount,
        maxPlayers: room.seats.length,
        botCount,
        humanCount: playerCount - botCount,
        currentRound: room.currentRound,
        totalRounds: room.rules.totalRounds,
        rules: room.rules,
        hostNickname: host ? host.nickname : '茶馆房主',
        createdAt: room.createdAt,
      });
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list;
  }

  getRoomPreview(code) {
    const room = this.rooms.get(String(code || '').trim());
    if (!room) return null;
    return {
      code: room.code,
      name: room.name,
      status: room.status,
      playerCount: room.seats.filter(Boolean).length,
      maxPlayers: room.seats.length,
      rules: room.rules,
      seats: room.seats.map((s, idx) =>
        s
          ? {
              seat: idx,
              nickname: s.nickname,
              isBot: s.isBot,
              botLevel: s.botLevel,
              online: s.online,
            }
          : null
      ),
    };
  }

  getAdminRoomSummaryList() {
    const list = [];
    for (const room of this.rooms.values()) {
      const seats = room.seats.filter(Boolean);
      const botCount = seats.filter((s) => s.isBot).length;
      list.push({
        code: room.code,
        name: room.name,
        status: room.status,
        playerCount: seats.length,
        maxPlayers: room.seats.length,
        humanCount: seats.length - botCount,
        botCount,
        currentRound: room.currentRound,
        totalRounds: room.rules.totalRounds,
        phase: room.round ? room.round.phase : null,
        subPhase: room.round ? room.round.subPhase : null,
        remainingWall: room.round ? room.round.remainingWall : null,
        rules: room.rules,
        createdAt: room.createdAt,
        seats: room.seats.map((s, idx) =>
          s
            ? {
                seat: idx,
                nickname: s.nickname,
                username: s.username,
                isBot: s.isBot,
                botLevel: s.botLevel,
                online: s.online,
                trustee: s.trustee,
                totalScore: s.totalScore,
              }
            : null
        ),
      });
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list;
  }

  getAdminRoomDetail(code) {
    const room = this.rooms.get(String(code || '').trim());
    if (!room) return null;
    return {
      code: room.code,
      name: room.name,
      hostUserId: room.hostUserId,
      status: room.status,
      rules: room.rules,
      maxPlayers: room.seats.length,
      currentRound: room.currentRound,
      totalRounds: room.rules.totalRounds,
      dealerSeat: room.dealerSeat,
      matchId: room.matchId,
      createdAt: room.createdAt,
      seats: room.seats.map((s, idx) => (s ? { ...s, seat: idx } : null)),
      game: room.round ? room.round.getAdminView() : null,
      chatHistory: room.chatHistory,
    };
  }

  getOnlineMetrics() {
    let onlineUsers = 0;
    for (const set of this.userSockets.values()) {
      if (set.size > 0) onlineUsers += 1;
    }
    let playingRooms = 0;
    let activeBots = 0;
    for (const room of this.rooms.values()) {
      if (room.status === 'playing') playingRooms += 1;
      for (const s of room.seats) {
        if (s && s.isBot) activeBots += 1;
      }
    }
    return {
      onlineUsers,
      activeRooms: this.rooms.size,
      playingRooms,
      activeBots,
    };
  }

  // ---- WebSocket Registration & Dispatch ----
  attachClient(client, tokenFromQuery) {
    client.on('error', () => {
      // Socket errors (e.g. EPIPE/ECONNRESET on abrupt disconnect) are cleaned up via close
    });

    const handleAuth = (token, adminSubscribe = false) => {
      const user = getUserByToken(this.db, token);
      if (!user) {
        client.sendJson({ type: 'AUTH_ERROR', error: '登录凭证无效或已过期' });
        return false;
      }
      if (user.status === 'banned') {
        client.sendJson({ type: 'BANNED', error: '账号已被封禁', reason: user.ban_reason || '' });
        client.close(4003, 'Banned');
        return false;
      }

      if (adminSubscribe) {
        if (user.role !== 'admin') {
          client.sendJson({ type: 'AUTH_ERROR', error: '需要管理员权限' });
          return false;
        }
        client.meta.userId = user.id;
        client.meta.isAdminSub = true;
        this.adminSubscribers.add(client);
        client.sendJson({
          type: 'ADMIN_CONNECTED',
          rooms: this.getAdminRoomSummaryList(),
          metrics: this.getOnlineMetrics(),
        });
        return true;
      }

      client.meta.userId = user.id;
      let set = this.userSockets.get(user.id);
      if (!set) {
        set = new Set();
        this.userSockets.set(user.id, set);
      }
      set.add(client);

      const settings = this.db.getAllSettings();
      const activeCode = this.getActiveRoomCodeForUser(user.id);
      let roomView = null;
      if (activeCode) {
        const room = this.rooms.get(activeCode);
        const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
        if (seat) {
          seat.online = true;
          roomView = this._buildRoomStateForSeat(room, seat.seat);
          this._broadcastRoomState(room);
        }
      }

      client.sendJson({
        type: 'AUTH_OK',
        user: sanitizeUser(user),
        activeRoomCode: activeCode,
        room: roomView,
        rooms: activeCode ? undefined : this.getPublicRoomList(),
        announcement: settings.announcement || '',
        maintenanceMode: Boolean(settings.maintenance_mode),
      });

      this._notifyAdmins('ADMIN_METRICS', { metrics: this.getOnlineMetrics() });
      return true;
    };

    if (tokenFromQuery) {
      const url = new URL(client.req.url || '/ws', 'http://localhost');
      const isAdmin = url.searchParams.get('admin') === '1';
      handleAuth(tokenFromQuery, isAdmin);
    }

    client.on('message', (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        client.sendJson({ type: 'ERROR', error: '消息格式错误' });
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'PING') {
        client.sendJson({ type: 'PONG', ts: Date.now() });
        return;
      }

      if (msg.type === 'AUTH') {
        handleAuth(msg.token, Boolean(msg.adminSubscribe));
        return;
      }

      const userId = client.meta.userId;
      if (!userId) {
        client.sendJson({ type: 'ERROR', error: '请先认证登录' });
        return;
      }

      const user = this.db.getUserById(userId);
      if (!user || user.status === 'banned') {
        client.sendJson({ type: 'BANNED', error: '账号已被封禁' });
        client.close(4003, 'Banned');
        return;
      }

      this._handleWsMessage(client, user, msg);
    });

    client.on('close', () => {
      this.adminSubscribers.delete(client);
      const userId = client.meta.userId;
      if (!userId) return;
      const set = this.userSockets.get(userId);
      if (set) {
        set.delete(client);
        if (set.size === 0) {
          this.userSockets.delete(userId);
          const code = this.userRoomMap.get(userId);
          if (code && this.rooms.has(code)) {
            const room = this.rooms.get(code);
            const seat = room.seats.find((s) => s && !s.isBot && s.userId === userId);
            if (seat) {
              seat.online = false;
              this._broadcastRoomState(room);
            }
          }
        }
      }
      this._notifyAdmins('ADMIN_METRICS', { metrics: this.getOnlineMetrics() });
    });
  }

  _handleWsMessage(client, user, msg) {
    const sendErr = (res) => {
      if (res && !res.ok) {
        client.sendJson({ type: 'ACTION_ERROR', error: res.error || '操作失败' });
      }
    };

    switch (msg.type) {
      case 'LIST_ROOMS':
        client.sendJson({ type: 'LOBBY_ROOMS', rooms: this.getPublicRoomList() });
        break;
      case 'CREATE_ROOM': {
        const res = this.createRoom(user, msg);
        if (!res.ok) sendErr(res);
        break;
      }
      case 'JOIN_ROOM': {
        const res = this.joinRoom(user, msg.roomCode);
        if (!res.ok) sendErr(res);
        break;
      }
      case 'LEAVE_ROOM': {
        const res = this.leaveRoom(user, msg.roomCode || this.getActiveRoomCodeForUser(user.id));
        if (!res.ok) sendErr(res);
        else client.sendJson({ type: 'LEFT_ROOM', rooms: this.getPublicRoomList() });
        break;
      }
      case 'TOGGLE_READY':
        sendErr(this.toggleReady(user, this.getActiveRoomCodeForUser(user.id)));
        break;
      case 'TOGGLE_TRUSTEE':
        sendErr(this.toggleTrustee(user, this.getActiveRoomCodeForUser(user.id), msg.trustee));
        break;
      case 'ADD_BOT':
        sendErr(this.addBot(user, this.getActiveRoomCodeForUser(user.id), msg.seat, msg.level));
        break;
      case 'REMOVE_BOT':
        sendErr(this.removeBot(user, this.getActiveRoomCodeForUser(user.id), msg.seat));
        break;
      case 'FILL_BOTS':
        sendErr(this.fillBots(user, this.getActiveRoomCodeForUser(user.id), msg.level));
        break;
      case 'KICK_SEAT':
        sendErr(this.kickSeat(user, this.getActiveRoomCodeForUser(user.id), msg.seat));
        break;
      case 'UPDATE_RULES':
        sendErr(this.updateRules(user, this.getActiveRoomCodeForUser(user.id), msg.rules));
        break;
      case 'START_MATCH':
        sendErr(this.startMatch(user, this.getActiveRoomCodeForUser(user.id)));
        break;
      case 'NEXT_ROUND':
        sendErr(this.nextRound(user, this.getActiveRoomCodeForUser(user.id)));
        break;
      case 'RESTART_MATCH':
        sendErr(this.restartMatch(user, this.getActiveRoomCodeForUser(user.id)));
        break;
      case 'END_MATCH_EARLY':
        sendErr(this.requestEndMatchEarly(user, this.getActiveRoomCodeForUser(user.id)));
        break;
      case 'VOTE_END_MATCH':
        sendErr(this.voteEndMatch(user, this.getActiveRoomCodeForUser(user.id), Boolean(msg.agree)));
        break;
      case 'SWAP_THREE':
        sendErr(this.handleSwapThree(user, this.getActiveRoomCodeForUser(user.id), msg.tiles));
        break;
      case 'DING_QUE':
        sendErr(this.handleDingQue(user, this.getActiveRoomCodeForUser(user.id), msg.suit));
        break;
      case 'GAME_ACTION':
        sendErr(this.handleGameAction(user, this.getActiveRoomCodeForUser(user.id), msg.action));
        break;
      case 'CHAT':
        sendErr(this.handleChat(user, this.getActiveRoomCodeForUser(user.id), msg.text));
        break;
      case 'THROW_PROP':
        sendErr(this.handleThrowProp(user, this.getActiveRoomCodeForUser(user.id), msg.targetSeat, msg.propId));
        break;
      default:
        client.sendJson({ type: 'ERROR', error: `未知指令: ${msg.type}` });
    }
  }

  // ---- Room Lifecycle ----
  createRoom(user, options = {}) {
    const settings = this.db.getAllSettings();
    if (settings.maintenance_mode && user.role !== 'admin') {
      return { ok: false, error: '系统维护中，暂不支持新建房间' };
    }

    const existingCode = this.getActiveRoomCodeForUser(user.id);
    if (existingCode) {
      const oldRoom = this.rooms.get(existingCode);
      if (oldRoom && oldRoom.status === 'playing') {
        return { ok: false, error: `您正在房间 ${existingCode} 对局中，无法新建房间` };
      }
      if (oldRoom) {
        this.leaveRoom(user, existingCode);
      }
    }

    const code = this._generateRoomCode();
    const rules = sanitizeRules(options.rules, settings.default_rules || {});
    const variant = resolveVariant(rules.variant);
    const seatCount = resolveSeatCount(variant, rules);
    const defaultSuffix = variant.texts?.roomDefaultSuffix || (variant.category === 'poker' ? '的棋牌桌' : '的麻将馆');
    const cleanName = String(options.name || `${user.nickname}${defaultSuffix}`).trim().slice(0, 28) || '蜀韵棋牌室';

    const room = {
      code,
      name: cleanName,
      hostUserId: options.adminCreated ? null : user.id,
      rules,
      status: 'waiting',
      seats: Array(seatCount).fill(null),
      currentRound: 0,
      dealerSeat: 0,
      round: null,
      roundSettled: false,
      earlyEnded: false,
      completedRounds: 0,
      endVote: null,
      lastEndVoteRejectedAt: 0,
      matchId: null,
      chatHistory: [],
      createdAt: Date.now(),
      actionSeq: 0,
      timer: null,
      botTimer: null,
      turnDeadlineAt: null,
    };

    if (!options.adminCreated) {
      room.seats[0] = {
        seat: 0,
        isBot: false,
        botLevel: null,
        userId: user.id,
        username: user.username,
        nickname: user.nickname,
        avatarColor: user.avatar_color,
        ready: true,
        readyNext: false,
        online: true,
        trustee: false,
        totalScore: 0,
        wins: 0,
      };
      this.userRoomMap.set(user.id, code);
      this._addSystemChat(room, `${user.nickname} 创建了房间（${code}）`);
    } else {
      this._addSystemChat(room, `管理员创建了房间（${code}）`);
    }

    this.rooms.set(code, room);

    if (options.fillBots) {
      const level = ['easy', 'normal', 'hard'].includes(options.botLevel) ? options.botLevel : 'normal';
      for (let s = 0; s < room.seats.length; s += 1) {
        if (!room.seats[s]) this._seatBot(room, s, level);
      }
    }

    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true, room: this._buildRoomStateForSeat(room, 0), code };
  }

  joinRoom(user, roomCode) {
    const code = String(roomCode || '').trim();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: '房间不存在或已解散' };
    }

    // Reconnect if already seated in this room
    const existingSeat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (existingSeat) {
      existingSeat.online = true;
      this.userRoomMap.set(user.id, code);
      this._broadcastRoomState(room);
      return { ok: true, room: this._buildRoomStateForSeat(room, existingSeat.seat) };
    }

    const otherCode = this.getActiveRoomCodeForUser(user.id);
    if (otherCode && otherCode !== code) {
      const oldRoom = this.rooms.get(otherCode);
      if (oldRoom && oldRoom.status === 'playing') {
        return { ok: false, error: `您正在房间 ${otherCode} 对局中` };
      }
      if (oldRoom) {
        this.leaveRoom(user, otherCode);
      }
    }

    if (room.status !== 'waiting') {
      return { ok: false, error: '该房间对局已开始，无法中途加入' };
    }

    const emptyIdx = room.seats.findIndex((s) => s === null);
    if (emptyIdx === -1) {
      return { ok: false, error: '房间已满' };
    }

    if (room.hostUserId === null) {
      room.hostUserId = user.id;
    }

    room.seats[emptyIdx] = {
      seat: emptyIdx,
      isBot: false,
      botLevel: null,
      userId: user.id,
      username: user.username,
      nickname: user.nickname,
      avatarColor: user.avatar_color,
      ready: room.hostUserId === user.id,
      readyNext: false,
      online: true,
      trustee: false,
      totalScore: 0,
      wins: 0,
    };

    this.userRoomMap.set(user.id, code);
    this._addSystemChat(room, `${user.nickname} 加入了牌桌`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true, room: this._buildRoomStateForSeat(room, emptyIdx) };
  }

  leaveRoom(user, roomCode) {
    const code = String(roomCode || '').trim();
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: '房间不存在' };

    const seatIdx = room.seats.findIndex((s) => s && !s.isBot && s.userId === user.id);
    if (seatIdx === -1) return { ok: false, error: '您不在该房间中' };

    if (room.status === 'playing') {
      // During live match: allow soft-exit? No, keep seat for reconnect unless finished;
      // If user explicitly clicks leave during playing, mark trustee = true so bots can cover, or allow leaving only if match finished?
      // Better UX: allow leaving to lobby only when waiting/finished; during playing, enable trustee & notify!
      // Wait: what if all humans leave a playing room with bots? Let's keep them seated with trustee=true & remove userRoomMap? No, keeping userRoomMap allows "回到房间", OR let's provide toggleTrustee + force leave?
      // Actually if they explicitly click "离开房间" while playing, putting them in trustee or refusing? If they want to abandon a bot match, letting them leave if they are the ONLY human (dissolve room cleanly!) or enabling trustee is very friendly!
      const otherHumans = room.seats.filter((s, idx) => s && !s.isBot && idx !== seatIdx);
      if (otherHumans.length === 0) {
        // Only human left -> dissolve cleanly so player is never trapped in a bot match!
        this._dissolveRoomInternal(room, '房主离开，对局已结束');
        return { ok: true };
      }
      return { ok: false, error: '对局进行中无法退房，您可以开启“托管”或等待本局结束' };
    }

    // Waiting or finished
    this.userRoomMap.delete(user.id);
    const leavingName = room.seats[seatIdx].nickname;
    room.seats[seatIdx] = null;

    const remainingHumans = room.seats.filter((s) => s && !s.isBot);
    if (remainingHumans.length === 0) {
      this._clearTimers(room);
      this._clearEndVote(room);
      this.rooms.delete(room.code);
      this._broadcastLobby();
      return { ok: true };
    }

    if (room.hostUserId === user.id) {
      room.hostUserId = remainingHumans[0].userId;
      remainingHumans[0].ready = true;
    }

    this._addSystemChat(room, `${leavingName} 离开了房间`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true };
  }

  toggleReady(user, roomCode) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '不在座位上' };

    if (room.status === 'waiting') {
      seat.ready = !seat.ready;
      this._broadcastRoomState(room);
      return { ok: true };
    }

    if (room.status === 'playing' && room.round && room.round.phase === 'FINISHED') {
      seat.readyNext = true;
      this._broadcastRoomState(room);
      const humans = room.seats.filter((s) => s && !s.isBot);
      if (humans.every((h) => h.readyNext)) {
        this._advanceToNextRound(room);
      }
      return { ok: true };
    }

    return { ok: false, error: '当前状态不可切换准备' };
  }

  toggleTrustee(user, roomCode, value) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '不在座位上' };

    seat.trustee = value === undefined ? !seat.trustee : Boolean(value);
    this._addSystemChat(room, `${seat.nickname} ${seat.trustee ? '开启了托管' : '取消了托管'}`);
    if (room.status === 'playing' && room.round && room.round.phase !== 'FINISHED') {
      this._clearTimers(room);
      room.actionSeq += 1;
      this._scheduleNextActions(room);
    }
    this._broadcastRoomState(room);
    return { ok: true };
  }

  _seatBot(room, seatIdx, level = 'normal') {
    const cleanLevel = ['easy', 'normal', 'hard'].includes(level) ? level : 'normal';
    const usedNames = new Set(room.seats.filter(Boolean).map((s) => s.nickname));
    const baseName = BOT_NAMES.find((n) => !usedNames.has(n)) || `雀馆人机${seatIdx + 1}`;

    room.seats[seatIdx] = {
      seat: seatIdx,
      isBot: true,
      botLevel: cleanLevel,
      userId: null,
      username: `bot_${seatIdx}_${cleanLevel}`,
      nickname: `${baseName}`,
      avatarColor: pickAvatarColor(baseName + seatIdx),
      ready: true,
      readyNext: true,
      online: true,
      trustee: true,
      totalScore: 0,
      wins: 0,
    };
  }

  addBot(actor, roomCode, seatIdx = null, level = 'normal') {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主或管理员可以添加人机' };
    }
    if (room.status !== 'waiting') {
      return { ok: false, error: '仅在等待阶段可添加人机' };
    }

    let targetSeat = seatIdx === null || seatIdx === undefined ? room.seats.findIndex((s) => s === null) : Number(seatIdx);
    if (!Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat >= room.seats.length || room.seats[targetSeat] !== null) {
      return { ok: false, error: '该座位不可用' };
    }

    this._seatBot(room, targetSeat, level);
    const bot = room.seats[targetSeat];
    this._addSystemChat(room, `添加了人机 ${bot.nickname}（${BOT_LEVEL_LABELS[bot.botLevel]}）`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true };
  }

  removeBot(actor, roomCode, seatIdx) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主或管理员可以移除人机' };
    }
    if (room.status !== 'waiting') {
      return { ok: false, error: '对局进行中无法移除人机' };
    }
    const idx = Number(seatIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= room.seats.length || !room.seats[idx] || !room.seats[idx].isBot) {
      return { ok: false, error: '该座位不是人机' };
    }

    const name = room.seats[idx].nickname;
    room.seats[idx] = null;
    this._addSystemChat(room, `移除了人机 ${name}`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true };
  }

  fillBots(actor, roomCode, level = 'normal') {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主或管理员可以补齐人机' };
    }
    if (room.status !== 'waiting') {
      return { ok: false, error: '仅在等待阶段可补齐人机' };
    }

    let added = 0;
    for (let s = 0; s < room.seats.length; s += 1) {
      if (!room.seats[s]) {
        this._seatBot(room, s, level);
        added += 1;
      }
    }
    if (added > 0) {
      this._addSystemChat(room, `已一键补齐 ${added} 位人机（${BOT_LEVEL_LABELS[level] || '老手'}）`);
      this._broadcastRoomState(room);
      this._broadcastLobby();
    }
    return { ok: true, added };
  }

  kickSeat(actor, roomCode, seatIdx) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主或管理员可以请离座位' };
    }
    const idx = Number(seatIdx);
    const seat = room.seats[idx];
    if (!seat) return { ok: false, error: '座位为空' };
    if (seat.isBot) return this.removeBot(actor, roomCode, idx);

    if (room.status === 'playing') {
      return { ok: false, error: '对局进行中不可踢出玩家，如需终止请联系管理员解散房间' };
    }
    if (seat.userId === actor.id && actor.role !== 'admin') {
      return { ok: false, error: '不能踢出自己' };
    }

    const kickedUserId = seat.userId;
    const kickedName = seat.nickname;
    room.seats[idx] = null;
    this.userRoomMap.delete(kickedUserId);

    if (room.hostUserId === kickedUserId) {
      const nextHuman = room.seats.find((s) => s && !s.isBot);
      room.hostUserId = nextHuman ? nextHuman.userId : null;
      if (nextHuman) nextHuman.ready = true;
    }

    this._sendToUser(kickedUserId, {
      type: 'KICKED',
      reason: actor.role === 'admin' ? '您已被管理员请出房间' : '您已被房主请出房间',
      rooms: this.getPublicRoomList(),
    });
    this._addSystemChat(room, `${kickedName} 被请出了房间`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true };
  }

  updateRules(actor, roomCode, newRules) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主可以修改房间规则' };
    }
    if (room.status !== 'waiting') {
      return { ok: false, error: '仅在等待阶段可修改规则' };
    }
    const sanitized = sanitizeRules(newRules, room.rules);
    const nextVariant = resolveVariant(sanitized.variant);
    const nextCount = resolveSeatCount(nextVariant, sanitized);
    if (nextCount !== room.seats.length) {
      const humans = room.seats.filter((s) => s && !s.isBot);
      if (humans.length > nextCount) {
        return {
          ok: false,
          error: `当前房内真人玩家（${humans.length}人）超过${nextVariant.name}上限（${nextCount}人），请先调整座位`,
        };
      }
      const nextSeats = Array(nextCount).fill(null);
      const bots = room.seats.filter((s) => s && s.isBot);
      for (const h of humans) {
        if (h.seat < nextCount && !nextSeats[h.seat]) {
          nextSeats[h.seat] = h;
        }
      }
      for (const h of humans) {
        if (!nextSeats.includes(h)) {
          const empty = nextSeats.indexOf(null);
          h.seat = empty;
          nextSeats[empty] = h;
        }
      }
      for (const b of bots) {
        if (b.seat < nextCount && !nextSeats[b.seat]) {
          nextSeats[b.seat] = b;
        } else {
          const empty = nextSeats.indexOf(null);
          if (empty !== -1) {
            b.seat = empty;
            nextSeats[empty] = b;
          }
        }
      }
      room.seats = nextSeats;
      room.dealerSeat = 0;
    }
    room.rules = sanitized;
    this._addSystemChat(room, '房主更新了牌局规则');
    this._broadcastRoomState(room);
    this._broadcastLobby();
    return { ok: true };
  }

  // ---- Match & Round Execution ----
  startMatch(actor, roomCode) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主或管理员可以开始对局' };
    }
    const settings = this.db.getAllSettings();
    if (settings.maintenance_mode && actor.role !== 'admin') {
      return { ok: false, error: '系统维护中，暂不可开局' };
    }
    if (room.status !== 'waiting') {
      return { ok: false, error: '当前房间已开局' };
    }
    if (room.seats.some((s) => s === null)) {
      return { ok: false, error: `需要凑齐 ${room.seats.length} 人（或补齐人机）才能开局` };
    }
    const unready = room.seats.filter(
      (s) => s && !s.isBot && s.userId !== room.hostUserId && !s.ready
    );
    if (unready.length > 0) {
      return { ok: false, error: `还有玩家未准备（${unready.map((u) => u.nickname).join('、')}）` };
    }

    for (const s of room.seats) {
      s.totalScore = 0;
      s.wins = 0;
      s.trustee = s.isBot;
    }
    room.status = 'playing';
    room.currentRound = 1;
    room.dealerSeat = 0;
    room.earlyEnded = false;
    room.completedRounds = 0;
    room.endVote = null;
    room.lastEndVoteRejectedAt = 0;

    const playersMeta = room.seats.map((s) => ({
      seat: s.seat,
      isBot: s.isBot,
      botLevel: s.botLevel,
      userId: s.userId,
      username: s.username,
      nickname: s.nickname,
      totalScore: 0,
      wins: 0,
    }));

    room.matchId = this.db.createMatch({
      roomCode: room.code,
      roomName: room.name,
      rules: room.rules,
      players: playersMeta,
    });

    this._addSystemChat(room, resolveVariant(room.rules.variant).texts?.matchStart || '牌局正式开始！');
    this._startNewRound(room);
    this._broadcastLobby();
    return { ok: true };
  }

  restartMatch(actor, roomCode) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (actor.role !== 'admin' && actor.id !== room.hostUserId) {
      return { ok: false, error: '只有房主可以发起再来一局' };
    }
    if (room.status !== 'finished') {
      return { ok: false, error: '当前整场牌局尚未结束' };
    }
    this._clearEndVote(room);
    room.status = 'waiting';
    room.round = null;
    room.matchId = null;
    room.currentRound = 0;
    room.earlyEnded = false;
    room.completedRounds = 0;
    room.lastEndVoteRejectedAt = 0;
    for (const s of room.seats) {
      if (s) {
        s.totalScore = 0;
        s.wins = 0;
        s.ready = true;
        s.readyNext = false;
      }
    }
    return this.startMatch(actor, roomCode);
  }

  nextRound(actor, roomCode) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (room.status !== 'playing' || !room.round || room.round.phase !== 'FINISHED') {
      return { ok: false, error: '当前不可进入下一局' };
    }
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === actor.id);
    if (!seat && actor.role !== 'admin') {
      return { ok: false, error: '不在该房间中' };
    }
    if (seat) seat.readyNext = true;

    const humans = room.seats.filter((s) => s && !s.isBot);
    if (actor.role === 'admin' || humans.every((h) => h.readyNext)) {
      this._advanceToNextRound(room);
    } else {
      this._broadcastRoomState(room);
    }
    return { ok: true };
  }

  _advanceToNextRound(room) {
    if (room.currentRound >= room.rules.totalRounds) {
      room.status = 'finished';
      this._broadcastRoomState(room);
      this._broadcastLobby();
      return;
    }
    room.currentRound += 1;
    room.dealerSeat = room.round ? room.round.nextDealerSeat : 0;
    this._startNewRound(room);
  }

  _startNewRound(room) {
    this._clearTimers(room);
    room.actionSeq += 1;
    room.roundSettled = false;
    for (const s of room.seats) {
      if (s) s.readyNext = s.isBot;
    }

    const seatCount = room.seats.length;
    room.dealerSeat = ((Number(room.dealerSeat) || 0) % seatCount + seatCount) % seatCount;

    room.round = createRoundForRules(room.rules, {
      dealerSeat: room.dealerSeat,
      roundNumber: room.currentRound,
    });
    room.roundStartedAt = Date.now();

    const variant = resolveVariant(room.rules.variant);
    const roleLbl = variant.texts?.roundStartRole || '庄家';
    this._addSystemChat(
      room,
      `第 ${room.currentRound}/${room.rules.totalRounds} 局开始（${roleLbl}：${room.seats[room.dealerSeat].nickname}）`
    );
    this._scheduleNextActions(room);
    this._broadcastRoomState(room);
  }

  // ---- Player In-Game Actions ----
  handleSwapThree(user, roomCode, tiles) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room || !room.round) return { ok: false, error: '对局未进行' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '未入座' };
    if (typeof room.round.submitSwapThree !== 'function') {
      return { ok: false, error: '当前玩法没有换三张' };
    }

    const res = room.round.submitSwapThree(seat.seat, tiles);
    if (!res.ok) return res;

    this._afterGameMutation(room);
    return { ok: true };
  }

  handleDingQue(user, roomCode, suit) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room || !room.round) return { ok: false, error: '对局未进行' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '未入座' };
    if (typeof room.round.submitDingQue !== 'function') {
      return { ok: false, error: '当前玩法没有定缺' };
    }

    const res = room.round.submitDingQue(seat.seat, suit);
    if (!res.ok) return res;

    this._afterGameMutation(room);
    return { ok: true };
  }

  handleGameAction(user, roomCode, action) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room || !room.round) return { ok: false, error: '对局未进行' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '未入座' };

    const res = room.round.performAction(seat.seat, action);
    if (!res.ok) return res;

    this._afterGameMutation(room);
    return { ok: true };
  }

  handleChat(user, roomCode, text) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '未入座' };

    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) return { ok: false, error: '消息不能为空' };

    const msgObj = {
      id: crypto.randomUUID(),
      seat: seat.seat,
      nickname: seat.nickname,
      text: clean,
      isSystem: false,
      ts: Date.now(),
    };
    room.chatHistory.push(msgObj);
    if (room.chatHistory.length > 50) room.chatHistory.shift();

    for (const s of room.seats) {
      if (s && !s.isBot && s.userId) {
        this._sendToUser(s.userId, { type: 'CHAT_MESSAGE', message: msgObj });
      }
    }
    return { ok: true };
  }

  handleThrowProp(user, roomCode, targetSeat, propId) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    const fromSeatObj = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!fromSeatObj) return { ok: false, error: '未入座' };

    const cleanPropId = String(propId || '').trim();
    if (!VALID_PROP_IDS.has(cleanPropId)) {
      return { ok: false, error: '未知互动道具' };
    }

    const targetIdx = Number(targetSeat);
    if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= room.seats.length || !room.seats[targetIdx]) {
      return { ok: false, error: '目标座位不存在' };
    }
    if (targetIdx === fromSeatObj.seat) {
      return { ok: false, error: '不能对自己使用互动道具' };
    }

    const targetSeatObj = room.seats[targetIdx];
    const event = {
      id: crypto.randomUUID(),
      fromSeat: fromSeatObj.seat,
      fromNickname: fromSeatObj.nickname,
      targetSeat: targetIdx,
      targetNickname: targetSeatObj.nickname,
      propId: cleanPropId,
      ts: Date.now(),
    };

    for (const s of room.seats) {
      if (s && !s.isBot && s.userId) {
        this._sendToUser(s.userId, { type: 'PROP_THROWN', event });
      }
    }
    return { ok: true };
  }

  _afterGameMutation(room) {
    this._clearTimers(room);
    room.actionSeq += 1;

    if (room.round && room.round.phase === 'FINISHED') {
      this._onRoundFinished(room);
      this._broadcastRoomState(room);
      return;
    }

    this._scheduleNextActions(room);
    this._broadcastRoomState(room);
  }

  _onRoundFinished(room) {
    if (room.roundSettled || !room.round || !room.round.settlement) return;
    room.roundSettled = true;
    room.turnDeadlineAt = null;

    const settlement = room.round.settlement;
    const isFinalRound = room.currentRound >= room.rules.totalRounds;
    room.completedRounds = room.currentRound;

    if (isFinalRound) {
      room.status = 'finished';
      this._clearEndVote(room);
    }

    for (let s = 0; s < room.seats.length; s += 1) {
      const seat = room.seats[s];
      const p = settlement.players[s];
      const delta = settlement.deltas[s] || 0;
      if (!seat || !p) continue;

      seat.totalScore += delta;
      if (p.hasWon) seat.wins += 1;
      seat.readyNext = seat.isBot;

      if (!seat.isBot && seat.userId) {
        const updatedUser = this.db.applyUserMatchDelta(seat.userId, {
          chipsDelta: delta,
          roundsDelta: 1,
          winsDelta: p.hasWon ? 1 : 0,
          scoreDelta: delta,
          gamesDelta: isFinalRound ? 1 : 0,
        });
        if (updatedUser) {
          this._sendToUser(seat.userId, {
            type: 'USER_SYNC',
            user: sanitizeUser(updatedUser),
          });
        }
      }
    }

    if (room.matchId) {
      const variant = resolveVariant(room.rules.variant);
      const baseRecord =
        typeof room.round.getRecordSummary === 'function'
          ? room.round.getRecordSummary()
          : { ...settlement };
      this.db.addMatchRound({
        matchId: room.matchId,
        roundNumber: room.currentRound,
        dealerSeat: room.dealerSeat,
        endReason: settlement.endReason,
        summary: {
          ...baseRecord,
          variantId: baseRecord.variantId || variant.id,
          variantName: variant.name,
          category: baseRecord.category || variant.category || 'mahjong',
          dealerSeat: baseRecord.dealerSeat ?? room.dealerSeat,
          durationMs: room.roundStartedAt ? Math.max(0, Date.now() - room.roundStartedAt) : null,
          rulesSnapshot: { ...room.rules },
          nicknames: room.seats.map((s) => (s ? s.nickname : '')),
          seatProfiles: room.seats.map((s) =>
            s
              ? {
                  seat: s.seat,
                  nickname: s.nickname,
                  username: s.username,
                  isBot: Boolean(s.isBot),
                  botLevel: s.botLevel || null,
                }
              : null
          ),
        },
      });

      const playersMeta = room.seats.map((s) => ({
        seat: s.seat,
        isBot: s.isBot,
        botLevel: s.botLevel,
        userId: s.userId,
        username: s.username,
        nickname: s.nickname,
        totalScore: s.totalScore,
        wins: s.wins,
      }));

      if (isFinalRound) {
        this.db.finishMatch(room.matchId, 'finished', room.currentRound, playersMeta);
      } else {
        this.db.updateMatchProgress(room.matchId, room.currentRound, playersMeta);
      }
    }

    this._notifyAdmins('ADMIN_METRICS', { metrics: this.getOnlineMetrics() });
  }

  _clearEndVote(room) {
    if (room?.endVote?.timer) {
      clearTimeout(room.endVote.timer);
      room.endVote.timer = null;
    }
    if (room) room.endVote = null;
  }

  requestEndMatchEarly(user, roomCode) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (room.status !== 'playing') {
      return { ok: false, error: '当前不在对局中' };
    }
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '不在该房间中' };

    if (room.endVote) {
      return this.voteEndMatch(user, roomCode, true);
    }

    const requiredSeats = room.seats
      .filter((s) => s && !s.isBot && (s.online || s.seat === seat.seat))
      .map((s) => s.seat);

    if (requiredSeats.length <= 1) {
      this._finishMatchEarly(room, `${seat.nickname} 提前结束了本场对局`);
      return { ok: true };
    }

    if (Date.now() - (room.lastEndVoteRejectedAt || 0) < 10000) {
      return { ok: false, error: '刚刚有人选择继续对局，请稍后再发起提前结束' };
    }

    const voteObj = {
      initiatorSeat: seat.seat,
      initiatorName: seat.nickname,
      requiredSeats,
      votes: { [seat.seat]: 'agree' },
      expiresAt: Date.now() + 30000,
      timer: null,
    };
    voteObj.timer = setTimeout(() => {
      if (!this.rooms.has(room.code) || room.endVote !== voteObj) return;
      this._clearEndVote(room);
      this._addSystemChat(room, '提前结束投票超时，继续对局');
      this._broadcastRoomState(room);
    }, 30000);

    room.endVote = voteObj;
    this._addSystemChat(room, `${seat.nickname} 发起了提前结束本场对局的申请（需在线玩家一致同意）`);
    this._broadcastRoomState(room);
    return { ok: true };
  }

  voteEndMatch(user, roomCode, agree) {
    const room = this.rooms.get(String(roomCode || ''));
    if (!room) return { ok: false, error: '房间不存在' };
    if (room.status !== 'playing') {
      return { ok: false, error: '当前不在对局中' };
    }
    if (!room.endVote) {
      return { ok: false, error: '当前没有进行中的提前结束投票' };
    }
    const seat = room.seats.find((s) => s && !s.isBot && s.userId === user.id);
    if (!seat) return { ok: false, error: '不在该房间中' };

    if (!agree) {
      this._clearEndVote(room);
      room.lastEndVoteRejectedAt = Date.now();
      this._addSystemChat(room, `${seat.nickname} 选择继续对局，已取消提前结束`);
      this._broadcastRoomState(room);
      return { ok: true };
    }

    room.endVote.votes[seat.seat] = 'agree';
    const pendingSeats = room.endVote.requiredSeats.filter((s) => {
      const st = room.seats[s];
      if (!st || st.isBot) return false;
      if (s !== room.endVote.initiatorSeat && !st.online) return false;
      return room.endVote.votes[s] !== 'agree';
    });

    if (pendingSeats.length === 0) {
      this._finishMatchEarly(room, '全员同意，提前结束本场对局');
    } else {
      this._broadcastRoomState(room);
    }
    return { ok: true };
  }

  _finishMatchEarly(room, reason) {
    this._clearTimers(room);
    this._clearEndVote(room);
    room.actionSeq += 1;

    const completedRounds = room.roundSettled
      ? room.currentRound
      : Math.max(0, room.currentRound - 1);

    if (room.round && room.round.phase !== 'FINISHED') {
      room.round.abortRound('ended_early');
    }

    room.status = 'finished';
    room.earlyEnded = true;
    room.completedRounds = completedRounds;
    room.turnDeadlineAt = null;

    if (completedRounds > 0) {
      for (const seat of room.seats) {
        if (seat && !seat.isBot && seat.userId) {
          const updatedUser = this.db.applyUserMatchDelta(seat.userId, { gamesDelta: 1 });
          if (updatedUser) {
            this._sendToUser(seat.userId, {
              type: 'USER_SYNC',
              user: sanitizeUser(updatedUser),
            });
          }
        }
      }
    }

    if (room.matchId) {
      const playersMeta = room.seats.map((s) =>
        s
          ? {
              seat: s.seat,
              isBot: s.isBot,
              botLevel: s.botLevel,
              userId: s.userId,
              username: s.username,
              nickname: s.nickname,
              totalScore: s.totalScore,
              wins: s.wins,
            }
          : null
      );
      this.db.finishMatch(room.matchId, 'ended_early', completedRounds, playersMeta);
    }

    this._addSystemChat(room, `${reason}（已完成 ${completedRounds}/${room.rules.totalRounds} 局）`);
    this._broadcastRoomState(room);
    this._broadcastLobby();
    this._notifyAdmins('ADMIN_METRICS', { metrics: this.getOnlineMetrics() });
  }

  // ---- Bot & Timeout Scheduling ----
  _clearTimers(room) {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    room.turnDeadlineAt = null;
  }

  _getPendingSeats(room) {
    const r = room.round;
    if (!r || r.phase === 'FINISHED') return [];
    return r.getPendingSeats();
  }

  _scheduleNextActions(room) {
    const r = room.round;
    if (!r || r.phase === 'FINISHED') return;

    const pending = this._getPendingSeats(room);
    if (pending.length === 0) return;

    const seq = room.actionSeq;
    const autoSeats = pending.filter((s) => {
      const seat = room.seats[s];
      return seat && (seat.isBot || seat.trustee);
    });

    if (autoSeats.length > 0) {
      const settings = this.db.getAllSettings();
      const delayMs = Math.max(20, Math.min(3000, Number(settings.bot_delay_ms ?? 700)));

      room.botTimer = setTimeout(() => {
        if (!this.rooms.has(room.code) || room.actionSeq !== seq) return;
        this._executeAutoStep(room, autoSeats);
      }, delayMs);
      room.botTimer.unref?.();
    }

    const humanPending = pending.filter((s) => {
      const seat = room.seats[s];
      return seat && !seat.isBot && !seat.trustee;
    });

    const timeoutSec = Number(room.rules.turnTimeoutSec || 0);
    if (humanPending.length > 0 && timeoutSec > 0) {
      room.turnDeadlineAt = Date.now() + timeoutSec * 1000;
      room.timer = setTimeout(() => {
        if (!this.rooms.has(room.code) || room.actionSeq !== seq) return;
        this._executeAutoStep(room, humanPending);
      }, timeoutSec * 1000);
      room.timer.unref?.();
    }
  }

  _executeAutoStep(room, targetSeats) {
    const r = room.round;
    if (!r || r.phase === 'FINISHED') return;

    const variant = resolveVariant(room.rules.variant);
    const levelOf = (s) => room.seats[s]?.botLevel || 'normal';
    const mutated = variant.runAutoStep(r, targetSeats, levelOf);

    if (mutated) {
      this._afterGameMutation(room);
    }
  }

  // ---- Admin Actions ----
  adminDissolveRoom(code, reason = '管理员强制解散了房间') {
    const room = this.rooms.get(String(code || '').trim());
    if (!room) return { ok: false, error: '房间不存在' };
    this._dissolveRoomInternal(room, reason);
    return { ok: true };
  }

  _dissolveRoomInternal(room, reason) {
    this._clearTimers(room);
    this._clearEndVote(room);
    room.actionSeq += 1;

    if (room.matchId && room.status === 'playing') {
      const playersMeta = room.seats.map((s) =>
        s
          ? {
              seat: s.seat,
              isBot: s.isBot,
              userId: s.userId,
              nickname: s.nickname,
              totalScore: s.totalScore,
              wins: s.wins,
            }
          : null
      );
      this.db.finishMatch(room.matchId, 'dissolved', room.currentRound, playersMeta);
    }

    this.rooms.delete(room.code);

    for (const s of room.seats) {
      if (s && !s.isBot && s.userId) {
        this.userRoomMap.delete(s.userId);
        this._sendToUser(s.userId, {
          type: 'ROOM_DISSOLVED',
          reason,
          rooms: this.getPublicRoomList(),
        });
      }
    }
    this._broadcastLobby();
  }

  adminSendRoomNotice(code, message) {
    const room = this.rooms.get(String(code || '').trim());
    if (!room) return { ok: false, error: '房间不存在' };
    const clean = String(message || '').trim().slice(0, 200);
    if (!clean) return { ok: false, error: '通知内容不能为空' };

    this._addSystemChat(room, `[管理员公告] ${clean}`);
    for (const s of room.seats) {
      if (s && !s.isBot && s.userId) {
        this._sendToUser(s.userId, { type: 'SYSTEM_NOTICE', text: clean });
      }
    }
    this._broadcastRoomState(room);
    return { ok: true };
  }

  adminKickUser(userId, reason = '账号已被封禁') {
    const set = this.userSockets.get(userId);
    if (set) {
      for (const client of [...set]) {
        client.sendJson({ type: 'BANNED', error: reason, reason });
        client.close(4003, 'Banned');
      }
    }

    const code = this.userRoomMap.get(userId);
    if (code && this.rooms.has(code)) {
      const room = this.rooms.get(code);
      const idx = room.seats.findIndex((s) => s && !s.isBot && s.userId === userId);
      if (idx !== -1) {
        if (room.status === 'waiting' || room.status === 'finished') {
          this.leaveRoom({ id: userId }, code);
        } else {
          room.seats[idx].online = false;
          room.seats[idx].trustee = true;
          this._addSystemChat(room, `${room.seats[idx].nickname} 已被封禁下线，转为系统托管`);
          this._clearTimers(room);
          room.actionSeq += 1;
          this._scheduleNextActions(room);
          this._broadcastRoomState(room);
        }
      }
    }
  }

  close() {
    for (const room of this.rooms.values()) {
      this._clearTimers(room);
      this._clearEndVote(room);
    }
    this.rooms.clear();
  }
}
