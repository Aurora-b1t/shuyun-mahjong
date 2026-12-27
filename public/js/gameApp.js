import { renderTileSvg, renderTileBackSvg, preloadTileAssets, SUIT_NAMES, tileLabel } from './tilesSvg.js';
import { renderCardHtml } from './cardsAssets.js';
import { getCustomTableRenderer } from './tableRenderers/index.js';
import {
  DEFAULT_VARIANT_ID,
  getVariantList,
  getVariantMeta,
  variantDisplayName,
  formatRulesSummary as formatVariantRulesSummary,
  renderRuleFields,
  readRuleFields,
} from './variants.js';
import { SoundFX } from './sound.js';
import { GameWsClient } from './wsClient.js';
import { PROP_CATALOG, preloadPropAssets, PropStage } from './propsFx.js';
import {
  isNativeApp,
  apiUrl,
  getDefaultServerOrigin,
  getServerOrigin,
  setServerOriginOverride,
} from './runtimeConfig.js';
import {
  initNativeApp,
  hideSplash,
  exitApp,
  setKeepAwake,
  hapticImpact,
  hapticNotification,
  nativeHttpFetch,
} from './nativeBridge.js';

const TOKEN_KEY = 'mj_player_token';
const isCompactTouch = () =>
  isNativeApp() || (typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)')?.matches));
const BOT_LEVEL_LABELS = { easy: '萌新', normal: '老手', hard: '雀神' };
const QUICK_PHRASES = [
  '巴适得板！',
  '快点嘛莫摸了！',
  '莫点炮哈！',
  '血战到底！',
  '这把稳起！',
  '好牌好牌！',
  '谢谢老板！',
  '哈哈哈哈！',
];

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: null,
  publicConfig: null,
  ws: null,
  rooms: [],
  room: null,
  authMode: 'login', // 'login' | 'register'
  selectedTileIdx: null,
  swapSelectedIndices: [],
  ruleModalMode: 'create', // 'create' | 'edit'
  ruleModalBaseRules: null,
  lastEventTs: 0,
  lastTurnSeat: null,
  lastPhase: null,
  countdownTimer: null,
  serverClockOffsetMs: 0,
  lastCountdownDeadlineAt: null,
  chatOpen: false,
  lastSwapBannerRound: 0,
  unreadChatCount: 0,
  bubbleTimers: new Map(),
  pendingDrawAnim: false,
  lastAnimatedDiscardKey: '',
  lastUrgentTickSec: null,
  lastActionSummary: '',
  endConfirmOpen: false,
  endVoteTimer: null,
  currentScreen: 'auth',
  lastBackPressAt: 0,
  hadActionPrompt: false,
  propPickerOpen: false,
  propTargetSeat: null,
  propBurstCount: 1,
  propStage: null,
  propBurstTimers: new Set(),
  propHoldDelayTimer: null,
  propHoldRepeatTimer: null,
  propLastTargetKey: '',
  openSkillInstanceId: null,
  skillTargetSeat: null,
  skillGiveTile: null,
  lastPrivateSkillNoteSeq: 0,
  activeQuickPhraseKey: '',
};

const $ = (id) => document.getElementById(id);

function getActiveRenderer(room = state.room) {
  if (!room) return null;
  const meta = getVariantMeta(state.publicConfig, room.rules?.variant);
  return getCustomTableRenderer(room, meta);
}

function createRendererCtx() {
  return {
    getRoom: () => state.room,
    getLastEventTs: () => state.lastEventTs,
    setLastEventTs: (ts) => {
      state.lastEventTs = ts;
    },
    showCallout,
    showToast,
    spawnScorePop,
    sendGameAction: (action) => {
      state.ws?.send({ type: 'GAME_ACTION', action });
    },
  };
}

function renderQuickPhrasesForRoom(room) {
  const renderer = getActiveRenderer(room);
  const key = renderer?.id || 'mahjong';
  if (state.activeQuickPhraseKey === key) return;
  state.activeQuickPhraseKey = key;
  const phrases = renderer?.quickPhrases || QUICK_PHRASES;
  const container = $('quick-phrases');
  if (!container) return;
  container.innerHTML = phrases
    .map((p) => `<button type="button" class="quick-phrase-btn" data-phrase="${escapeHtml(p)}">${escapeHtml(p)}</button>`)
    .join('');
  container.querySelectorAll('[data-phrase]').forEach((b) => {
    b.addEventListener('click', () => {
      state.ws?.send({ type: 'CHAT', text: b.dataset.phrase });
    });
  });
}

function visualPosForSeat(seat, mySeat) {
  const renderer = getActiveRenderer();
  if (renderer && typeof renderer.visualPosForSeat === 'function') {
    return renderer.visualPosForSeat(seat, mySeat, state.room?.seats?.length);
  }
  const n = state.room?.seats?.length || 4;
  if (n === 3) return ['bottom', 'right', 'left'][(((seat - mySeat) % 3) + 3) % 3];
  if (n === 2) return ['bottom', 'top'][(((seat - mySeat) % 2) + 2) % 2];
  return ['bottom', 'right', 'top', 'left'][(((seat - mySeat) % 4) + 4) % 4];
}

function showToast(msg, isError = false) {
  const box = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function showCallout(text, variant = 'hu', durationMs = 1500) {
  const el = $('callout-overlay');
  el.textContent = text;
  el.className = `callout-overlay callout-${variant}`;
  clearTimeout(showCallout._timer);
  showCallout._timer = setTimeout(() => el.classList.add('hidden'), durationMs);
}

function updateAnnouncement(text, maintenanceMode) {
  const bar = $('announcement-bar');
  const parts = [];
  if (maintenanceMode) parts.push('⚠️ 系统维护模式已开启，暂不可创建或开启新对局');
  if (text) parts.push(`📢 ${text}`);
  if (parts.length > 0) {
    bar.textContent = parts.join('  |  ');
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}

async function apiFetch(url, options = {}) {
  const { timeoutMs, ...fetchOpts } = options;
  const headers = { ...(fetchOpts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (fetchOpts.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (timeoutMs > 0 && !fetchOpts.signal && typeof AbortSignal?.timeout === 'function') {
    fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  }
  const fullUrl = apiUrl(url);
  let responseReceived = false;
  try {
    const res = await fetch(fullUrl, { ...fetchOpts, headers });
    responseReceived = true;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  } catch (err) {
    if (!responseReceived && isNativeApp()) {
      const nativeRes = await nativeHttpFetch(fullUrl, { ...fetchOpts, headers, timeoutMs });
      if (!nativeRes.ok) {
        throw new Error(nativeRes.data?.error || `请求失败 (${nativeRes.status})`);
      }
      return nativeRes.data || {};
    }
    throw err;
  }
}

function setScreen(name) {
  state.currentScreen = name;
  $('auth-screen').classList.toggle('hidden', name !== 'auth');
  $('lobby-screen').classList.toggle('hidden', name !== 'lobby');
  $('waiting-screen').classList.toggle('hidden', name !== 'waiting');
  $('table-screen').classList.toggle('hidden', name !== 'table');
  setKeepAwake(name === 'table');
}

function formatRulesSummary(rules = {}) {
  return formatVariantRulesSummary(state.publicConfig, rules, { withVariant: true });
}

/** 只含玩法专属规则的前几项（大厅卡片、桌面 HUD 用） */
function variantRulePieces(rules = {}, limit = 3) {
  const variant = getVariantMeta(state.publicConfig, rules.variant);
  const keys = (variant.ruleFields || []).slice(0, limit).map((f) => f.key);
  if (keys.length === 0) return [];
  return formatVariantRulesSummary(state.publicConfig, rules, { fields: keys }).split(' · ');
}

// ---- Auth & Boot ----
function renderHeroTiles() {
  const tiles = ['W1', 'B8']
    .map((c) => `<div class="mj-tile mini-tile">${renderTileSvg(c)}</div>`)
    .join('');
  const cards = ['RJ', 'SA']
    .map((c) => renderCardHtml(c, { size: 'mini' }))
    .join('');
  $('hero-tiles').innerHTML = `${tiles}${cards}`;
}

function renderAuthScreen() {
  const cfg = state.publicConfig || {};
  $('guest-box').classList.toggle('hidden', cfg.allow_guest === false);
  $('tab-register').classList.toggle('hidden', cfg.allow_register === false);
  if (cfg.allow_register === false && state.authMode === 'register') {
    setAuthMode('login');
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('reg-nick-field').classList.toggle('hidden', mode !== 'register');
  $('btn-auth-submit').textContent = mode === 'register' ? '注册并进入茶馆' : '登录进入茶馆';
}

function finishAuth(user, token) {
  state.user = user;
  state.token = token;
  localStorage.setItem(TOKEN_KEY, token);
  connectWebSocket();
}

function connectWebSocket() {
  if (state.ws) state.ws.close();
  const ws = new GameWsClient({ token: state.token });
  state.ws = ws;

  ws.on('AUTH_OK', (msg) => {
    state.user = msg.user;
    updateAnnouncement(msg.announcement, msg.maintenanceMode);
    if (msg.room) {
      if (typeof msg.room?.serverNow === 'number') {
        state.serverClockOffsetMs = msg.room.serverNow - Date.now();
      }
      if (msg.room.game) {
        const evs = msg.room.game.events || [];
        state.lastEventTs = evs.reduce((max, ev) => Math.max(max, ev?.ts || 0), 0);
        state.lastPhase = msg.room.game.phase;
        state.lastTurnSeat = msg.room.game.currentTurnSeat;
        state.lastPrivateSkillNoteSeq = msg.room.game.skillState?.myPrivateNote?.seq || 0;
      }
      state.room = msg.room;
      renderCurrentRoom();
    } else {
      state.rooms = msg.rooms || [];
      renderLobby();
    }
  });

  ws.on('AUTH_ERROR', (msg) => {
    showToast(msg.error || '请重新登录', true);
    logoutLocal();
  });

  ws.on('BANNED', (msg) => {
    showToast(msg.error || '账号已被封禁', true);
    logoutLocal();
  });

  ws.on('USER_SYNC', (msg) => {
    state.user = msg.user;
    if (!state.room) renderLobbyProfile();
  });

  ws.on('GLOBAL_SETTINGS', (msg) => {
    updateAnnouncement(msg.announcement, msg.maintenanceMode);
  });

  ws.on('SYSTEM_BROADCAST', (msg) => {
    showToast(`📢 管理员广播：${msg.message}`);
    if (msg.announcement !== undefined) {
      updateAnnouncement(msg.announcement, state.publicConfig?.maintenance_mode);
    }
  });

  ws.on('SYSTEM_NOTICE', (msg) => {
    showToast(`📢 房内公告：${msg.text}`);
  });

  ws.on('LOBBY_ROOMS', (msg) => {
    state.rooms = msg.rooms || [];
    if (!state.room) renderRoomList();
  });

  ws.on('ROOM_STATE', (msg) => {
    const prevRoom = state.room;
    if (typeof msg.room?.serverNow === 'number') {
      state.serverClockOffsetMs = msg.room.serverNow - Date.now();
    }
    state.room = msg.room;
    handleSoundAndCalloutEvents(prevRoom, msg.room);
    renderCurrentRoom();
  });

  ws.on('LEFT_ROOM', (msg) => {
    state.room = null;
    state.rooms = msg.rooms || [];
    $('settlement-modal').classList.add('hidden');
    clearInterval(state.countdownTimer);
    clearTableOverlays();
    renderLobby();
  });

  ws.on('KICKED', (msg) => {
    state.room = null;
    state.rooms = msg.rooms || [];
    $('settlement-modal').classList.add('hidden');
    clearInterval(state.countdownTimer);
    clearTableOverlays();
    showToast(msg.reason || '您已被请出房间', true);
    renderLobby();
  });

  ws.on('ROOM_DISSOLVED', (msg) => {
    state.room = null;
    state.rooms = msg.rooms || [];
    $('settlement-modal').classList.add('hidden');
    clearInterval(state.countdownTimer);
    clearTableOverlays();
    showToast(msg.reason || '房间已解散', true);
    renderLobby();
  });

  ws.on('CHAT_MESSAGE', (msg) => {
    if (!state.room) return;
    state.room.chatHistory = [...(state.room.chatHistory || []), msg.message].slice(-50);
    renderChatLogs();
    if (state.room.status !== 'waiting') {
      SoundFX.playChat();
      if (!msg.message.isSystem && typeof msg.message.seat === 'number' && msg.message.seat >= 0 && msg.message.seat < (state.room.seats?.length || 4)) {
        showSeatChatBubble(msg.message);
      }
      pushLiveChatFeed(msg.message);
      if (!state.chatOpen && !msg.message.isSystem) {
        state.unreadChatCount += 1;
        updateChatUnreadBadge();
      }
    }
  });

  ws.on('ACTION_ERROR', (msg) => {
    SoundFX.playError();
    showToast(msg.error || '操作失败', true);
  });

  ws.on('PROP_THROWN', (msg) => {
    if (!state.room || !msg.event) return;
    if (state.currentScreen === 'table' && state.propStage) {
      state.propStage.launch(msg.event, state.room.mySeat);
    } else {
      SoundFX.playPropImpact(msg.event.propId);
    }
  });

  ws.connect(state.token);
}

function logoutLocal() {
  if (state.ws) {
    state.ws.close();
    state.ws = null;
  }
  clearInterval(state.countdownTimer);
  clearTableOverlays();
  localStorage.removeItem(TOKEN_KEY);
  state.token = '';
  state.user = null;
  state.room = null;
  setScreen('auth');
}

// ---- Lobby Rendering ----
function renderLobbyProfile() {
  const u = state.user;
  if (!u) return;
  $('lobby-avatar').textContent = u.nickname.slice(0, 1);
  $('lobby-avatar').style.background = u.avatarColor;
  $('lobby-nickname').textContent = `${u.nickname}${u.isGuest ? ' (游客)' : ''}`;
  $('lobby-username').textContent = `@${u.username}`;
  $('stat-chips').textContent = u.chips;
  $('stat-wins').textContent = `${u.wins}/${u.roundsPlayed}`;
  $('stat-score').textContent = u.totalScore >= 0 ? `+${u.totalScore}` : String(u.totalScore);
  $('lobby-admin-link').classList.toggle('hidden', u.role !== 'admin');
}

function renderRoomList() {
  const container = $('room-list');
  if (!state.rooms || state.rooms.length === 0) {
    container.innerHTML = `<div style="grid-column:1/-1; text-align:center; color:var(--text-muted); padding:32px 12px;">
      暂无活跃牌桌，点击左侧「创建新牌桌」开启一局吧！
    </div>`;
    return;
  }

  container.innerHTML = state.rooms
    .map((r) => {
      const statusBadge =
        r.status === 'waiting'
          ? '<span class="badge badge-green">等待中</span>'
          : r.status === 'playing'
            ? `<span class="badge badge-gold">对局中 ${r.currentRound}/${r.totalRounds}</span>`
            : '<span class="badge">已结束</span>';
      const maxPlayers = r.maxPlayers || getVariantMeta(state.publicConfig, r.rules?.variant)?.playerCount || 4;
      const canJoin = r.status === 'waiting' && r.playerCount < maxPlayers;
      return `
        <div class="room-card">
          <div class="room-card-head">
            <div>
              <div class="room-card-title">${escapeHtml(r.name)}</div>
              <div style="font-size:12px; color:var(--gold-soft); margin-top:2px;">房号：${r.code} · 房主：${escapeHtml(r.hostNickname)}</div>
            </div>
            ${statusBadge}
          </div>
          <div class="room-card-meta">
            <span>人数：${r.playerCount}/${maxPlayers}（人机 ${r.botCount}）</span>
            <span class="badge badge-gold">${escapeHtml(variantDisplayName(state.publicConfig, r.rules?.variant))}</span>
            ${variantRulePieces(r.rules).map((t) => `<span>${escapeHtml(t)}</span>`).join('')}
          </div>
          <div style="display:flex; justify-content:flex-end;">
            <button class="btn btn-sm ${canJoin ? 'btn-primary' : ''}" data-join-code="${r.code}" ${canJoin ? '' : 'disabled'}>
              ${canJoin ? '加入牌桌' : r.status === 'waiting' ? '已满员' : '对局中'}
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-join-code]').forEach((btn) => {
    btn.addEventListener('click', () => {
      SoundFX.playClick();
      state.ws.send({ type: 'JOIN_ROOM', roomCode: btn.dataset.joinCode });
    });
  });
}

function renderLobby() {
  setScreen('lobby');
  renderLobbyProfile();
  renderRoomList();
}

// ---- Waiting Room ----
function renderCurrentRoom() {
  const r = state.room;
  if (!r) return;
  if (r.status === 'waiting') {
    renderWaitingRoom(r);
  } else {
    renderLiveTable(r);
  }
}

function renderWaitingRoom(r) {
  setScreen('waiting');
  $('settlement-modal').classList.add('hidden');
  clearInterval(state.countdownTimer);
  clearTableOverlays();
  getActiveRenderer(r)?.preloadAssets?.();

  const isHost = state.user && r.hostUserId === state.user.id;
  $('wait-room-title').textContent = r.name;
  $('wait-room-code-badge').textContent = `房号 ${r.code}`;
  $('wait-rules-summary').textContent = formatRulesSummary(r.rules);
  $('btn-edit-rules').classList.toggle('hidden', !isHost);
  $('wait-bot-fill-wrap').classList.toggle('hidden', !isHost);

  const mySeatObj = r.seats[r.mySeat];
  $('btn-wait-ready').classList.toggle('hidden', isHost || !mySeatObj);
  if (mySeatObj) {
    $('btn-wait-ready').textContent = mySeatObj.ready ? '取消准备' : '点击准备';
    $('btn-wait-ready').className = `btn ${mySeatObj.ready ? '' : 'btn-primary'}`;
  }

  const allOccupied = r.seats.every(Boolean);
  const allReady = r.seats.every((s) => s && (s.isBot || s.userId === r.hostUserId || s.ready));
  $('btn-start-match').classList.toggle('hidden', !isHost);
  $('btn-start-match').disabled = !(allOccupied && allReady);
  {
    const v = getVariantMeta(state.publicConfig, r.rules?.variant);
    $('btn-start-match').textContent = `开始${v.name || v.subtitle || '对局'}`;
  }

  const seatCount = r.seats.length;
  $('wait-seats-grid').className = [2, 3, 5, 6].includes(seatCount)
    ? `seat-grid seat-grid-${seatCount}`
    : 'seat-grid';
  $('wait-seats-grid').innerHTML = r.seats
    .map((s, idx) => {
      if (!s) {
        return `
          <div class="wait-seat-card empty">
            <div style="font-size:13px; color:var(--text-muted);">座位 ${idx + 1} · 空位等待中</div>
            ${
              isHost
                ? `<div class="bot-btn-row">
                    <button class="btn btn-sm" data-add-bot="${idx}" data-level="easy">+ 萌新人机</button>
                    <button class="btn btn-sm btn-primary" data-add-bot="${idx}" data-level="normal">+ 老手人机</button>
                    <button class="btn btn-sm btn-gold" data-add-bot="${idx}" data-level="hard">+ 雀神人机</button>
                  </div>`
                : '<div style="font-size:12px; color:var(--text-muted);">等待房主添加人机或好友加入</div>'
            }
          </div>
        `;
      }

      const isSeatHost = !s.isBot && s.userId === r.hostUserId;
      const roleTag = s.isBot
        ? `<span class="badge badge-gold">人机·${BOT_LEVEL_LABELS[s.botLevel] || '老手'}</span>`
        : isSeatHost
          ? '<span class="badge badge-red">房主</span>'
          : '<span class="badge">玩家</span>';

      const readyTag = s.ready
        ? '<span class="badge badge-green">已准备</span>'
        : '<span class="badge">未准备</span>';

      let hostActions = '';
      if (isHost && s.isBot) {
        hostActions = `<button class="btn btn-sm btn-danger" data-remove-bot="${idx}">移除人机</button>`;
      } else if (isHost && !s.isBot && s.userId !== state.user.id) {
        hostActions = `<button class="btn btn-sm btn-danger" data-kick-seat="${idx}">请出</button>`;
      }

      return `
        <div class="wait-seat-card occupied">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <div class="avatar" style="background:${s.avatarColor}">${escapeHtml(s.nickname.slice(0, 1))}</div>
              <div>
                <div style="font-weight:800; font-size:15px;">${escapeHtml(s.nickname)}</div>
                <div style="font-size:11px; color:var(--text-muted);">座位 ${idx + 1} ${!s.isBot && !s.online ? '(离线)' : ''}</div>
              </div>
            </div>
            ${readyTag}
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <div>${roleTag}</div>
            <div>${hostActions}</div>
          </div>
        </div>
      `;
    })
    .join('');

  $('wait-seats-grid').querySelectorAll('[data-add-bot]').forEach((b) => {
    b.addEventListener('click', () => {
      SoundFX.playClick();
      state.ws.send({ type: 'ADD_BOT', seat: Number(b.dataset.addBot), level: b.dataset.level });
    });
  });
  $('wait-seats-grid').querySelectorAll('[data-remove-bot]').forEach((b) => {
    b.addEventListener('click', () => {
      SoundFX.playClick();
      state.ws.send({ type: 'REMOVE_BOT', seat: Number(b.dataset.removeBot) });
    });
  });
  $('wait-seats-grid').querySelectorAll('[data-kick-seat]').forEach((b) => {
    b.addEventListener('click', () => {
      state.ws.send({ type: 'KICK_SEAT', seat: Number(b.dataset.kickSeat) });
    });
  });

  renderChatLogs();
}

// ---- Sound, Voice & Callout Effects ----
function handleSoundAndCalloutEvents(prevRoom, nextRoom) {
  const g = nextRoom?.game;
  if (!g) return;

  const customRenderer = getActiveRenderer(nextRoom);
  if (customRenderer) {
    customRenderer.onRoomState(prevRoom, nextRoom, createRendererCtx());
    return;
  }

  const roundChanged =
    !prevRoom?.game ||
    prevRoom.currentRound !== nextRoom.currentRound ||
    (prevRoom.status === 'finished' && nextRoom.status === 'playing');
  if (roundChanged) {
    state.lastActionSummary = '';
    state.lastAnimatedDiscardKey = '';
    state.lastSwapBannerRound = 0;
    state.pendingDrawAnim = false;
    state.openSkillInstanceId = null;
    state.skillTargetSeat = null;
    state.skillGiveTile = null;
    state.lastPrivateSkillNoteSeq = 0;
    SoundFX.playShuffle();
  }

  const events = g.events || [];
  let maxTs = state.lastEventTs;
  for (const ev of events) {
    if (ev.ts <= state.lastEventTs) continue;
    if (ev.ts > maxTs) maxTs = ev.ts;
    const seatName = nextRoom.seats[ev.seat]?.nickname || '';

    if (ev.type === 'SWAP_DONE') {
      SoundFX.playShuffle();
    } else if (ev.type === 'GUAI_RULE') {
      SoundFX.speak(`本局怪规则，${ev.name}`, { priority: true });
      state.lastActionSummary = `${ev.icon} 怪规则：${ev.name}`;
      showCallout(`${ev.icon} 本局怪规则：${ev.name}`, 'guai', 2600);
    } else if (ev.type === 'SKILL_CAST') {
      const targetName =
        typeof ev.targetSeat === 'number' && ev.targetSeat >= 0 && ev.targetSeat <= 3
          ? nextRoom.seats[ev.targetSeat]?.nickname || ''
          : '';
      SoundFX.playSkillCast();
      SoundFX.speak(ev.reflected ? `${ev.name}被弹回` : `${seatName}发动${ev.name}`, { priority: true });
      state.lastActionSummary = `${ev.icon} ${ev.name}${targetName ? ` → ${targetName}` : ''}`;
      const calloutText = ev.reflected
        ? `${ev.icon} ${ev.name} 反弹！`
        : `${ev.icon} ${seatName} · ${ev.name}${targetName ? ` → ${targetName}` : ''}`;
      showCallout(calloutText, ev.reflected ? 'reflect' : 'skill', 2300);
      if (typeof ev.targetSeat === 'number' && ev.targetSeat >= 0 && ev.targetSeat <= 3) {
        triggerSeatHitShake(ev.targetSeat, ev.reflected ? 'seat-hit-boom' : 'seat-hit-shake');
      }
      if (ev.targetSeat === nextRoom.mySeat) {
        hapticNotification('WARNING');
      }
    } else if (ev.type === 'SKILL_REFLECT') {
      SoundFX.playSkillReflect();
      SoundFX.speak('反弹符触发', { priority: true });
      showCallout(`🪞 ${seatName} 反弹符触发！`, 'reflect', 2200);
      if (typeof ev.targetSeat === 'number' && ev.targetSeat >= 0 && ev.targetSeat <= 3) {
        triggerSeatHitShake(ev.targetSeat, 'seat-hit-boom');
      }
      if (ev.seat === nextRoom.mySeat || ev.targetSeat === nextRoom.mySeat) {
        hapticImpact('HEAVY');
      }
    } else if (ev.type === 'SKILL_TRIGGER') {
      SoundFX.playSkillCast();
      state.lastActionSummary = `${ev.icon} ${ev.name}发作`;
      showCallout(`${ev.icon} ${seatName} · ${ev.name}发作！`, 'skill', 2100);
      triggerSeatHitShake(ev.seat, 'seat-hit-shake');
      if (ev.seat === nextRoom.mySeat) {
        hapticNotification('WARNING');
      }
    } else if (ev.type === 'DISCARD') {
      SoundFX.playDiscard();
      state.lastActionSummary = `${seatName} · ${tileLabel(ev.tile)}`;
      SoundFX.speak(tileLabel(ev.tile), { priority: false });
    } else if (ev.type === 'DRAW' && ev.seat === nextRoom.mySeat) {
      SoundFX.playDraw();
      state.pendingDrawAnim = true;
    } else if (ev.type === 'PENG') {
      SoundFX.playPeng();
      SoundFX.speak('碰', { priority: true });
      state.lastActionSummary = `${seatName} · 碰 ${tileLabel(ev.tile)}`;
      showCallout(`${seatName} · 碰！`, 'peng');
    } else if (ev.type === 'CHI') {
      SoundFX.playPeng();
      SoundFX.speak('吃', { priority: true });
      state.lastActionSummary = `${seatName} · 吃 ${tileLabel(ev.tile)}`;
      showCallout(`${seatName} · 吃！`, 'peng');
    } else if (ev.type === 'GANG') {
      SoundFX.playGang();
      const specialSpeak = {
        HONGZHONG_GANG: '红中杠',
        PIZI_GANG: '皮子杠',
        LAIZI_GANG: '赖子杠',
      };
      const isSichuan =
        !g.variantId || g.variantId === 'sichuan' || g.variantId === 'guai' || g.variantId === 'skill';
      const speakWord = specialSpeak[ev.gangType] || (ev.gangType === 'AN_GANG' ? '暗杠' : '杠');
      const label = specialSpeak[ev.gangType]
        ? `${specialSpeak[ev.gangType]}！`
        : isSichuan
          ? ev.gangType === 'AN_GANG' ? '下雨！' : '刮风！'
          : ev.gangType === 'AN_GANG' ? '暗杠！' : '杠！';
      SoundFX.speak(speakWord, { priority: true });
      state.lastActionSummary = `${seatName} · ${speakWord} ${tileLabel(ev.tile)}`;
      showCallout(`${seatName} · ${label}`, 'gang');
    } else if (ev.type === 'HUJIAO_ZHUANYI') {
      SoundFX.speak('呼叫转移', { priority: true });
      showCallout(`呼叫转移 +${ev.amount}！`, 'transfer');
    } else if (ev.type === 'HU') {
      SoundFX.playHu();
      SoundFX.speak(ev.isZimo ? '自摸胡' : ev.isQiangGang ? '抢杠胡' : '胡了', { priority: true });
      const tag = ev.isJinDing
        ? '金顶胡！'
        : ev.isQiangGang
          ? '抢杠胡！'
          : ev.isMultiHu
            ? '一炮多响！'
            : ev.isZimo
              ? '自摸胡！'
              : '胡牌！';
      state.lastActionSummary = `${seatName} · ${tag}`;
      showCallout(`${seatName} · ${tag}`, 'hu');
    }
  }
  state.lastEventTs = maxTs;

  const privNote = g.skillState?.myPrivateNote;
  if (privNote && privNote.seq > state.lastPrivateSkillNoteSeq) {
    state.lastPrivateSkillNoteSeq = privNote.seq;
    showToast(privNote.text);
  }

  // Score delta popups on live balance changes
  if (prevRoom?.game && nextRoom?.game && prevRoom.currentRound === nextRoom.currentRound) {
    for (let s = 0; s < 4; s += 1) {
      const diff = (nextRoom.game.roundDeltas?.[s] || 0) - (prevRoom.game.roundDeltas?.[s] || 0);
      if (diff !== 0) {
        spawnScorePop(visualPosForSeat(s, nextRoom.mySeat), diff);
      }
    }
  }

  if (
    g.phase === 'PLAYING' &&
    g.currentTurnSeat === nextRoom.mySeat &&
    (state.lastTurnSeat !== nextRoom.mySeat || state.lastPhase !== 'PLAYING') &&
    (g.subPhase === 'TURN_ACTION' || g.subPhase === 'DISCARD_ONLY')
  ) {
    SoundFX.playTurn();
    hapticImpact('MEDIUM');
  }

  // Clear stale selection if hand changed or phase changed
  if (state.lastPhase !== g.phase || prevRoom?.currentRound !== nextRoom.currentRound) {
    state.selectedTileIdx = null;
    state.swapSelectedIndices = [];
  }
  state.lastTurnSeat = g.currentTurnSeat;
  state.lastPhase = g.phase;
}

// ---- Live Table Rendering ----
const BONUS_GANG_SHORT = {
  HONGZHONG_GANG: '中',
  PIZI_GANG: '皮',
  LAIZI_GANG: '赖',
};

function renderMeldsHtml(melds = [], bonusGangs = [], gameCtx = null) {
  const hasMelds = melds && melds.length > 0;
  const hasBonus = bonusGangs && bonusGangs.length > 0;
  if (!hasMelds && !hasBonus) return '';
  const laiziTile = gameCtx?.laiziTile || null;
  const tileExtraCls = (code) => (laiziTile && code === laiziTile ? 'laizi-tile' : '');

  const meldsHtml = (melds || [])
    .map((m) => {
      if (m.type === 'AN_GANG') {
        return `<div class="meld-group">
          <div class="mj-tile mini-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile mini-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile mini-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile mini-tile ${tileExtraCls(m.tile)}" data-tile="${m.tile}">${renderTileSvg(m.tile)}</div>
        </div>`;
      }
      if (m.type === 'CHI') {
        const tiles = Array.isArray(m.tiles) && m.tiles.length ? m.tiles : [m.tile];
        return `<div class="meld-group">
          ${tiles.map((t) => `<div class="mj-tile mini-tile ${tileExtraCls(t)}" data-tile="${t}">${renderTileSvg(t)}</div>`).join('')}
        </div>`;
      }
      const count = m.type === 'PENG' ? 3 : 4;
      return `<div class="meld-group">
        ${Array.from({ length: count }, () => `<div class="mj-tile mini-tile ${tileExtraCls(m.tile)}" data-tile="${m.tile}">${renderTileSvg(m.tile)}</div>`).join('')}
      </div>`;
    })
    .join('');

  const bonusHtml = (bonusGangs || [])
    .map((bg) => {
      const tag = BONUS_GANG_SHORT[bg.type] || '杠';
      return `<div class="bonus-gang-group" title="${escapeHtml(tileLabel(bg.tile))}">
        <span class="bonus-gang-tag">${tag}</span>
        <div class="mj-tile mini-tile ${bg.type === 'LAIZI_GANG' ? 'laizi-tile' : ''}" data-tile="${bg.tile}">${renderTileSvg(bg.tile)}</div>
      </div>`;
    })
    .join('');

  return `<div class="melds-row">${meldsHtml}${bonusHtml}</div>`;
}

function renderSeatPlateHtml(seatObj, gamePlayer, isDealer, isCurrentTurn, roundDelta, { isSelf = false, fanMode = null } = {}) {
  if (!seatObj) return '';
  const voidBadge = gamePlayer?.voidSuit
    ? `<span class="void-tag">缺${SUIT_NAMES[gamePlayer.voidSuit]}</span>`
    : '';
  const kaiKouCount = gamePlayer?.kaiKouCount || 0;
  const kaiKouBadge = kaiKouCount > 0
    ? `<span class="kaikou-tag">${fanMode === 'koukou' || kaiKouCount > 1 ? `开口×${kaiKouCount}` : '已开口'}</span>`
    : '';
  const winBadge = gamePlayer?.hasWon
    ? `<span class="win-tag">${gamePlayer.winOrder}胡</span>`
    : '';
  const dealerBadge = isDealer ? '<span class="dealer-seal">庄</span>' : '';
  const botTag = seatObj.isBot
    ? `<span class="badge seat-bot-tag" style="font-size:10px; padding:1px 5px;">${BOT_LEVEL_LABELS[seatObj.botLevel] || '人机'}</span>`
    : seatObj.trustee
      ? '<span class="badge badge-gold" style="font-size:10px; padding:1px 5px;">托管</span>'
      : !seatObj.online
        ? '<span class="badge badge-red" style="font-size:10px; padding:1px 5px;">离线</span>'
        : '';

  const deltaStr = roundDelta === 0 ? '' : ` (${roundDelta > 0 ? '+' : ''}${roundDelta})`;
  const skillCountBadge =
    typeof gamePlayer?.skillCount === 'number'
      ? `<span class="skill-count-tag" title="剩余技能牌">⚡${gamePlayer.skillCount}</span>`
      : '';
  const statusBadges = [];
  if (gamePlayer?.debuffs) {
    const d = gamePlayer.debuffs;
    if (d.blindDiscard) statusBadges.push('<span class="debuff-tag">🤪手滑</span>');
    if (d.frozenTurns > 0) statusBadges.push('<span class="debuff-tag">🧊冰封</span>');
    if (d.sealTurns > 0) statusBadges.push(`<span class="debuff-tag">🔒封口×${d.sealTurns}</span>`);
    if (d.exposedTurns > 0) statusBadges.push(`<span class="debuff-tag">👁️明牌×${d.exposedTurns}</span>`);
    if (d.bounty) statusBadges.push('<span class="debuff-tag debuff-bounty">🎯通缉×2</span>');
  }
  if (gamePlayer?.buffs?.fanBoost > 0) {
    statusBadges.push(`<span class="buff-tag">🔥狂暴+${gamePlayer.buffs.fanBoost}番</span>`);
  }
  const tagsHtml = `${voidBadge}${kaiKouBadge}${winBadge}${skillCountBadge}${statusBadges.join('')}${botTag}`;
  const huTileCode = gamePlayer?.hasWon && gamePlayer?.winInfo?.winTile ? gamePlayer.winInfo.winTile : null;
  const huTypeLabel = gamePlayer?.winInfo
    ? gamePlayer.winInfo.isQiangGang
      ? '抢杠胡'
      : gamePlayer.winInfo.isZimo
        ? '自摸'
        : '接炮'
    : '胡';
  const huTileHtml = huTileCode
    ? `<div class="seat-hu-tile-box" title="胡牌：${escapeHtml(tileLabel(huTileCode))}（${huTypeLabel} · ${gamePlayer.winInfo.fan ?? 0}番）">
         <div class="mj-tile seat-hu-tile" data-tile="${huTileCode}">${renderTileSvg(huTileCode)}</div>
       </div>`
    : '';
  const interactiveAttrs = isSelf
    ? ''
    : ' role="button" tabindex="0" title="点击送花 / 扔鸡蛋互动"';
  const propHintHtml = isSelf ? '' : '<span class="seat-prop-hint" aria-hidden="true">🎁</span>';

  return `
    <div class="seat-plate ${isSelf ? '' : 'seat-interactive'} ${isCurrentTurn ? 'active-turn' : ''} ${gamePlayer?.hasWon ? 'has-won' : ''}" data-seat="${seatObj.seat}"${interactiveAttrs}>
      <div class="avatar" style="background:${seatObj.avatarColor}">${escapeHtml(seatObj.nickname.slice(0, 1))}</div>
      <div class="seat-plate-meta">
        <div class="seat-name-row">
          ${dealerBadge}
          <span class="seat-nickname">${escapeHtml(seatObj.nickname)}</span>
          ${propHintHtml}
        </div>
        <div class="seat-sub-row">
          <span>总分: <strong style="color:var(--gold-soft)">${seatObj.totalScore}</strong>${deltaStr}</span>
        </div>
        ${tagsHtml ? `<div class="seat-tags-row">${tagsHtml}</div>` : ''}
      </div>
      ${huTileHtml}
    </div>
  `;
}

function renderRiverHtml(discards = [], seatIdx, lastDiscard) {
  return discards
    .map((tile, i) => {
      const isLatest =
        lastDiscard &&
        lastDiscard.seat === seatIdx &&
        i === discards.length - 1 &&
        lastDiscard.tile === tile;
      let isJustDiscarded = false;
      if (isLatest) {
        const key = `${seatIdx}:${discards.length}:${tile}`;
        if (state.lastAnimatedDiscardKey !== key) {
          isJustDiscarded = true;
          state.lastAnimatedDiscardKey = key;
        }
      }
      return `<div class="mj-tile river-tile ${isLatest ? 'latest-discard' : ''} ${isJustDiscarded ? 'just-discarded' : ''}" data-tile="${tile}">${renderTileSvg(tile)}</div>`;
    })
    .join('');
}

function highlightMatchingTableTiles(tile) {
  document
    .querySelectorAll('.center-arena .mj-tile.tile-match-highlight, .melds-row .mj-tile.tile-match-highlight, .seat-hu-tile.tile-match-highlight')
    .forEach((el) => {
      el.classList.remove('tile-match-highlight');
    });
  if (!tile) return;
  document
    .querySelectorAll(`.center-arena .mj-tile[data-tile="${tile}"], .melds-row .mj-tile[data-tile="${tile}"], .seat-hu-tile[data-tile="${tile}"]`)
    .forEach((el) => {
      el.classList.add('tile-match-highlight');
    });
}

function renderLiveTable(r) {
  const renderer = getActiveRenderer(r);
  const tableFelt = document.querySelector('.table-felt');
  tableFelt?.classList.toggle('layout-poker', Boolean(renderer));
  renderQuickPhrasesForRoom(r);

  if (!renderer) {
    renderMahjongTable(r);
    return;
  }

  setScreen('table');
  const g = r.game;
  if (!g) return;

  const mySeat = r.mySeat;
  $('hud-room-code').textContent = `房号 ${r.code}`;
  $('hud-round').textContent = `第 ${r.currentRound}/${r.totalRounds} 局`;
  $('hud-rules').textContent = variantRulePieces({ ...r.rules, ...(g.rules || {}) }).join(' · ');

  $('btn-sound-toggle').textContent = `音效：${SoundFX.muted ? '关' : '开'}`;
  $('btn-voice-toggle').textContent = `语音：${SoundFX.voiceEnabled ? '开' : '关'}`;
  $('btn-end-match-early').classList.toggle('hidden', r.status !== 'playing');
  const mySeatInfo = r.seats[mySeat];
  $('btn-trustee-toggle').textContent = mySeatInfo?.trustee ? '取消托管' : '托管';
  $('btn-trustee-toggle').className = `btn btn-sm ${mySeatInfo?.trustee ? 'btn-gold' : ''}`;

  renderer.preloadAssets?.();
  renderer.render(r, createRendererCtx());

  const isActionableForMe = Array.isArray(g.validActions) && g.validActions.length > 0 && g.phase !== 'FINISHED';
  startCountdownTimer(r.turnDeadlineAt, isActionableForMe, renderer);

  if (g.phase === 'FINISHED' && g.settlement) {
    renderSettlementModal(r, g.settlement);
  } else {
    $('settlement-modal').classList.add('hidden');
  }

  renderEndMatchModal(r);
  renderChatLogs();
  if (state.propPickerOpen) {
    renderPropTargetBar(false);
  }
}

function renderMahjongTable(r) {
  setScreen('table');
  const g = r.game;
  if (!g) return;

  const mySeat = r.mySeat;
  $('hud-room-code').textContent = `房号 ${r.code}`;
  $('hud-round').textContent = `第 ${r.currentRound}/${r.totalRounds} 局`;
  $('hud-rules').textContent = variantRulePieces({ ...r.rules, ...(g.rules || {}) }).join(' · ');

  $('btn-sound-toggle').textContent = `音效：${SoundFX.muted ? '关' : '开'}`;
  $('btn-voice-toggle').textContent = `语音：${SoundFX.voiceEnabled ? '开' : '关'}`;
  $('btn-end-match-early').classList.toggle('hidden', r.status !== 'playing');
  const mySeatInfo = r.seats[mySeat];
  $('btn-trustee-toggle').textContent = mySeatInfo?.trustee ? '取消托管' : '托管';
  $('btn-trustee-toggle').className = `btn btn-sm ${mySeatInfo?.trustee ? 'btn-gold' : ''}`;

  // Relative seat mapping: 0=bottom, 1=right(下家), 2=top(对家), 3=left(上家)
  const relSeat = (offset) => (mySeat + offset) % 4;
  const activeSeat =
    g.phase === 'PLAYING' && (g.subPhase === 'TURN_ACTION' || g.subPhase === 'DISCARD_ONLY')
      ? g.currentTurnSeat
      : -1;

  // Render Top (rel=2) — outer zone has plate + hand backs + melds (river lives in center arena)
  const fanMode = r.rules?.fanMode;
  {
    const s = relSeat(2);
    const gp = g.players[s];
    const plate = renderSeatPlateHtml(r.seats[s], gp, g.dealerSeat === s, activeSeat === s, g.roundDeltas[s], { fanMode });
    const isExposed = Boolean(gp.debuffs?.exposedTurns > 0 && !gp.hasWon && g.phase !== 'FINISHED');
    const tiles = Array.isArray(gp.hand)
      ? gp.hand.map((t) => `<div class="mj-tile mini-tile ${g.laiziTile && t === g.laiziTile ? 'laizi-tile' : ''}">${renderTileSvg(t)}</div>`).join('')
      : Array.from({ length: gp.handCount }, (_, idx) => {
          const gapCls = gp.hasDrawnTile && idx === gp.handCount - 1 ? 'opp-drawn-gap' : '';
          return `<div class="mj-tile opp-back tile-back ${gapCls}">${renderTileBackSvg()}</div>`;
        }).join('');
    const stripCls = isExposed ? 'opp-tiles-strip exposed-hand-strip' : 'opp-tiles-strip';
    const exposedLbl = isExposed ? '<span class="exposed-label">👁️明牌</span>' : '';
    $('seat-zone-top').innerHTML = `
      ${plate}
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center;">
        <div class="${stripCls}">${exposedLbl}${tiles}</div>
        ${renderMeldsHtml(gp.melds, gp.bonusGangs, g)}
      </div>
    `;
  }

  // Render Left (rel=3) & Right (rel=1) — outer zone has plate + compact backs + melds
  for (const [offset, zoneId] of [
    [3, 'seat-zone-left'],
    [1, 'seat-zone-right'],
  ]) {
    const s = relSeat(offset);
    const gp = g.players[s];
    const plate = renderSeatPlateHtml(r.seats[s], gp, g.dealerSeat === s, activeSeat === s, g.roundDeltas[s], { fanMode });
    const isExposed = Boolean(gp.debuffs?.exposedTurns > 0 && !gp.hasWon && g.phase !== 'FINISHED');
    const tilesBlock =
      Array.isArray(gp.hand)
        ? `<div class="opp-tiles-strip ${isExposed ? 'exposed-hand-strip' : ''}" style="max-width:min(146px, 100%);">${isExposed ? '<span class="exposed-label">👁️明牌</span>' : ''}${gp.hand
            .map((t) => `<div class="mj-tile mini-tile ${g.laiziTile && t === g.laiziTile ? 'laizi-tile' : ''}">${renderTileSvg(t)}</div>`)
            .join('')}</div>`
        : `<div class="opp-vertical-backs">${Array.from({ length: gp.handCount }, (_, idx) => {
            const gapCls = gp.hasDrawnTile && idx === gp.handCount - 1 ? 'opp-drawn-gap' : '';
            return `<div class="mj-tile opp-back opp-side-back tile-back ${gapCls}">${renderTileBackSvg()}</div>`;
          }).join('')}</div>
          <div class="badge" style="font-size:10px;">手牌 ${gp.handCount} 张</div>`;
    $(zoneId).innerHTML = `
      ${plate}
      ${tilesBlock}
      ${renderMeldsHtml(gp.melds, gp.bonusGangs, g)}
    `;
  }

  // Render variant-specific table info (e.g. 武汉麻将 皮子/赖子/红中杠)
  const variantBar = $('center-variant-bar');
  if (variantBar) {
    if (g.laiziTile) {
      const piziHtml = g.piziTile
        ? `<span class="variant-info-item"><span>皮子</span><div class="mj-tile mini-tile" data-tile="${g.piziTile}">${renderTileSvg(g.piziTile)}</div></span>`
        : '';
      const laiziHtml = `<span class="variant-info-item"><span>赖子</span><div class="mj-tile mini-tile laizi-tile" data-tile="${g.laiziTile}">${renderTileSvg(g.laiziTile)}</div></span>`;
      const hzHtml = g.hongzhongTile
        ? `<span class="variant-info-item"><span>红中杠</span><div class="mj-tile mini-tile" data-tile="${g.hongzhongTile}">${renderTileSvg(g.hongzhongTile)}</div></span>`
        : '';
      variantBar.innerHTML = `${piziHtml}${laiziHtml}${hzHtml}`;
      variantBar.classList.remove('hidden');
    } else if (g.guaiRule) {
      const gr = g.guaiRule;
      const luckyHtml = gr.luckyTile
        ? `<span class="variant-info-item"><span>幸运牌</span><div class="mj-tile mini-tile guai-lucky-tile" data-tile="${gr.luckyTile}">${renderTileSvg(gr.luckyTile)}</div></span>`
        : '';
      variantBar.innerHTML = `
        <span class="variant-info-item guai-rule-item" title="${escapeHtml(gr.desc)}">
          <span class="guai-rule-name">${escapeHtml(gr.icon)} 怪规则·${escapeHtml(gr.name)}</span>
          <span class="guai-rule-desc">${escapeHtml(gr.desc)}</span>
        </span>${luckyHtml}`;
      variantBar.classList.remove('hidden');
    } else if (g.skillState) {
      const sk = g.skillState;
      const dirBadge =
        sk.turnDirection === -1
          ? '<span class="skill-dir-reversed">↻ 顺时针（已逆转）</span>'
          : '<span class="skill-dir-normal">↺ 逆时针</span>';
      const lastLog = (sk.recentLogs || [])[sk.recentLogs.length - 1];
      const lastHtml = lastLog
        ? `<span class="guai-rule-desc">${escapeHtml(lastLog.icon)} ${escapeHtml(lastLog.name)}：${escapeHtml(lastLog.summary)}</span>`
        : '<span class="guai-rule-desc">点击下方技能牌查看或发动（每回合限 1 张）</span>';
      variantBar.innerHTML = `
        <span class="variant-info-item guai-rule-item">
          <span class="skill-bar-title">⚡ 技能麻将</span>
          ${dirBadge}
          ${lastHtml}
        </span>`;
      variantBar.classList.remove('hidden');
    } else {
      variantBar.classList.add('hidden');
      variantBar.innerHTML = '';
    }
  }

  // Render 4 Discard Rivers inside Center Arena around Compass
  const riverMap = [
    [relSeat(2), 'river-top'],
    [relSeat(3), 'river-left'],
    [relSeat(1), 'river-right'],
    [mySeat, 'river-bottom'],
  ];
  for (const [s, elId] of riverMap) {
    const gp = g.players[s];
    $(elId).innerHTML = renderRiverHtml(gp.discards, s, g.lastDiscard);
  }

  // Center Compass & Wind Directions
  const winds = ['东', '南', '西', '北'];
  for (const [pos, s] of [
    ['bottom', mySeat],
    ['right', relSeat(1)],
    ['top', relSeat(2)],
    ['left', relSeat(3)],
  ]) {
    const dirEl = $(`compass-dir-${pos}`);
    if (dirEl) {
      dirEl.textContent = winds[((s - g.dealerSeat) % 4 + 4) % 4];
      dirEl.classList.toggle('active', activeSeat === s);
    }
  }

  $('compass-wall').textContent = `余 ${g.remainingWall} 张`;
  if (g.phase === 'SWAP_THREE') {
    $('compass-turn').textContent = '换三张阶段';
  } else if (g.phase === 'DING_QUE') {
    $('compass-turn').textContent = '定缺阶段';
  } else if (g.phase === 'PLAYING') {
    if (g.subPhase === 'CLAIM_DISCARD' || g.subPhase === 'CLAIM_QIANG_GANG') {
      $('compass-turn').textContent =
        g.variantId === 'wuhan'
          ? '等待吃/碰/杠/胡响应'
          : g.guaiRule?.id === 'no_peng'
            ? '等待杠/胡响应'
            : '等待碰/杠/胡响应';
    } else {
      const turnName = r.seats[g.currentTurnSeat]?.nickname || '';
      $('compass-turn').textContent =
        g.currentTurnSeat === mySeat ? '轮到您出牌' : `等待 ${turnName}`;
    }
  } else {
    $('compass-turn').textContent = '本局已结束';
  }
  $('compass-last-action').textContent = state.lastActionSummary || '';

  // Center Phase Overlay (SWAP_THREE or DING_QUE) — render before countdown so phase-panel-timer exists
  renderPhaseOverlay(r, g);

  const isActionableForMe =
    (g.phase === 'SWAP_THREE' && !g.swapSubmitted[mySeat]) ||
    (g.phase === 'DING_QUE' && !g.myDingQue) ||
    (g.phase === 'PLAYING' && (g.validActions || []).length > 0);
  startCountdownTimer(r.turnDeadlineAt, isActionableForMe);

  // Swap Three Reveal Toast/Banner
  const swapBanner = $('center-swap-banner');
  if (g.mySwapResult && g.phase === 'PLAYING' && state.lastSwapBannerRound !== r.currentRound) {
    swapBanner.innerHTML = `
      <span>🔄 <strong>${escapeHtml(g.mySwapResult.directionLabel)}</strong> · 换回：</span>
      <div style="display:flex; gap:3px;">
        ${g.mySwapResult.received.map((t) => `<div class="mj-tile mini-tile">${renderTileSvg(t)}</div>`).join('')}
      </div>
      <button class="btn btn-sm" id="btn-dismiss-swap-banner">知道了</button>
    `;
    swapBanner.classList.remove('hidden');
    $('btn-dismiss-swap-banner').addEventListener('click', () => {
      state.lastSwapBannerRound = r.currentRound;
      swapBanner.classList.add('hidden');
    });
  } else {
    swapBanner.classList.add('hidden');
  }

  // Bottom (Self)
  renderSelfZone(r, g);

  // Settlement Modal
  if (g.phase === 'FINISHED' && g.settlement) {
    renderSettlementModal(r, g.settlement);
  } else {
    $('settlement-modal').classList.add('hidden');
  }

  renderEndMatchModal(r);
  renderChatLogs();
  if (state.propPickerOpen) {
    renderPropTargetBar(false);
  }
}

function startCountdownTimer(deadlineAt, shouldTickSound = false, customRenderer = null) {
  clearInterval(state.countdownTimer);
  if (state.lastCountdownDeadlineAt !== (deadlineAt || null)) {
    state.lastUrgentTickSec = null;
    state.lastCountdownDeadlineAt = deadlineAt || null;
  }
  const el = $('compass-timer');
  const tick = () => {
    const phaseTimerEl = $('phase-panel-timer');
    if (!deadlineAt) {
      if (el) {
        el.textContent = '--';
        el.classList.remove('urgent');
      }
      if (phaseTimerEl) {
        phaseTimerEl.textContent = '';
        phaseTimerEl.classList.add('hidden');
        phaseTimerEl.classList.remove('urgent');
      }
      customRenderer?.updateTimerDisplay?.(null, false);
      return;
    }
    const now = Date.now() + (state.serverClockOffsetMs || 0);
    const sec = Math.max(0, Math.ceil((deadlineAt - now) / 1000));
    const isUrgent = sec <= 5;
    if (el) {
      el.textContent = `${sec}s`;
      el.classList.toggle('urgent', isUrgent);
    }
    if (phaseTimerEl) {
      phaseTimerEl.textContent = `⏱ ${sec}s`;
      phaseTimerEl.classList.remove('hidden');
      phaseTimerEl.classList.toggle('urgent', isUrgent);
    }
    customRenderer?.updateTimerDisplay?.(sec, isUrgent);
    if (shouldTickSound && sec > 0 && isUrgent && state.lastUrgentTickSec !== sec) {
      state.lastUrgentTickSec = sec;
      SoundFX.playUrgentTick();
    }
  };
  tick();
  if (deadlineAt) {
    state.countdownTimer = setInterval(tick, 300);
  }
}

function renderPhaseOverlay(r, g) {
  const panel = $('center-phase-panel');
  const mySeat = r.mySeat;
  const selfPlayer = g.players[mySeat];

  if (g.phase === 'SWAP_THREE') {
    const submitted = g.swapSubmitted[mySeat];
    if (submitted) {
      const doneCnt = g.swapSubmitted.filter(Boolean).length;
      panel.innerHTML = `
        <span>⏳ 已提交换三张，等待其他玩家（${doneCnt}/4）...</span>
        <span id="phase-panel-timer" class="badge badge-gold phase-timer-badge hidden"></span>
      `;
    } else {
      panel.innerHTML = `
        <span>🔄 请从下方手牌选 <strong>3张同花色</strong> 交换（已选 ${state.swapSelectedIndices.length}/3）</span>
        <span id="phase-panel-timer" class="badge badge-gold phase-timer-badge hidden"></span>
        <button id="btn-auto-swap" class="btn btn-sm">智能推荐</button>
        <button id="btn-confirm-swap" class="btn btn-sm btn-gold" ${state.swapSelectedIndices.length === 3 ? '' : 'disabled'}>确认换三张</button>
      `;
    }
    panel.classList.remove('hidden');

    $('btn-auto-swap')?.addEventListener('click', () => {
      SoundFX.playClick();
      const hand = selfPlayer.hand || [];
      const bySuit = { W: [], T: [], B: [] };
      hand.forEach((t, idx) => {
        if (bySuit[t[0]]) bySuit[t[0]].push(idx);
      });
      const eligible = ['W', 'T', 'B']
        .filter((s) => bySuit[s].length >= 3)
        .sort((a, b) => bySuit[a].length - bySuit[b].length);
      if (eligible.length > 0) {
        state.swapSelectedIndices = bySuit[eligible[0]].slice(0, 3);
        renderMahjongTable(state.room);
      }
    });

    $('btn-confirm-swap')?.addEventListener('click', () => {
      const hand = selfPlayer.hand || [];
      const tiles = state.swapSelectedIndices.map((idx) => hand[idx]);
      state.ws.send({ type: 'SWAP_THREE', tiles });
    });
    return;
  }

  if (g.phase === 'DING_QUE') {
    if (g.myDingQue) {
      const doneCnt = g.dingQueSubmitted.filter(Boolean).length;
      panel.innerHTML = `
        <span>⏳ 已定缺【${SUIT_NAMES[g.myDingQue]}】，等待其他玩家（${doneCnt}/4）...</span>
        <span id="phase-panel-timer" class="badge badge-gold phase-timer-badge hidden"></span>
      `;
    } else {
      const counts = { W: 0, T: 0, B: 0 };
      for (const t of selfPlayer.hand || []) {
        if (counts[t[0]] !== undefined) counts[t[0]] += 1;
      }
      const minSuit = ['W', 'T', 'B'].sort((a, b) => counts[a] - counts[b])[0];
      panel.innerHTML = `
        <div class="dingque-panel-wrap">
          <div class="dingque-panel-head">
            <div class="dingque-title">🎯 请选择本局定缺花色（推荐最少的那门）</div>
            <span id="phase-panel-timer" class="badge badge-gold phase-timer-badge hidden"></span>
          </div>
          <div class="dingque-options">
            ${['W', 'T', 'B']
              .map(
                (s) => `
              <button class="dingque-card ${s === minSuit ? 'recommended' : ''}" data-dingque="${s}">
                <span class="suit-big">${SUIT_NAMES[s]}</span>
                <span style="font-size:12px; color:var(--text-muted);">手牌 ${counts[s]} 张</span>
                ${s === minSuit ? '<span class="badge badge-green">推荐</span>' : ''}
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      panel.querySelectorAll('[data-dingque]').forEach((btn) => {
        btn.addEventListener('click', () => {
          SoundFX.playClick();
          state.ws.send({ type: 'DING_QUE', suit: btn.dataset.dingque });
        });
      });
    }
    panel.classList.remove('hidden');
    return;
  }

  panel.classList.add('hidden');
}

function renderSelfZone(r, g) {
  const mySeat = r.mySeat;
  const selfPlayer = g.players[mySeat];
  const isMyTurn =
    g.phase === 'PLAYING' &&
    (g.subPhase === 'TURN_ACTION' || g.subPhase === 'DISCARD_ONLY') &&
    g.currentTurnSeat === mySeat;

  // Action bar (胡 / 杠 / 碰 / 过)
  const actionBar = $('action-bar');
  const hideShortcuts = isCompactTouch();
  const nonDiscardActions = (g.validActions || []).filter((a) => a.type !== 'DISCARD' && a.type !== 'CAST_SKILL');
  const hasActionPrompt = nonDiscardActions.length > 0 && g.phase === 'PLAYING';
  if (hasActionPrompt && !state.hadActionPrompt) {
    hapticNotification('WARNING');
  }
  state.hadActionPrompt = hasActionPrompt;

  if (hasActionPrompt) {
    actionBar.innerHTML = nonDiscardActions
      .map((a) => {
        if (a.type === 'HU') {
          const pat = (a.patterns || []).map((p) => p.name).join('+');
          return `<button class="act-btn act-hu" data-act="HU">胡！${a.fan}番 (${escapeHtml(pat)})${hideShortcuts ? '' : ' [H]'}</button>`;
        }
        if (a.type === 'HONGZHONG_GANG' || a.type === 'PIZI_GANG' || a.type === 'LAIZI_GANG') {
          const lbl = a.type === 'HONGZHONG_GANG' ? '红中杠' : a.type === 'PIZI_GANG' ? '皮子杠' : '赖子杠';
          return `<button class="act-btn act-special-gang" data-act="${a.type}" data-tile="${a.tile}">${lbl} ${tileLabel(a.tile)}${hideShortcuts ? '' : ' [G]'}</button>`;
        }
        if (a.type === 'AN_GANG' || a.type === 'BU_GANG' || a.type === 'MING_GANG') {
          const lbl = a.type === 'AN_GANG' ? '暗杠' : a.type === 'BU_GANG' ? '补杠' : '明杠';
          return `<button class="act-btn act-gang" data-act="${a.type}" data-tile="${a.tile}">${lbl} ${tileLabel(a.tile)}${hideShortcuts ? '' : ' [G]'}</button>`;
        }
        if (a.type === 'PENG') {
          return `<button class="act-btn act-peng" data-act="PENG" data-tile="${a.tile}">碰 ${tileLabel(a.tile)}${hideShortcuts ? '' : ' [P]'}</button>`;
        }
        if (a.type === 'CHI') {
          const useStr = (a.useTiles || []).map(tileLabel).join('');
          const payload = escapeHtml(JSON.stringify(a.useTiles || []));
          return `<button class="act-btn act-chi" data-act="CHI" data-tile="${a.tile}" data-use-tiles="${payload}">吃 ${useStr}[${tileLabel(a.tile)}]${hideShortcuts ? '' : ' [C]'}</button>`;
        }
        if (a.type === 'PASS') {
          return `<button class="act-btn act-pass" data-act="PASS">过${hideShortcuts ? '' : ' [Space]'}</button>`;
        }
        return '';
      })
      .join('');
    actionBar.classList.remove('hidden');

    actionBar.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.playClick();
        const type = btn.dataset.act;
        const tile = btn.dataset.tile;
        const action = tile ? { type, tile } : { type };
        if (btn.dataset.useTiles) {
          try {
            action.useTiles = JSON.parse(btn.dataset.useTiles);
          } catch {}
        }
        state.ws.send({ type: 'GAME_ACTION', action });
      });
    });
  } else {
    actionBar.classList.add('hidden');
    actionBar.innerHTML = '';
  }

  // Self Skill Hand Bar & Cast Popover
  renderSkillHandBar(r, g);
  renderSkillCastPopover(r, g);

  // Self Melds + Self Hand Tiles
  $('self-melds-area').innerHTML = renderMeldsHtml(selfPlayer.melds, selfPlayer.bonusGangs, g);

  const hand = selfPlayer.hand || [];
  const validDiscardSet = new Set(g.validDiscards || []);
  const handEl = $('self-hand-area');

  if (g.phase === 'SWAP_THREE' && !g.swapSubmitted[mySeat]) {
    const selectedSet = new Set(state.swapSelectedIndices);
    handEl.innerHTML = hand
      .map(
        (t, idx) =>
          `<div class="mj-tile hand-tile ${selectedSet.has(idx) ? 'selected' : ''}" data-swap-idx="${idx}" data-tile="${t}">${renderTileSvg(t)}</div>`
      )
      .join('');

    handEl.querySelectorAll('[data-swap-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.swapIdx);
        const cur = state.swapSelectedIndices;
        if (cur.includes(idx)) {
          state.swapSelectedIndices = cur.filter((x) => x !== idx);
        } else {
          const clickedSuit = hand[idx][0];
          if (cur.length > 0 && hand[cur[0]][0] !== clickedSuit) {
            state.swapSelectedIndices = [idx];
          } else if (cur.length < 3) {
            state.swapSelectedIndices = [...cur, idx];
          }
        }
        SoundFX.playClick();
        renderMahjongTable(state.room);
      });
    });
  } else {
    if (state.selectedTileIdx !== null && state.selectedTileIdx >= hand.length) {
      state.selectedTileIdx = null;
    }

    const invalidDiscardReason = (tile) => {
      if (selfPlayer.voidSuit) return `请先打出定缺牌（${SUIT_NAMES[selfPlayer.voidSuit]}）`;
      if (
        tile === g.hongzhongTile ||
        (g.piziTile && tile === g.piziTile) ||
        (g.laiziTile && tile === g.laiziTile)
      ) {
        return '红中/皮子/赖子不可直接打出，请点击上方杠牌';
      }
      return '当前不可打出该牌';
    };

    handEl.innerHTML = hand
      .map((t, idx) => {
        const isVoid = selfPlayer.voidSuit && t[0] === selfPlayer.voidSuit;
        const isLaizi = g.laiziTile && t === g.laiziTile;
        const isSpecialGang =
          t === g.hongzhongTile || (g.piziTile && g.piziTile !== g.hongzhongTile && t === g.piziTile);
        const isLocked = isMyTurn && !validDiscardSet.has(t);
        const isDrawnGap = isMyTurn && Boolean(selfPlayer.hasDrawnTile) && idx === hand.length - 1;
        const isJustDrawn = isDrawnGap && state.pendingDrawAnim;
        const isSelected = isMyTurn && state.selectedTileIdx === idx;
        const isTingDiscard = isMyTurn && !isLocked && Boolean(g.tingHints?.[t]?.length);
        return `<div class="mj-tile hand-tile ${isVoid ? 'void-tile' : ''} ${isLaizi ? 'laizi-tile' : ''} ${isSpecialGang ? 'gang-special-tile' : ''} ${isLocked ? 'tile-locked' : ''} ${isDrawnGap ? 'drawn-gap' : ''} ${isJustDrawn ? 'just-drawn' : ''} ${isTingDiscard ? 'ting-discard' : ''} ${isSelected ? 'selected' : ''}" data-hand-idx="${idx}" data-tile="${t}">${renderTileSvg(t)}</div>`;
      })
      .join('');
    state.pendingDrawAnim = false;

    const selectedTileForHighlight =
      isMyTurn && state.selectedTileIdx !== null ? hand[state.selectedTileIdx] : null;
    highlightMatchingTableTiles(selectedTileForHighlight);

    const canHover = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(hover: hover)')?.matches);

    handEl.querySelectorAll('[data-hand-idx]').forEach((el) => {
      if (canHover) {
        el.addEventListener('mouseenter', () => {
          highlightMatchingTableTiles(el.dataset.tile);
        });
        el.addEventListener('mouseleave', () => {
          const selTile = isMyTurn && state.selectedTileIdx !== null ? hand[state.selectedTileIdx] : null;
          highlightMatchingTableTiles(selTile);
        });
      }

      let dragState = null;

      el.addEventListener('pointerdown', (e) => {
        if (!isMyTurn || e.button > 0) return;
        dragState = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          swiped: false,
        };
        el.dataset.swiped = '';
      });

      el.addEventListener('pointermove', (e) => {
        if (!dragState || dragState.pointerId !== e.pointerId || dragState.swiped) return;
        const dy = dragState.startY - e.clientY;
        const dx = Math.abs(e.clientX - dragState.startX);
        if (dy > 8 && dy < 28 && dx < 48) {
          el.style.transform = `translateY(${-dy}px)`;
        } else if (dy >= 28 && dx < 48) {
          dragState.swiped = true;
          el.dataset.swiped = '1';
          el.style.transform = '';
          const idx = Number(el.dataset.handIdx);
          const tile = hand[idx];
          if (!validDiscardSet.has(tile)) {
            SoundFX.playError();
            hapticNotification('ERROR');
            showToast(invalidDiscardReason(tile), true);
            return;
          }
          state.selectedTileIdx = null;
          hapticImpact('LIGHT');
          state.ws.send({ type: 'GAME_ACTION', action: { type: 'DISCARD', tile } });
        } else if (dy <= 8 || dx >= 48) {
          el.style.transform = '';
        }
      });

      const resetDrag = (e) => {
        if (!dragState || (e && dragState.pointerId !== e.pointerId)) return;
        el.style.transform = '';
        const wasSwiped = dragState.swiped;
        dragState = null;
        if (wasSwiped) {
          setTimeout(() => {
            el.dataset.swiped = '';
          }, 80);
        }
      };

      el.addEventListener('pointerup', resetDrag);
      el.addEventListener('pointercancel', resetDrag);

      el.addEventListener('click', () => {
        if (el.dataset.swiped === '1') {
          el.dataset.swiped = '';
          return;
        }
        if (!isMyTurn) return;
        const idx = Number(el.dataset.handIdx);
        const tile = hand[idx];
        if (!validDiscardSet.has(tile)) {
          SoundFX.playError();
          hapticNotification('ERROR');
          showToast(invalidDiscardReason(tile), true);
          return;
        }
        if (state.selectedTileIdx === idx) {
          // Second click discards
          state.selectedTileIdx = null;
          hapticImpact('LIGHT');
          state.ws.send({ type: 'GAME_ACTION', action: { type: 'DISCARD', tile } });
        } else {
          SoundFX.playSelect();
          hapticImpact('LIGHT');
          state.selectedTileIdx = idx;
          renderMahjongTable(state.room);
        }
      });

      el.addEventListener('dblclick', () => {
        if (!isMyTurn) return;
        const idx = Number(el.dataset.handIdx);
        const tile = hand[idx];
        if (!validDiscardSet.has(tile)) return;
        state.selectedTileIdx = null;
        state.ws.send({ type: 'GAME_ACTION', action: { type: 'DISCARD', tile } });
      });
    });
  }

  // Ting Popover (either selected discard's tingHints OR currentTingWaits)
  const tingPop = $('ting-popover');
  const selectedTile =
    isMyTurn && state.selectedTileIdx !== null ? hand[state.selectedTileIdx] : null;
  const waitsToShow =
    selectedTile && g.tingHints?.[selectedTile]
      ? { label: `打出 ${tileLabel(selectedTile)} 后听牌：`, waits: g.tingHints[selectedTile] }
      : !isMyTurn && (g.currentTingWaits || []).length > 0
        ? { label: '已听牌，胡：', waits: g.currentTingWaits }
        : null;

  if (waitsToShow && waitsToShow.waits.length > 0) {
    tingPop.innerHTML = `
      <strong style="color:var(--gold-soft);">${waitsToShow.label}</strong>
      ${waitsToShow.waits
        .map(
          (w) => `
        <div class="ting-item">
          <div class="mj-tile mini-tile">${renderTileSvg(w.tile)}</div>
          <span>${w.fan}番 · 剩<strong>${w.remaining}</strong>张</span>
        </div>
      `
        )
        .join('')}
    `;
    tingPop.classList.remove('hidden');
  } else {
    tingPop.classList.add('hidden');
  }

  // Self Plate + Status Hint (river now resides in Center Arena)
  const plate = renderSeatPlateHtml(
    r.seats[mySeat],
    selfPlayer,
    g.dealerSeat === mySeat,
    g.phase === 'PLAYING' && (g.subPhase === 'TURN_ACTION' || g.subPhase === 'DISCARD_ONLY') && g.currentTurnSeat === mySeat,
    g.roundDeltas[mySeat],
    { isSelf: true, fanMode: r.rules?.fanMode }
  );

  const hasVoidLeft = selfPlayer.voidSuit && hand.some((t) => t[0] === selfPlayer.voidSuit);
  const mustGangFirst =
    g.variantId === 'wuhan' &&
    isMyTurn &&
    (g.validActions || []).some((a) => a.type === 'HONGZHONG_GANG' || a.type === 'PIZI_GANG');
  let hintText = '等待其他玩家操作...';
  let hintClass = '';
  if (selfPlayer.hasWon) {
    hintText = g.variantId === 'wuhan' ? '已胡牌' : `已第 ${selfPlayer.winOrder} 位胡牌，观战余下血战`;
  } else if (g.phase === 'SWAP_THREE') {
    hintText = g.swapSubmitted[mySeat] ? '已提交换三张，等待他家...' : '请选 3 张同花色牌交换';
    hintClass = g.swapSubmitted[mySeat] ? '' : 'active';
  } else if (g.phase === 'DING_QUE') {
    hintText = g.myDingQue ? `已定缺【${SUIT_NAMES[g.myDingQue]}】，等待他家...` : '请选择本局定缺花色';
    hintClass = g.myDingQue ? '' : 'active';
  } else if (isMyTurn) {
    if (hasVoidLeft) {
      hintText = `有缺必先打缺：请先打出【${SUIT_NAMES[selfPlayer.voidSuit]}】`;
      hintClass = 'warn';
    } else if (mustGangFirst && (g.validDiscards || []).length === 0) {
      hintText = '请先点击上方按钮杠出红中 / 皮子 / 赖子';
      hintClass = 'warn';
    } else {
      hintText = hideShortcuts
        ? '轮到您出牌：点选再点出牌，或上滑直接打出'
        : '轮到您出牌：单击选牌，再次点击或双击打出';
      hintClass = 'active';
    }
  } else if (nonDiscardActions.length > 0) {
    const canChi = nonDiscardActions.some((a) => a.type === 'CHI');
    const claimText = canChi
      ? '可响应吃 / 碰 / 杠 / 胡'
      : g.guaiRule?.id === 'no_peng'
        ? '可响应杠 / 胡'
        : '可响应碰 / 杠 / 胡';
    hintText = hideShortcuts ? claimText : `${claimText}（或按 Space 过）`;
    hintClass = 'active';
  }

  $('self-meta-bar').innerHTML = `
    ${plate}
    <span class="self-turn-hint ${hintClass}">${escapeHtml(hintText)}</span>
  `;
}

// ---- Early End Match Modal ----
function renderEndMatchModal(r) {
  const modal = $('end-match-modal');
  if (!modal) return;
  clearInterval(state.endVoteTimer);
  state.endVoteTimer = null;

  if (!r || r.status !== 'playing') {
    state.endConfirmOpen = false;
    modal.classList.add('hidden');
    return;
  }

  const titleEl = $('end-match-modal-title');
  const badgeEl = $('end-match-modal-badge');
  const bodyEl = $('end-match-modal-body');
  const footerEl = $('end-match-modal-footer');

  if (r.endVote) {
    state.endConfirmOpen = false;
    const vote = r.endVote;
    titleEl.textContent = '提前结束对局投票';
    const updateBadge = () => {
      const now = Date.now() + (state.serverClockOffsetMs || 0);
      const sec = Math.max(0, Math.ceil((vote.expiresAt - now) / 1000));
      badgeEl.textContent = `${sec}s`;
    };
    badgeEl.classList.remove('hidden');
    updateBadge();
    state.endVoteTimer = setInterval(updateBadge, 300);

    const rowsHtml = (vote.requiredSeats || [])
      .map((s) => {
        const seatObj = r.seats[s];
        const agreed = vote.votes?.[s] === 'agree';
        return `
          <div class="vote-status-row">
            <strong>${escapeHtml(seatObj?.nickname || `座位${s + 1}`)}</strong>
            <span class="badge ${agreed ? 'badge-green' : 'badge-gold'}">${agreed ? '已同意' : '等待表态'}</span>
          </div>
        `;
      })
      .join('');

    bodyEl.innerHTML = `
      <p style="margin:0 0 8px;"><strong>${escapeHtml(vote.initiatorName)}</strong> 发起了提前结束本场对局的申请。</p>
      <p style="margin:0; color:var(--text-muted); font-size:12px;">当前未打完的小局将作废，已完成的整局战绩将保留。</p>
      <div class="vote-status-list">${rowsHtml}</div>
    `;

    const needMyVote =
      (vote.requiredSeats || []).includes(r.mySeat) && vote.votes?.[r.mySeat] !== 'agree';
    if (needMyVote) {
      footerEl.innerHTML = `
        <button id="btn-vote-reject" class="btn">继续对局</button>
        <button id="btn-vote-agree" class="btn btn-danger">同意提前结束</button>
      `;
      $('btn-vote-reject').addEventListener('click', () => {
        SoundFX.playClick();
        state.ws.send({ type: 'VOTE_END_MATCH', agree: false });
      });
      $('btn-vote-agree').addEventListener('click', () => {
        SoundFX.playClick();
        state.ws.send({ type: 'VOTE_END_MATCH', agree: true });
      });
    } else {
      footerEl.innerHTML = `
        <span style="font-size:12px; color:var(--text-muted); align-self:center;">您已同意，等待其他玩家确认...</span>
      `;
    }

    modal.classList.remove('hidden');
    return;
  }

  if (state.endConfirmOpen) {
    badgeEl.classList.add('hidden');
    titleEl.textContent = '确认提前结束本场对局？';
    const otherOnlineHumans = (r.seats || []).filter(
      (s, idx) => s && !s.isBot && s.online && idx !== r.mySeat
    );

    bodyEl.innerHTML =
      otherOnlineHumans.length > 0
        ? `<p style="margin:0;">当前桌上有其他在线玩家，确认后将向同桌发起 <strong>30 秒提前结束投票</strong>（需在线玩家一致同意）。</p>
           <p style="margin:8px 0 0; color:var(--text-muted); font-size:12px;">若当前小局尚未结束，本小局成绩作废，已完成局数与累计战绩保留。</p>`
        : `<p style="margin:0;">当前场上只有您一位在线玩家（其余为人机），确认后将 <strong>立即提前结束本场</strong> 并展示总战报。</p>
           <p style="margin:8px 0 0; color:var(--text-muted); font-size:12px;">若当前小局尚未结束，本小局成绩作废，已完成局数与累计战绩保留。</p>`;

    footerEl.innerHTML = `
      <button id="btn-end-confirm-cancel" class="btn">取消</button>
      <button id="btn-end-confirm-go" class="btn btn-danger">确认提前结束</button>
    `;
    $('btn-end-confirm-cancel').addEventListener('click', () => {
      SoundFX.playClick();
      state.endConfirmOpen = false;
      modal.classList.add('hidden');
    });
    $('btn-end-confirm-go').addEventListener('click', () => {
      SoundFX.playClick();
      state.endConfirmOpen = false;
      modal.classList.add('hidden');
      state.ws.send({ type: 'END_MATCH_EARLY' });
    });

    modal.classList.remove('hidden');
    return;
  }

  modal.classList.add('hidden');
}

// ---- Settlement Modal ----
function renderSettlementModal(r, settlement) {
  const modal = $('settlement-modal');
  const isFinal = r.status === 'finished';
  const customRenderer = getActiveRenderer(r);

  if (customRenderer && typeof customRenderer.renderSettlement === 'function') {
    const view = customRenderer.renderSettlement(r, settlement);
    $('settle-title').textContent = view.title;
    $('settle-subtitle').textContent = view.subtitle;
    $('settle-body').innerHTML = view.bodyHtml;
  } else {
    renderMahjongSettlementBody(r, settlement, isFinal);
  }

  const footer = $('settle-footer');
  const mySeatObj = r.seats[r.mySeat];
  const isHost = state.user && r.hostUserId === state.user.id;
  if (isFinal) {
    footer.innerHTML = `
      <button id="btn-settle-leave" class="btn">返回大厅</button>
      ${isHost ? '<button id="btn-settle-restart" class="btn btn-gold">再来一局</button>' : ''}
    `;
    $('btn-settle-leave').addEventListener('click', () => {
      state.ws.send({ type: 'LEAVE_ROOM', roomCode: r.code });
    });
    $('btn-settle-restart')?.addEventListener('click', () => {
      state.ws.send({ type: 'RESTART_MATCH' });
    });
  } else {
    const waitingHumans = r.seats.filter((s) => s && !s.isBot && !s.readyNext).length;
    footer.innerHTML = `
      <span style="font-size:12px; color:var(--text-muted); align-self:center;">
        ${mySeatObj?.readyNext ? `已准备，等待其余 ${waitingHumans} 位玩家...` : '点击继续进入下一局'}
      </span>
      <button id="btn-settle-end-early" class="btn btn-danger">提前结束本场</button>
      <button id="btn-settle-next" class="btn btn-gold" ${mySeatObj?.readyNext ? 'disabled' : ''}>
        ${mySeatObj?.readyNext ? '已准备下一局' : '准备下一局'}
      </button>
    `;
    $('btn-settle-end-early').addEventListener('click', () => {
      SoundFX.playClick();
      state.endConfirmOpen = true;
      renderEndMatchModal(state.room);
    });
    $('btn-settle-next').addEventListener('click', () => {
      SoundFX.playClick();
      state.ws.send({ type: 'NEXT_ROUND' });
    });
  }

  modal.classList.remove('hidden');
}

function renderMahjongSettlementBody(r, settlement, isFinal) {
  if (isFinal && r.earlyEnded) {
    $('settle-title').textContent = `整场战报（提前结束 · 已完 ${r.completedRounds ?? 0}/${r.totalRounds} 局）`;
    $('settle-subtitle').textContent =
      settlement.endReason === 'ended_early' ? '当前未完小局作废，保留累计战绩' : '提前结束本场';
  } else {
    $('settle-title').textContent = isFinal
      ? `整场战报（共 ${r.totalRounds} 局）`
      : `第 ${settlement.roundNumber} 局结算`;
    if (settlement.endReason === 'wall_empty') {
      $('settle-subtitle').textContent =
        r.rules?.variant === 'wuhan' ? '荒庄流局（连庄）' : '流局查叫结算';
    } else if (settlement.endReason === 'hu') {
      $('settle-subtitle').textContent = settlement.isJinDing ? '本局结束 · 金顶！' : '本局胡牌结算';
    } else {
      $('settle-subtitle').textContent = '血战到底结束';
    }
  }

  const seatName = (s) => escapeHtml(r.seats[s]?.nickname || `座位${s + 1}`);
  const isWuhan = r.rules?.variant === 'wuhan' || settlement.variantId === 'wuhan';

  const playerRows = settlement.players
    .map((p) => {
      const seatObj = r.seats[p.seat];
      const deltaClass = p.delta > 0 ? 'score-pos' : p.delta < 0 ? 'score-neg' : '';
      const deltaText = p.delta > 0 ? `+${p.delta}` : String(p.delta);
      const winMethod = p.winInfo?.isZimo ? '自摸' : p.winInfo?.isQiangGang ? '抢杠胡' : '接炮';
      const winPrefix = isWuhan ? '' : `${p.winOrder}胡 · `;
      const winExtras = [
        p.winInfo?.isJinDing ? '<span class="badge badge-gold">金顶</span>' : '',
        isWuhan && p.winInfo ? `<span class="badge">${p.winInfo.isHard ? '硬胡' : '软胡'}</span>` : '',
      ].join('');
      const winDesc = p.hasWon && p.winInfo
        ? `<span class="badge badge-gold">${winPrefix}${winMethod} · ${p.winInfo.fan}番</span>
           ${winExtras}
           <span style="font-size:12px; color:#b8f0d8;">${(p.winInfo.patterns || []).map((x) => (x.guai ? `<span class="guai-pattern">🎲${escapeHtml(x.name)}</span>` : x.skill ? `<span class="skill-pattern">⚡${escapeHtml(x.name)}</span>` : escapeHtml(x.name))).join(' + ')}</span>`
        : '<span class="badge">未胡</span>';

      const kaiKouTag =
        isWuhan && p.kaiKouCount > 0
          ? `<span class="kaikou-tag">${r.rules?.fanMode === 'koukou' || p.kaiKouCount > 1 ? `开口×${p.kaiKouCount}` : '已开口'}</span>`
          : '';

      const tilesHtml =
        p.hasWon && p.winInfo
          ? `${(p.winInfo.concealedHand || []).map((t) => `<div class="mj-tile mini-tile ${settlement.laiziTile && t === settlement.laiziTile ? 'laizi-tile' : ''}">${renderTileSvg(t)}</div>`).join('')}
             <div class="mj-tile mini-tile ${settlement.laiziTile && p.winInfo.winTile === settlement.laiziTile ? 'laizi-tile' : ''}" style="margin-left:10px; outline:2px solid var(--gold);">${renderTileSvg(p.winInfo.winTile)}</div>`
          : (p.hand || []).map((t) => `<div class="mj-tile mini-tile ${settlement.laiziTile && t === settlement.laiziTile ? 'laizi-tile' : ''}">${renderTileSvg(t)}</div>`).join('');

      return `
        <div class="settle-player-row">
          <div class="settle-row-top">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong>${seatName(p.seat)}</strong>
              ${p.voidSuit ? `<span class="void-tag">缺${SUIT_NAMES[p.voidSuit]}</span>` : ''}
              ${kaiKouTag}
              ${winDesc}
            </div>
            <div style="display:flex; align-items:center; gap:12px;">
              <span class="${deltaClass}" style="font-size:16px;">本局 ${deltaText}</span>
              <span style="font-size:13px; color:var(--gold-soft);">总分 ${seatObj?.totalScore ?? 0}</span>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            ${renderMeldsHtml(p.melds, p.bonusGangs, settlement)}
            <div style="display:flex; gap:2px; flex-wrap:wrap; align-items:center;">
              ${tilesHtml}
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  // Special transfers summary (刮风下雨 / 查花猪 / 查大叫 / 退税 / 武汉皮子赖子金顶承包)
  const specialNotes = [];
  if (!isFinal && settlement.nextDealerSeat !== undefined) {
    specialNotes.push(`🀄 下局庄家：${seatName(settlement.nextDealerSeat)}`);
  }
  for (const n of settlement.notes || []) {
    const formatted = escapeHtml(n).replace(/座位(\d+)/g, (_, idx) => seatName(Number(idx) - 1));
    specialNotes.push(formatted);
  }
  for (const hz of settlement.huaZhuList || []) {
    specialNotes.push(`🐷 查花猪：${seatName(hz.fromSeat)} 赔给 ${seatName(hz.toSeat)} ${hz.amount} 分`);
  }
  for (const cj of settlement.chaJiaoList || []) {
    specialNotes.push(`📣 查大叫：${seatName(cj.fromSeat)} 赔给 ${seatName(cj.toSeat)} ${cj.amount} 分（${cj.fan}番）`);
  }
  for (const ts of settlement.tuiShuiList || []) {
    specialNotes.push(`💸 退税：${seatName(ts.fromSeat)} 退还 ${seatName(ts.toSeat)} 杠钱 ${ts.amount} 分`);
  }

  const notesHtml = specialNotes.length
    ? `<div style="background:rgba(230,184,92,0.1); border:1px solid rgba(230,184,92,0.3); border-radius:10px; padding:10px 12px; font-size:12px; margin-bottom:10px;">
        ${specialNotes.map((n) => `<div>${n}</div>`).join('')}
      </div>`
    : '';

  $('settle-body').innerHTML = `${notesHtml}${playerRows}`;
}

// ---- Chat & Live Table Overlays ----
function updateChatUnreadBadge() {
  const badge = $('chat-unread-badge');
  if (!badge) return;
  if (state.unreadChatCount > 0 && !state.chatOpen) {
    badge.textContent = state.unreadChatCount > 99 ? '99+' : String(state.unreadChatCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function clearTableOverlays() {
  for (const timer of state.bubbleTimers.values()) {
    clearTimeout(timer);
  }
  state.bubbleTimers.clear();
  clearPropBursts();
  closePropPicker();
  state.propStage?.clear();
  clearInterval(state.endVoteTimer);
  state.endVoteTimer = null;
  state.endConfirmOpen = false;
  $('end-match-modal')?.classList.add('hidden');
  for (const pos of ['top', 'left', 'right', 'bottom']) {
    const bSlot = $(`chat-bubble-${pos}`);
    if (bSlot) bSlot.innerHTML = '';
    const sSlot = $(`score-pop-${pos}`);
    if (sSlot) sSlot.innerHTML = '';
  }
  const feed = $('table-live-chat-feed');
  if (feed) feed.innerHTML = '';
  state.unreadChatCount = 0;
  state.openSkillInstanceId = null;
  state.skillTargetSeat = null;
  state.skillGiveTile = null;
  state.lastPrivateSkillNoteSeq = 0;
  $('skill-cast-popover')?.classList.add('hidden');
  getActiveRenderer()?.reset?.();
  updateChatUnreadBadge();
}

// ---- Interactive Props Picker & Spam Throw ----
function stopPropHold() {
  if (state.propHoldDelayTimer) {
    clearTimeout(state.propHoldDelayTimer);
    state.propHoldDelayTimer = null;
  }
  if (state.propHoldRepeatTimer) {
    clearInterval(state.propHoldRepeatTimer);
    state.propHoldRepeatTimer = null;
  }
}

function clearPropBursts() {
  stopPropHold();
  for (const timer of state.propBurstTimers) {
    clearTimeout(timer);
  }
  state.propBurstTimers.clear();
}

function closePropPicker() {
  stopPropHold();
  state.propPickerOpen = false;
  $('prop-picker-popover')?.classList.add('hidden');
}

function getOpponentSeatEntries(room = state.room) {
  if (!room || !Array.isArray(room.seats)) return [];
  const renderer = getActiveRenderer(room);
  if (renderer && typeof renderer.getOpponentSeatEntries === 'function') {
    return renderer.getOpponentSeatEntries(room);
  }
  const mySeat = room.mySeat;
  const seatCount = room.seats.length || 4;
  const labelsByCount = {
    2: [[1, '对手']],
    3: [[1, '下家'], [2, '上家']],
    4: [[1, '下家'], [2, '对家'], [3, '上家']],
  };
  const relList = labelsByCount[seatCount] || Array.from({ length: seatCount - 1 }, (_, i) => [i + 1, `座位${((mySeat + i + 1) % seatCount) + 1}`]);
  const entries = [];
  for (const [offset, posLabel] of relList) {
    const sIdx = (mySeat + offset) % seatCount;
    const seatObj = room.seats[sIdx];
    if (seatObj) {
      entries.push({
        seat: sIdx,
        posLabel,
        nickname: seatObj.nickname,
      });
    }
  }
  return entries;
}

function renderPropTargetBar(force = false) {
  const bar = $('prop-target-bar');
  if (!bar) return;
  const opponents = getOpponentSeatEntries();
  if (opponents.length === 0) {
    if (force || state.propLastTargetKey !== 'empty') {
      bar.innerHTML = '<span style="font-size:12px; color:var(--text-muted);">暂无可互动牌友</span>';
      state.propLastTargetKey = 'empty';
    }
    return;
  }

  const validSeatSet = new Set(opponents.map((o) => o.seat));
  if (state.propTargetSeat !== 'all' && !validSeatSet.has(Number(state.propTargetSeat))) {
    state.propTargetSeat = opponents[0].seat;
  }

  const sig = `${opponents.map((o) => `${o.seat}:${o.nickname}`).join('|')}@${state.propTargetSeat}`;
  if (!force && state.propLastTargetKey === sig) return;
  state.propLastTargetKey = sig;

  const pills = opponents
    .map((o) => {
      const isActive = state.propTargetSeat !== 'all' && Number(state.propTargetSeat) === o.seat;
      return `<button type="button" class="prop-target-pill ${isActive ? 'active' : ''}" data-prop-target="${o.seat}">
        <span class="prop-target-pos">${o.posLabel}</span>
        <span class="prop-target-name">${escapeHtml(o.nickname)}</span>
      </button>`;
    })
    .join('');

  const allActive = state.propTargetSeat === 'all';
  bar.innerHTML = `${pills}<button type="button" class="prop-target-pill prop-target-all ${allActive ? 'active' : ''}" data-prop-target="all">全桌狂扔</button>`;
}

function openPropPicker(targetSeat = null, anchorEl = null) {
  const popover = $('prop-picker-popover');
  if (!popover || !state.room) return;

  if (state.chatOpen) {
    state.chatOpen = false;
    $('table-chat-drawer')?.classList.add('hidden');
  }
  closeSkillCastPopover();

  if (targetSeat !== null && targetSeat !== undefined) {
    state.propTargetSeat = targetSeat === 'all' ? 'all' : Number(targetSeat);
  }
  state.propPickerOpen = true;
  renderPropTargetBar(true);

  popover.style.left = '';
  popover.style.top = '';
  popover.style.right = '';
  popover.style.bottom = '';
  popover.classList.remove('hidden');

  if (anchorEl && window.innerWidth > 780 && window.innerHeight > 540) {
    const ar = anchorEl.getBoundingClientRect();
    const pw = popover.offsetWidth || 320;
    const ph = popover.offsetHeight || 220;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left;
    let top;
    if (ar.left < vw * 0.3) {
      left = ar.right + 10;
      top = ar.top;
    } else if (ar.right > vw * 0.7) {
      left = ar.left - pw - 10;
      top = ar.top;
    } else {
      left = ar.left + ar.width / 2 - pw / 2;
      top = ar.bottom + 10;
    }
    left = Math.max(12, Math.min(vw - pw - 12, left));
    top = Math.max(12, Math.min(vh - ph - 12, top));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.style.right = 'auto';
    popover.style.bottom = 'auto';
  }
}

function sendSingleProp(targetSeat, propId) {
  if (!state.room || !state.ws) return;
  const idx = Number(targetSeat);
  if (!Number.isInteger(idx) || idx === state.room.mySeat || !state.room.seats[idx]) return;
  state.ws.send({ type: 'THROW_PROP', targetSeat: idx, propId });
}

function triggerPropThrow(propId) {
  if (!state.room) return;
  const opponents = getOpponentSeatEntries();
  if (opponents.length === 0) return;

  let targets;
  if (state.propTargetSeat === 'all') {
    targets = opponents.map((o) => o.seat);
  } else {
    const chosen = Number(state.propTargetSeat);
    const valid = opponents.some((o) => o.seat === chosen);
    if (!valid) {
      state.propTargetSeat = opponents[0].seat;
      renderPropTargetBar(true);
    }
    targets = [Number(state.propTargetSeat)];
  }

  hapticImpact('LIGHT');
  const burst = state.propBurstCount || 1;
  for (let i = 0; i < burst; i += 1) {
    targets.forEach((tSeat, tIdx) => {
      const delay = i * 70 + tIdx * 35;
      if (delay === 0) {
        sendSingleProp(tSeat, propId);
      } else {
        const timerId = setTimeout(() => {
          state.propBurstTimers.delete(timerId);
          sendSingleProp(tSeat, propId);
        }, delay);
        state.propBurstTimers.add(timerId);
      }
    });
  }
}

function renderPropItemsGrid() {
  const grid = $('prop-items-grid');
  if (!grid) return;
  grid.innerHTML = PROP_CATALOG.map(
    (p) => `
      <button type="button" class="prop-item-btn prop-tone-${p.tone}" data-prop-id="${p.id}" title="${escapeHtml(p.name)}（点击或长按狂扔）">
        <img class="prop-item-img" src="${p.icon}" alt="${escapeHtml(p.name)}" draggable="false" />
        <span class="prop-item-name">${escapeHtml(p.name)}</span>
      </button>
    `
  ).join('');

  grid.querySelectorAll('.prop-item-btn').forEach((btn) => {
    const propId = btn.dataset.propId;
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      stopPropHold();
      btn.classList.add('pressed');
      triggerPropThrow(propId);
      state.propHoldDelayTimer = setTimeout(() => {
        state.propHoldRepeatTimer = setInterval(() => {
          triggerPropThrow(propId);
        }, 120);
      }, 260);
    });

    const endPress = () => {
      btn.classList.remove('pressed');
      stopPropHold();
    };
    btn.addEventListener('pointerup', endPress);
    btn.addEventListener('pointercancel', endPress);
    btn.addEventListener('pointerleave', endPress);

    btn.addEventListener('click', (e) => {
      if (e.detail === 0) {
        triggerPropThrow(propId);
      }
    });
  });
}

function showSeatChatBubble(msg) {
  if (!state.room) return;
  const pos = visualPosForSeat(msg.seat, state.room.mySeat);
  const slot = $(`chat-bubble-${pos}`);
  if (!slot) return;

  const existing = state.bubbleTimers.get(pos);
  if (existing) clearTimeout(existing);

  slot.innerHTML = `
    <div class="chat-bubble">
      <div class="chat-bubble-sender">${escapeHtml(msg.nickname)}</div>
      <div>${escapeHtml(msg.text)}</div>
    </div>
  `;

  const timer = setTimeout(() => {
    const bubble = slot.querySelector('.chat-bubble');
    if (bubble) bubble.classList.add('fading');
    const clearTimer = setTimeout(() => {
      slot.innerHTML = '';
      state.bubbleTimers.delete(pos);
    }, 360);
    state.bubbleTimers.set(pos, clearTimer);
  }, 5200);
  state.bubbleTimers.set(pos, timer);
}

function pushLiveChatFeed(msg) {
  const feed = $('table-live-chat-feed');
  if (!feed) return;
  const seatObj = typeof msg.seat === 'number' && msg.seat >= 0 ? state.room?.seats?.[msg.seat] : null;
  const dotColor = msg.isSystem ? '#e6b85c' : (seatObj?.avatarColor || '#5ee2ad');

  const pill = document.createElement('div');
  pill.className = 'live-chat-pill';
  pill.innerHTML = `
    <span class="live-chat-dot" style="background:${dotColor};"></span>
    <span><strong>${escapeHtml(msg.isSystem ? '系统' : msg.nickname)}:</strong> ${escapeHtml(msg.text)}</span>
  `;
  feed.appendChild(pill);
  while (feed.children.length > 3) {
    feed.removeChild(feed.firstElementChild);
  }
  setTimeout(() => {
    pill.classList.add('fading');
    setTimeout(() => pill.remove(), 400);
  }, 6000);
}

function spawnScorePop(pos, delta) {
  const slot = $(`score-pop-${pos}`);
  if (!slot || !delta) return;
  const el = document.createElement('div');
  el.className = `score-pop ${delta > 0 ? 'pos' : 'neg'}`;
  el.textContent = delta > 0 ? `+${delta}` : String(delta);
  slot.appendChild(el);
  setTimeout(() => el.remove(), 1650);
}

// ---- Skill Mahjong Helpers ----
function triggerSeatHitShake(seatIdx, cls = 'seat-hit-shake') {
  if (!state.room) return;
  const plate = document.querySelector(`.seat-plate[data-seat="${seatIdx}"]`);
  if (!plate) return;
  plate.classList.remove('seat-hit-shake', 'seat-hit-boom');
  // 强制重排以重新播放动画
  void plate.offsetWidth;
  plate.classList.add(cls);
  setTimeout(() => plate.classList.remove(cls), 520);
}

function closeSkillCastPopover() {
  state.openSkillInstanceId = null;
  state.skillTargetSeat = null;
  state.skillGiveTile = null;
  const pop = $('skill-cast-popover');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
  }
}

function getSkillDefFromView(g, skillId) {
  return (g?.skillState?.catalog || []).find((s) => s.id === skillId) || null;
}

function renderSkillHandBar(r, g) {
  const bar = $('skill-hand-bar');
  if (!bar) return;
  const sk = g?.skillState;
  if (!sk || !Array.isArray(sk.mySkills)) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    closeSkillCastPopover();
    return;
  }

  if (state.openSkillInstanceId && !sk.mySkills.some((s) => s.instanceId === state.openSkillInstanceId)) {
    closeSkillCastPopover();
  }

  if (sk.mySkills.length === 0) {
    bar.innerHTML = '<span class="skill-bar-empty">本局技能牌已全部用完</span>';
    bar.classList.remove('hidden');
    return;
  }

  const label = sk.canCastNow
    ? '<span class="skill-bar-hint ready">⚡ 技能（可发动 1 张）</span>'
    : sk.skillUsedThisTurn && g.phase === 'PLAYING' && g.currentTurnSeat === r.mySeat
      ? '<span class="skill-bar-hint">本回合已用技能</span>'
      : '<span class="skill-bar-hint">我的技能牌</span>';

  const cardsHtml = sk.mySkills
    .map((entry) => {
      const def = getSkillDefFromView(g, entry.skillId);
      if (!def) return '';
      const isSelected = state.openSkillInstanceId === entry.instanceId;
      const cls = [
        'skill-card-btn',
        `tone-${def.tone || 'nasty'}`,
        entry.canCast ? 'castable' : 'dimmed',
        def.passive ? 'passive' : '',
        isSelected ? 'selected' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const tag = def.passive ? '被动' : entry.canCast ? '可用' : '';
      return `<button type="button" class="${cls}" data-skill-inst="${escapeHtml(entry.instanceId)}" title="${escapeHtml(def.desc)}">
        <span class="skill-card-icon">${escapeHtml(def.icon)}</span>
        <span class="skill-card-name">${escapeHtml(def.name)}</span>
        ${tag ? `<span class="skill-card-badge">${tag}</span>` : ''}
      </button>`;
    })
    .join('');

  bar.innerHTML = `${label}<div class="skill-cards-row">${cardsHtml}</div>`;
  bar.classList.remove('hidden');

  bar.querySelectorAll('[data-skill-inst]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      SoundFX.playSelect();
      const instId = btn.dataset.skillInst;
      if (state.openSkillInstanceId === instId) {
        closeSkillCastPopover();
      } else {
        closePropPicker();
        if (state.chatOpen) {
          state.chatOpen = false;
          $('table-chat-drawer')?.classList.add('hidden');
        }
        state.openSkillInstanceId = instId;
        state.skillTargetSeat = null;
        state.skillGiveTile = null;
        const entry = sk.mySkills.find((s) => s.instanceId === instId);
        if (entry?.validTargets?.length > 0) {
          state.skillTargetSeat = entry.validTargets[0];
        }
        renderSkillCastPopover(state.room, state.room?.game);
        renderSkillHandBar(state.room, state.room?.game);
      }
    });
  });
}

function renderSkillCastPopover(r, g) {
  const pop = $('skill-cast-popover');
  if (!pop) return;
  const sk = g?.skillState;
  if (!sk || !state.openSkillInstanceId) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
    return;
  }

  const entry = (sk.mySkills || []).find((s) => s.instanceId === state.openSkillInstanceId);
  const def = entry ? getSkillDefFromView(g, entry.skillId) : null;
  if (!entry || !def) {
    closeSkillCastPopover();
    return;
  }

  const needsOpp = def.targetType === 'opponent' || def.targetType === 'opponent_and_tile';
  const needsTile = def.targetType === 'self_tile' || def.targetType === 'opponent_and_tile';
  const validTargets = entry.validTargets || [];
  if (needsOpp && validTargets.length > 0 && !validTargets.includes(Number(state.skillTargetSeat))) {
    state.skillTargetSeat = validTargets[0];
  }

  const selfHand = g.players[r.mySeat]?.hand || [];
  if (needsTile && state.skillGiveTile && !selfHand.includes(state.skillGiveTile)) {
    state.skillGiveTile = null;
  }

  const targetSection = needsOpp
    ? `<div class="skill-pop-section">
         <span class="skill-pop-label">选择目标对手：</span>
         <div class="skill-pop-targets">
           ${
             validTargets.length > 0
               ? validTargets
                   .map((tSeat) => {
                     const active = Number(state.skillTargetSeat) === tSeat;
                     const name = r.seats[tSeat]?.nickname || `座位${tSeat + 1}`;
                     const rel = ['自己', '下家', '对家', '上家'][(((tSeat - r.mySeat) % 4) + 4) % 4];
                     return `<button type="button" class="skill-target-btn ${active ? 'active' : ''}" data-sk-target="${tSeat}">${rel}·${escapeHtml(name)}</button>`;
                   })
                   .join('')
               : '<span style="font-size:11px; color:var(--text-muted);">当前没有符合条件的目标</span>'
           }
         </div>
       </div>`
    : '';

  // 按牌面去重或按手牌列出，方便挑选要塞出/换出的牌
  const uniqueTiles = [];
  const seen = new Set();
  for (const t of selfHand) {
    if (seen.has(t)) continue;
    seen.add(t);
    uniqueTiles.push(t);
  }
  const tileSection = needsTile
    ? `<div class="skill-pop-section">
         <span class="skill-pop-label">${def.id === 'god_draw' ? '选择塞回牌墙的废牌：' : '选择塞给对手的牌：'}</span>
         <div class="skill-pop-tiles">
           ${uniqueTiles
             .map(
               (t) => `<button type="button" class="skill-tile-pick ${state.skillGiveTile === t ? 'active' : ''}" data-sk-tile="${t}" title="${escapeHtml(tileLabel(t))}">
                 <div class="mj-tile mini-tile">${renderTileSvg(t)}</div>
               </button>`
             )
             .join('')}
         </div>
       </div>`
    : '';

  const readyToCast =
    entry.canCast &&
    (!needsOpp || validTargets.includes(Number(state.skillTargetSeat))) &&
    (!needsTile || Boolean(state.skillGiveTile));

  const castBtnHtml = def.passive
    ? '<span class="badge badge-gold">被动技能：被单体技选中时自动弹反</span>'
    : `<button type="button" id="btn-skill-confirm-cast" class="btn btn-sm btn-gold" ${readyToCast ? '' : 'disabled'}>
         ${entry.canCast ? '立即发动！' : '当前不可发动'}
       </button>`;

  pop.innerHTML = `
    <div class="skill-pop-head">
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <span style="font-size:18px;">${escapeHtml(def.icon)}</span>
        <strong style="color:var(--gold-soft); font-size:14px;">${escapeHtml(def.name)}</strong>
        ${def.reflectable ? '<span class="badge badge-red" style="font-size:10px;">可被反弹</span>' : ''}
      </div>
      <button type="button" id="btn-skill-pop-close" class="btn btn-sm" style="padding:2px 8px;">✕</button>
    </div>
    <div class="skill-pop-desc">${escapeHtml(def.desc)}</div>
    ${targetSection}
    ${tileSection}
    <div class="skill-pop-foot">
      <span class="skill-pop-status">${entry.canCast ? '发动后仍可正常出牌/胡牌' : def.passive ? '留手里自动生效' : '需轮到你摸牌后（每回合限 1 张）'}</span>
      ${castBtnHtml}
    </div>
  `;
  pop.classList.remove('hidden');

  $('btn-skill-pop-close')?.addEventListener('click', () => closeSkillCastPopover());
  pop.querySelectorAll('[data-sk-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      SoundFX.playSelect();
      state.skillTargetSeat = Number(btn.dataset.skTarget);
      renderSkillCastPopover(state.room, state.room?.game);
    });
  });
  pop.querySelectorAll('[data-sk-tile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      SoundFX.playSelect();
      state.skillGiveTile = btn.dataset.skTile;
      renderSkillCastPopover(state.room, state.room?.game);
    });
  });
  $('btn-skill-confirm-cast')?.addEventListener('click', () => {
    if (!readyToCast) return;
    SoundFX.playClick();
    hapticImpact('MEDIUM');
    const action = { type: 'CAST_SKILL', instanceId: entry.instanceId };
    if (needsOpp) action.targetSeat = Number(state.skillTargetSeat);
    if (needsTile) action.giveTile = state.skillGiveTile;
    closeSkillCastPopover();
    state.ws.send({ type: 'GAME_ACTION', action });
  });
}

function renderChatLogs() {
  const logs = state.room?.chatHistory || [];
  const html = logs
    .map((m) =>
      m.isSystem
        ? `<div class="chat-line sys">[系统] ${escapeHtml(m.text)}</div>`
        : `<div class="chat-line"><strong>${escapeHtml(m.nickname)}:</strong> ${escapeHtml(m.text)}</div>`
    )
    .join('');

  for (const id of ['wait-chat-log', 'table-chat-log']) {
    const el = $(id);
    if (el) {
      el.innerHTML = html;
      el.scrollTop = el.scrollHeight;
    }
  }
}

const RULES_HELP_HTML = {
  doudizhu: `
    <p><strong>1. 基础规则（3 人 54 张牌）：</strong>使用一副完整扑克牌（52 张 + 大小王）。每局每人发 <strong>17 张</strong>，留 <strong>3 张底牌</strong>。默认采用<strong>叫地主 / 抢地主</strong>模式：由<strong>庄家先喊</strong>「叫地主 / 不叫」，有人叫地主后其余未放弃玩家依次「抢地主 / 不抢」，若有人抢则首叫者获得一次最终回抢机会；每次抢地主倍数 <strong>×2</strong>（也可在建房时切换为 1/2/3 分叫分模式）。地主亮出并收走 3 张底牌（共 20 张）后先出牌。</p>
    <p><strong>2. 牌点大小与合法牌型：</strong>大王 &gt; 小王 &gt; 2 &gt; A &gt; K &gt; Q &gt; J &gt; 10 &gt; … &gt; 3。支持<strong>单张、对子、三张、三带一、三带二、顺子（5~12张，不含2和王）、连对（3对起）、飞机（纯飞机 / 飞机带单 / 飞机带对）、四带二（可配）、炸弹、王炸</strong>。</p>
    <p><strong>3. 翻倍机制：</strong>每次<strong>抢地主</strong>、每个<strong>炸弹</strong>或<strong>王炸</strong>均使本局倍数 <strong>×2</strong>；地主获胜且农民一张未出触发<strong>春天（×2）</strong>；农民获胜且地主仅出一手触发<strong>反春天（×2）</strong>；开启加倍环节时，选择加倍的一方结算再 <strong>×2</strong>（受封顶倍数限制）。</p>
    <p><strong>4. 结算方式：</strong>先出完手牌的一方立即获胜。地主胜时两名农民各赔付 <code>底分 × 有效倍数</code> 给地主；农民胜时地主分别赔付给两名农民，严格零和结算。</p>
    <p><strong>5. 快捷操作：</strong>支持点击单选与<strong>手指/鼠标滑动连选</strong>；桌面快捷键：<code>Enter</code> 出牌、<code>H</code> 循环提示、<code>Space</code> 不出、<code>Esc</code> 清空所选。</p>
  `,
  doudizhu4: `
    <p><strong>1. 基础规则（4 人两副牌 108 张）：</strong>使用两副完整扑克牌（共 108 张，含 2 张大王 + 2 张小王）。每局每人发 <strong>25 张</strong>，留 <strong>8 张底牌</strong>，<strong>1 名地主 vs 3 名农民</strong>，地主收底牌后共 33 张手牌。</p>
    <p><strong>2. 多级炸弹 &amp; 四王天王炸：</strong>支持 <strong>4 张、5 张、6 张、7 张、8 张</strong>同点数炸弹，张数越多越大（8炸 &gt; 7炸 &gt; 6炸 &gt; 5炸 &gt; 4炸），张数相同再比点数；<strong>四张王（2大王+2小王）</strong>为<strong>天王炸</strong>，全场最大压过一切！双大王、双小王可作普通对子打出。</p>
    <p><strong>3. 带牌与翻倍：</strong>标准四人规则支持<strong>三带二、飞机带对、顺子、连对</strong>（建房时也可开启兼容三带一模式）。翻倍阶梯：<strong>4/5 炸 ×2</strong>、<strong>6/7 炸 ×4</strong>、<strong>8 炸 ×8</strong>、<strong>天王炸 ×8</strong>，另叠加抢地主、春天/反春天与加倍。</p>
    <p><strong>4. 结算方式：</strong>其余 3 家连续不出则上手重新领出。地主胜收 3 位农民、农民胜由地主分别赔付 3 位农民，严格零和结算。</p>
  `,
  doudizhu4_ally: `
    <p><strong>1. 基础规则（4 人单副牌 54 张 · 找朋友）：</strong>只使用<strong>一副标准 54 张扑克牌</strong>（含大小王），每人发 <strong>12 张</strong>，留 <strong>6 张底牌</strong>。叫/抢地主确定地主后，地主收走 6 张底牌（共 18 张）。</p>
    <p><strong>2. 地主喊队友（暗庄 2v2 / 独打 1v3）：</strong>地主从 54 张牌中<strong>指定一张牌作为「盟友牌」</strong>（如大王、黑桃2、红桃A），谁手里持有该牌即为<strong>地主的暗队友</strong>！打出盟友牌之前，只有队友本人知道自己身份，全桌其余人（含地主）均未知；一旦盟友打出这张牌，全桌立刻揭晓 <strong>2v2 阵营</strong>！若开启独打规则，地主也可直接选<strong>明牌独打 1v3（倍数 ×2）</strong>或暗喊自己手里已有的牌打隐藏 1v3。</p>
    <p><strong>3. 牌型与走牌：</strong>沿用经典单副牌 54 张全部斗地主牌型（单张、对子、三带一/二、顺子、连对、飞机、四带二、炸弹、王炸）；4 人局其余 3 家连过由上手自由领出，<strong>任意一方阵营有人先出完手牌即全阵营获胜</strong>。</p>
    <p><strong>4. 结算与翻倍：</strong>炸弹/王炸、抢地主、春天/反春天、独打与加倍均可翻倍（受封顶限制）。2v2 按胜负两阵营两两配对严格零和结算，1v3 独打由地主与三位农民逐一结算。</p>
  `,
  texasholdem: `
    <p><strong>1. 基础规则（无限注 2~6 人桌）：</strong>使用 52 张标准扑克牌（无大小王）。每位玩家发 <strong>2 张暗底牌</strong>，桌面依次翻出 <strong>3 张翻牌（Flop）→ 1 张转牌（Turn）→ 1 张河牌（River）</strong>共 5 张公共牌，从 7 张牌中组合最强 5 张牌比大小。</p>
    <p><strong>2. 盲注与行动顺序：</strong>庄家钮（<code>D</code>）左手边为小盲（<code>SB</code>）与大盲（<code>BB</code>），2 人单挑时庄家兼任小盲。每轮可选<strong>弃牌、过牌、跟注、加注（自由滑块/快捷底池比例）或全下（ALL-IN）</strong>。</p>
    <p><strong>3. 牌型从大到小：</strong><strong>皇家同花顺 &gt; 同花顺 &gt; 四条 &gt; 葫芦 &gt; 同花 &gt; 顺子（含A2345） &gt; 三条 &gt; 两对 &gt; 一对 &gt; 高牌</strong>。界面会实时提示您当前成牌牌型。</p>
    <p><strong>4. 边池与结算：</strong>支持多人全下自动拆算<strong>主池 / 边池</strong>与全下跑马连续发牌；牌力相同平分底池（奇数筹码归庄家左手边起最近赢家），每手严格零和计入房间总分。快捷键：<code>F</code> 弃牌、<code>C</code> 过牌/跟注、<code>R</code> 确认加注。</p>
  `,
  hupai: `
    <p><strong>1. 基础规则（3~6 人心理博弈）：</strong>整副牌均分给所有玩家（默认 54 张且<strong>大小王作万能牌</strong>，也可切换 52 张无王模式）。先清空手牌并通过终局检验的玩家获胜！</p>
    <p><strong>2. 领出与跟出（可真可唬）：</strong>领出玩家选 <strong>1~4 张</strong>（可配最多 6 张）牌<strong>背面朝上扣入牌堆</strong>，并公开声明一个点数（如「3 张 Q」）。可以全出真牌，也可以夹带杂牌甚至全假牌<strong>唬人</strong>！下家可继续扣牌跟出同一声明点数，或选<strong>过牌</strong>；若其余人全部过牌，牌堆安全作废移出，由最后出牌者重新领出。</p>
    <p><strong>3. 开牌抓唬（CHALLENGE）：</strong>任何时候轮到您表态，都可点击<strong>「不信！抓唬」</strong>翻开上家刚刚扣出的牌验真：</p>
    <p>· <strong>抓唬成功（含假牌）</strong>：吹牛者现形，必须收走中央<strong>全部牌堆</strong>，由抓唬者领出新一轮！<br/>· <strong>误抓好人（全是真牌/万能王）</strong>：质疑者自己收走全部牌堆，由清白者领出！</p>
    <p><strong>4. 终局验牌防偷跑：</strong>当玩家打出自己手里最后几张牌时，不会立刻判胜，其余玩家依次获得一次<strong>终局抓唬机会</strong>——抓到吹牛立刻收牌继续打，验真清白或全员放行即刻夺冠！快捷键：<code>Enter</code> 出牌、<code>Q</code> 抓唬、<code>Space</code> 过牌。</p>
  `,
  sichuan: `
    <p><strong>1. 血战到底：</strong>108张牌（万、筒、条各36张）。一家胡牌后牌局不结束，余下未胡玩家继续打，直到三家胡牌或牌墙摸完为止。</p>
    <p><strong>2. 换三张 &amp; 定缺：</strong>开局选3张同花色交换，随后每家定一门缺牌。打牌时手里只要还有定缺花色，必须先打出定缺牌（有缺必先打缺）。</p>
    <p><strong>3. 刮风下雨（即时结算）：</strong>暗杠（下雨）未胡三家各赔 2 倍底分；补杠（刮风）未胡三家各赔 1 倍底分；点杠由点杠者赔 2 倍底分。杠上炮触发<strong>呼叫转移</strong>，将该杠所得转给胡牌者。</p>
    <p><strong>4. 番型番数（2<sup>番</sup> × 底分）：</strong>平胡(0番)、碰碰胡(+1番)、金钩钓(+1番)、清一色(+2番)、七对(+2番)、全幺九(+2番)、将对/将七对(+3番)、龙七对(3番)、带根(+1番/根)、自摸/杠上花/杠上炮/抢杠胡/海底捞月/海底炮(+1番)、天胡(+3番)、地胡(+2番)。</p>
    <p><strong>5. 流局结算：</strong>牌墙摸完仍未分出三家胡时，依次执行<strong>查花猪</strong>（未打完缺牌赔满番）、<strong>查大叫</strong>（未听牌赔听牌家最大可能番）、<strong>退税</strong>（花猪及无叫家退还杠钱）。</p>
  `,
  wuhan: `
    <p><strong>1. 牌库与翻赖子：</strong>136张牌（万、筒、条 + 东南西北中发白）。每局发完牌翻出一张<strong>皮子</strong>，其下一张即为<strong>赖子</strong>（红中固定作为红中杠，不兼作赖子；白板皮子循环发财为赖子）。</p>
    <p><strong>2. 红中杠 / 皮子杠 / 赖子杠：</strong>红中、皮子、赖子在牌墙非空时不可直接打出，需亮杠补摸一张。红中杠 +1 番、皮子杠 +1 番、赖子杠 +2 番；明/补杠 +1 番，暗杠 +2 番。赖子可作万能牌（软胡），也可作自身本牌使用（硬胡 +1 番）。</p>
    <p><strong>3. 吃碰杠与起胡条件：</strong>支持下家吃牌、他家碰/杠（优先级：胡 &gt; 碰/杠 &gt; 吃）。默认需<strong>开口</strong>（吃/碰/明杠）才可胡牌（七对可门清）；<strong>屁胡</strong>需以 <strong>2/5/8</strong> 作将，大胡不限 258 将。</p>
    <p><strong>4. 大胡与番数（2<sup>总番</sup> × 底分）：</strong>清一色、风一色（乱风）、将一色（乱将）、碰碰胡、七对（硬豪华七对 +3 番）、全求人、杠上开花、抢杠胡、海底捞月各 <strong>+2 番</strong>；硬胡 +1 番、自摸 +1 番、点炮家额外 +1 番。结算时每位输家叠加其自身开口番与杠番独立算分，支持<strong>封顶</strong>与<strong>金顶</strong>（三家满封顶按 1.25 倍封顶结算）。</p>
    <p><strong>5. 承包与流局：</strong>抢杠胡由被抢杠者包胡；清一色/风一色/将一色/全求人若由某家喂满 3 口则由其<strong>三口承包</strong>。牌墙摸完无人胡则荒庄流局，不扣分并由庄家连庄。</p>
  `,
  guai: `
    <p><strong>1. 基础规则：</strong>完全沿用<strong>四川麻将·血战到底</strong>（108 张、换三张、定缺、刮风下雨、查花猪 / 查大叫 / 退税），番型与封顶同川麻。</p>
    <p><strong>2. 每局一条怪规则：</strong>每局开局时随机抽取一条，牌桌中央会一直显示。房主也可以在建房时选择「仅加番类」或固定某一条。</p>
    <p><strong>3. 加番类：</strong>💃七对狂欢（七对类 +2 番）、🎉碰碰大吉（碰碰胡 / 将对 / 金钩钓 +2 番）、🍀幸运牌（每有一张幸运牌 +1 番）、✂️断幺九（无 1、9 +2 番）、👑自摸为王（自摸 +2 番）、🌊绝地反击（牌墙≤16 张时胡牌 +2 番）、🩸一血奖励（首位胡牌 +2 番）。怪规则加番同样受封顶限制。</p>
    <p><strong>4. 变异类：</strong>🚫禁碰令（本局不能碰）、⛈️狂风暴雨（杠钱翻倍）、🚀封顶抬高（封顶 +2 番）、🎲命运定缺（系统为每家随机定缺）。</p>
  `,
  skill: `
    <p><strong>1. 基础规则：</strong>沿用<strong>四川麻将·血战到底</strong>（108 张、换三张、定缺、刮风下雨、查花猪 / 查大叫 / 退税）。</p>
    <p><strong>2. 技能抽牌与节奏：</strong>每局开局为每人随机抽取 <strong>2~5 张</strong>（默认 3 张）技能牌，仅自己可见。轮到自己摸牌后的出牌回合内，每回合最多主动释放 <strong>1 张</strong>技能牌（放完后仍正常出牌或胡牌）。</p>
    <p><strong>3. 单体恶心技（可被反弹符弹回）：</strong><br/>
      🔀强行改缺（改成对手手里最多的非缺花色）、🦝顺手牵羊（塞废牌换走对手好牌）、🤪手滑魔咒（下回合强制随机盲打）、🧊冰封跳过（跳过对手 1 回合）、🔒封口禁令（禁碰禁杠 2 回合）、👁️掀桌明牌（全桌围观对手手牌 2 回合）、🎯破产通缉（本局胡牌赔付全 ×2）、🥷顺手摸技（偷走对手 1 张技能牌）。</p>
    <p><strong>4. 全场搅局 / 增益 / 被动：</strong><br/>
      🌪️乾坤搅局（全桌各交 2 张牌混匀重发）、💸强收保护费（未胡对手各交 2 倍底分）、🌀逆转乾坤（反转逆/顺时针顺序）；<br/>
      🔮钦点神抽（废牌塞回牌墙，精准摸出最优神牌）、🔥狂暴加倍（本局胡牌 +2 番且个人封顶 +2，可叠加）；<br/>
      🪞反弹符（被动留在手里，遇单体恶心技自动消耗并弹回给施法者！）。</p>
  `,
};

function openRulesModal(variantId) {
  const id = variantId || state.room?.rules?.variant || state.publicConfig?.default_rules?.variant || DEFAULT_VARIANT_ID;
  const activeId = RULES_HELP_HTML[id] ? id : 'sichuan';
  $('rules-modal-tabs')?.querySelectorAll('[data-rules-tab]').forEach((btn) => {
    const isSel = btn.dataset.rulesTab === activeId;
    btn.classList.toggle('btn-gold', isSel);
  });
  $('rules-modal-body').innerHTML = RULES_HELP_HTML[activeId];
  $('rules-modal').classList.remove('hidden');
}

// ---- Rule Modal ----
function renderRuleModalVariantFields(variantId, values) {
  const v = getVariantMeta(state.publicConfig, variantId);
  renderRuleFields($('cfg-variant-fields'), v.ruleFields || [], values || v.defaultRules || {}, { idPrefix: 'cfg-rule-' });
  $('cfg-variant-desc').textContent = v.description || '';
}

function openRuleModal(mode, rules) {
  state.ruleModalMode = mode;
  const r = rules || state.publicConfig?.default_rules || {};
  const variantId = getVariantMeta(state.publicConfig, r.variant).id;
  state.ruleModalBaseRules = { ...r, variant: variantId };
  $('room-modal-title').textContent = mode === 'edit' ? '修改房间规则' : '创建牌桌';
  $('room-name-field').classList.toggle('hidden', mode === 'edit');
  $('btn-submit-room-cfg').textContent = mode === 'edit' ? '保存规则' : '立即创建';

  const variants = getVariantList(state.publicConfig);
  $('cfg-variant').innerHTML = variants
    .map((v) => {
      const label = v.subtitle ? `${v.name}·${v.subtitle}` : v.name;
      const seatTag = v.configurableSeats ? `默认${v.playerCount || 4}人·可配` : `${v.playerCount || 4}人`;
      return `<option value="${escapeHtml(v.id)}">${escapeHtml(label)}（${seatTag}）</option>`;
    })
    .join('');
  $('cfg-variant').value = variantId;
  $('cfg-variant-field').classList.toggle('hidden', variants.length <= 1);

  const selectedMeta = getVariantMeta(state.publicConfig, variantId);
  const nameSuffix = selectedMeta.roomDefaultSuffix || (selectedMeta.category === 'poker' ? '的棋牌桌' : '的麻将馆');
  $('cfg-room-name').value = state.user ? `${state.user.nickname}${nameSuffix}` : '';
  $('cfg-room-name').dataset.autoDefault = $('cfg-room-name').value;
  $('cfg-total-rounds').value = String(r.totalRounds || 8);
  $('cfg-timeout').value = String(r.turnTimeoutSec ?? 30);
  renderRuleModalVariantFields(variantId, r);

  $('create-room-modal').classList.remove('hidden');
}

// ---- History Modal ----
async function openHistoryModal() {
  $('history-modal').classList.remove('hidden');
  $('history-body').innerHTML = '<p style="color:var(--text-muted);">加载中...</p>';
  try {
    const data = await apiFetch('/api/history');
    if (!data.matches || data.matches.length === 0) {
      $('history-body').innerHTML = '<p style="color:var(--text-muted);">暂无历史对局记录。</p>';
      return;
    }
    $('history-body').innerHTML = data.matches
      .map((m) => {
        const dt = new Date(m.started_at).toLocaleString();
        const pList = (m.players || [])
          .map((p) => `${escapeHtml(p.nickname)}: <strong>${p.totalScore >= 0 ? '+' : ''}${p.totalScore}</strong>`)
          .join(' | ');
        return `
          <div class="settle-player-row">
            <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:4px;">
              <strong>${escapeHtml(m.room_name)}（${m.room_code}）</strong>
              <span style="color:var(--text-muted);">${dt} · ${m.rounds_completed}局</span>
            </div>
            <div style="font-size:12px; color:#d8eae1;">${pList}</div>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    $('history-body').innerHTML = `<p style="color:#ff9b94;">${escapeHtml(err.message)}</p>`;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// ---- Wire Event Listeners ----
function bindEvents() {
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));

  $('btn-guest-login').addEventListener('click', async () => {
    try {
      const data = await apiFetch('/api/auth/guest', {
        method: 'POST',
        body: JSON.stringify({ nickname: $('guest-nickname').value }),
      });
      finishAuth(data.user, data.token);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload = {
        username: $('auth-username').value,
        password: $('auth-password').value,
        ...(state.authMode === 'register' ? { nickname: $('auth-nickname').value } : {}),
      };
      const data = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      finishAuth(data.user, data.token);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    logoutLocal();
  });

  $('btn-refresh-rooms').addEventListener('click', () => {
    state.ws?.send({ type: 'LIST_ROOMS' });
  });

  $('btn-open-create').addEventListener('click', () => openRuleModal('create'));
  $('btn-edit-rules').addEventListener('click', () => openRuleModal('edit', state.room?.rules));

  $('btn-close-create-modal').addEventListener('click', () => $('create-room-modal').classList.add('hidden'));
  $('btn-cancel-create').addEventListener('click', () => $('create-room-modal').classList.add('hidden'));

  $('cfg-variant').addEventListener('change', () => {
    const variantId = $('cfg-variant').value;
    const base = state.ruleModalBaseRules;
    // 切回原玩法时恢复原规则，切到新玩法时使用该玩法默认规则
    renderRuleModalVariantFields(variantId, base && base.variant === variantId ? base : null);
    if (state.ruleModalMode === 'create' && state.user) {
      const nameInput = $('cfg-room-name');
      if (nameInput && (!nameInput.value.trim() || nameInput.value === nameInput.dataset.autoDefault)) {
        const meta = getVariantMeta(state.publicConfig, variantId);
        const suffix = meta.roomDefaultSuffix || (meta.category === 'poker' ? '的棋牌桌' : '的麻将馆');
        nameInput.value = `${state.user.nickname}${suffix}`;
        nameInput.dataset.autoDefault = nameInput.value;
      }
    }
  });

  $('create-room-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const variantId = $('cfg-variant').value || DEFAULT_VARIANT_ID;
    const variant = getVariantMeta(state.publicConfig, variantId);
    const rules = {
      variant: variant.id,
      ...readRuleFields($('cfg-variant-fields'), variant.ruleFields || []),
      totalRounds: Number($('cfg-total-rounds').value),
      turnTimeoutSec: Number($('cfg-timeout').value),
    };
    if (state.ruleModalMode === 'edit') {
      state.ws.send({ type: 'UPDATE_RULES', rules });
    } else {
      state.ws.send({
        type: 'CREATE_ROOM',
        name: $('cfg-room-name').value,
        rules,
      });
    }
    $('create-room-modal').classList.add('hidden');
  });

  $('join-code-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('btn-join-code').click();
    }
  });

  $('btn-join-code').addEventListener('click', () => {
    const code = $('join-code-input').value.trim();
    if (!code) return showToast('请输入 6 位房间号', true);
    state.ws.send({ type: 'JOIN_ROOM', roomCode: code });
  });

  $('btn-leave-wait').addEventListener('click', () => {
    state.ws.send({ type: 'LEAVE_ROOM', roomCode: state.room?.code });
  });

  $('btn-leave-table').addEventListener('click', () => {
    state.ws.send({ type: 'LEAVE_ROOM', roomCode: state.room?.code });
  });

  $('btn-end-match-early').addEventListener('click', () => {
    SoundFX.playClick();
    state.endConfirmOpen = true;
    renderEndMatchModal(state.room);
  });

  $('btn-fill-bots').addEventListener('click', () => {
    SoundFX.playClick();
    state.ws.send({ type: 'FILL_BOTS', level: $('fill-bot-level').value });
  });

  $('btn-wait-ready').addEventListener('click', () => {
    SoundFX.playClick();
    state.ws.send({ type: 'TOGGLE_READY' });
  });

  $('btn-start-match').addEventListener('click', () => {
    SoundFX.playClick();
    state.ws.send({ type: 'START_MATCH' });
  });

  $('btn-sound-toggle').addEventListener('click', () => {
    SoundFX.toggleMute();
    $('btn-sound-toggle').textContent = `音效：${SoundFX.muted ? '关' : '开'}`;
  });

  $('btn-voice-toggle').addEventListener('click', () => {
    SoundFX.toggleVoice();
    $('btn-voice-toggle').textContent = `语音：${SoundFX.voiceEnabled ? '开' : '关'}`;
  });

  $('btn-trustee-toggle').addEventListener('click', () => {
    state.ws.send({ type: 'TOGGLE_TRUSTEE' });
  });

  $('btn-rules-help-lobby').addEventListener('click', () => openRulesModal());
  $('btn-rules-help-table').addEventListener('click', () => openRulesModal());
  $('rules-modal-tabs')?.querySelectorAll('[data-rules-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openRulesModal(btn.dataset.rulesTab));
  });
  $('btn-close-rules').addEventListener('click', () => $('rules-modal').classList.add('hidden'));

  $('btn-history').addEventListener('click', openHistoryModal);
  $('btn-close-history').addEventListener('click', () => $('history-modal').classList.add('hidden'));

  // Chat forms & quick phrases
  $('wait-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('wait-chat-input').value.trim();
    if (!text) return;
    state.ws.send({ type: 'CHAT', text });
    $('wait-chat-input').value = '';
  });

  $('table-chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('table-chat-input').value.trim();
    if (!text) return;
    state.ws.send({ type: 'CHAT', text });
    $('table-chat-input').value = '';
  });

  renderQuickPhrasesForRoom(null);

  $('btn-chat-fab').addEventListener('click', () => {
    closePropPicker();
    closeSkillCastPopover();
    state.chatOpen = !state.chatOpen;
    $('table-chat-drawer').classList.toggle('hidden', !state.chatOpen);
    if (state.chatOpen) {
      state.unreadChatCount = 0;
      updateChatUnreadBadge();
      if (!isCompactTouch()) {
        $('table-chat-input')?.focus();
      }
    }
  });
  $('btn-close-chat').addEventListener('click', () => {
    state.chatOpen = false;
    $('table-chat-drawer').classList.add('hidden');
  });

  // Interactive props picker & spam controls
  renderPropItemsGrid();

  $('btn-prop-fab')?.addEventListener('click', () => {
    SoundFX.playClick();
    if (state.propPickerOpen) {
      closePropPicker();
    } else {
      openPropPicker(null, null);
    }
  });
  $('btn-close-props')?.addEventListener('click', () => closePropPicker());

  $('prop-target-bar')?.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-prop-target]');
    if (!pill) return;
    SoundFX.playSelect();
    const raw = pill.dataset.propTarget;
    state.propTargetSeat = raw === 'all' ? 'all' : Number(raw);
    renderPropTargetBar(true);
  });

  $('prop-burst-group')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-burst]');
    if (!btn) return;
    SoundFX.playSelect();
    const val = Number(btn.dataset.burst);
    state.propBurstCount = [1, 5, 10].includes(val) ? val : 1;
    $('prop-burst-group')
      ?.querySelectorAll('.prop-burst-btn')
      .forEach((b) => b.classList.toggle('active', Number(b.dataset.burst) === state.propBurstCount));
  });

  const tableFelt = document.querySelector('.table-felt');
  tableFelt?.addEventListener('click', (e) => {
    const plate = e.target.closest('.seat-plate.seat-interactive[data-seat]');
    if (!plate) return;
    SoundFX.playClick();
    openPropPicker(Number(plate.dataset.seat), plate);
  });
  tableFelt?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const plate = e.target.closest('.seat-plate.seat-interactive[data-seat]');
    if (!plate) return;
    e.preventDefault();
    SoundFX.playClick();
    openPropPicker(Number(plate.dataset.seat), plate);
  });

  document.addEventListener('pointerdown', (e) => {
    if (
      state.openSkillInstanceId &&
      !e.target.closest('#skill-cast-popover') &&
      !e.target.closest('#skill-hand-bar')
    ) {
      closeSkillCastPopover();
    }
    if (!state.propPickerOpen) return;
    if (
      e.target.closest('#prop-picker-popover') ||
      e.target.closest('#btn-prop-fab') ||
      e.target.closest('.seat-plate.seat-interactive')
    ) {
      return;
    }
    closePropPicker();
  });
  window.addEventListener('pointerup', stopPropHold);
  window.addEventListener('blur', stopPropHold);

  // Server origin config modal (native app)
  $('btn-server-config')?.addEventListener('click', () => {
    $('cfg-server-origin').value = getServerOrigin() || getDefaultServerOrigin() || '';
    $('server-config-modal')?.classList.remove('hidden');
  });
  $('btn-close-server-modal')?.addEventListener('click', () => $('server-config-modal')?.classList.add('hidden'));
  $('btn-cancel-server-modal')?.addEventListener('click', () => $('server-config-modal')?.classList.add('hidden'));
  $('btn-reset-server-origin')?.addEventListener('click', () => {
    $('cfg-server-origin').value = getDefaultServerOrigin();
  });
  $('server-config-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = setServerOriginOverride($('cfg-server-origin').value);
    if (!next) {
      showToast('请输入有效的 http:// 或 https:// 服务器地址', true);
      return;
    }
    $('server-config-modal').classList.add('hidden');
    showToast(`已切换服务器：${next}`);
    try {
      state.publicConfig = await apiFetch('/api/public/config');
      updateAnnouncement(state.publicConfig.announcement, state.publicConfig.maintenance_mode);
      renderAuthScreen();
    } catch (err) {
      showToast(`连接新服务器失败：${err.message}`, true);
    }
  });

  // Backdrop click & Escape to close non-mandatory modals
  for (const modalId of ['create-room-modal', 'rules-modal', 'history-modal', 'server-config-modal']) {
    $(modalId)?.addEventListener('click', (e) => {
      if (e.target === $(modalId)) $(modalId).classList.add('hidden');
    });
  }
  $('end-match-modal').addEventListener('click', (e) => {
    if (e.target === $('end-match-modal') && state.endConfirmOpen && !state.room?.endVote) {
      state.endConfirmOpen = false;
      $('end-match-modal').classList.add('hidden');
    }
  });

  // Keyboard shortcuts for Mahjong actions & modals
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('server-config-modal')?.classList.add('hidden');
      $('create-room-modal').classList.add('hidden');
      $('rules-modal').classList.add('hidden');
      $('history-modal').classList.add('hidden');
      if (state.endConfirmOpen && !state.room?.endVote) {
        state.endConfirmOpen = false;
        $('end-match-modal').classList.add('hidden');
      }
      if (state.chatOpen) {
        state.chatOpen = false;
        $('table-chat-drawer').classList.add('hidden');
      }
      if (state.propPickerOpen) {
        closePropPicker();
      }
      if (state.openSkillInstanceId) {
        closeSkillCastPopover();
      }
      const customRenderer = getActiveRenderer();
      if (customRenderer?.selectedCards?.size > 0 && state.currentScreen === 'table') {
        customRenderer.selectedCards.clear();
        renderLiveTable(state.room);
      }
      return;
    }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (!state.room || state.room.status !== 'playing') return;
    const customRenderer = getActiveRenderer();
    if (customRenderer && typeof customRenderer.handleKeyDown === 'function') {
      if (customRenderer.handleKeyDown(e, state.room, createRendererCtx())) return;
    }
    const actions = state.room.game?.validActions || [];
    const k = e.key.toLowerCase();
    if (k === 'h' && actions.some((a) => a.type === 'HU')) {
      state.ws.send({ type: 'GAME_ACTION', action: { type: 'HU' } });
    } else if (k === 'g') {
      const gang = actions.find((a) =>
        ['HONGZHONG_GANG', 'PIZI_GANG', 'LAIZI_GANG', 'AN_GANG', 'BU_GANG', 'MING_GANG'].includes(a.type)
      );
      if (gang) state.ws.send({ type: 'GAME_ACTION', action: { type: gang.type, tile: gang.tile } });
    } else if (k === 'p') {
      const peng = actions.find((a) => a.type === 'PENG');
      if (peng) state.ws.send({ type: 'GAME_ACTION', action: { type: 'PENG', tile: peng.tile } });
    } else if (k === 'c') {
      const chi = actions.find((a) => a.type === 'CHI');
      if (chi) {
        state.ws.send({
          type: 'GAME_ACTION',
          action: { type: 'CHI', tile: chi.tile, useTiles: chi.useTiles },
        });
      }
    } else if (e.code === 'Space' && actions.some((a) => a.type === 'PASS')) {
      e.preventDefault();
      state.ws.send({ type: 'GAME_ACTION', action: { type: 'PASS' } });
    }
  });

  window.addEventListener('resize', () => {
    if (state.currentScreen === 'table' && state.room && getActiveRenderer(state.room)) {
      renderLiveTable(state.room);
    }
  });
}

function handleNativeBackButton() {
  for (const modalId of ['server-config-modal', 'create-room-modal', 'rules-modal', 'history-modal']) {
    const modal = $(modalId);
    if (modal && !modal.classList.contains('hidden')) {
      modal.classList.add('hidden');
      return;
    }
  }
  const endModal = $('end-match-modal');
  if (endModal && !endModal.classList.contains('hidden') && state.endConfirmOpen && !state.room?.endVote) {
    state.endConfirmOpen = false;
    endModal.classList.add('hidden');
    return;
  }

  if (state.propPickerOpen) {
    closePropPicker();
    return;
  }

  if (state.openSkillInstanceId) {
    closeSkillCastPopover();
    return;
  }

  if (state.chatOpen) {
    state.chatOpen = false;
    $('table-chat-drawer')?.classList.add('hidden');
    return;
  }

  if (state.currentScreen === 'table') {
    showToast('对局进行中，请使用右上角「退房」或「提前结束」');
    return;
  }

  if (state.currentScreen === 'waiting') {
    state.ws?.send({ type: 'LEAVE_ROOM', roomCode: state.room?.code });
    return;
  }

  const now = Date.now();
  if (now - state.lastBackPressAt < 2000) {
    exitApp();
  } else {
    state.lastBackPressAt = now;
    showToast('再按一次退出蜀韵茶馆');
  }
}

function init() {
  initNativeApp({
    onResume: () => state.ws?.reconnectNow(),
    onBackButton: handleNativeBackButton,
  });
  preloadTileAssets();
  preloadPropAssets();
  state.propStage = new PropStage({
    layerEl: $('table-props-layer'),
    tableEl: $('table-screen'),
    soundFx: SoundFX,
    getVisualPos: visualPosForSeat,
  });
  renderHeroTiles();
  bindEvents();

  state.publicConfig = { allow_guest: true, allow_register: true, default_rules: {} };
  renderAuthScreen();
  setScreen('auth');
  hideSplash();

  (async () => {
    try {
      const cfg = await apiFetch('/api/public/config', { timeoutMs: 5000 });
      state.publicConfig = cfg;
      updateAnnouncement(cfg.announcement, cfg.maintenance_mode);
      renderAuthScreen();
    } catch {
      // Keep safe defaults when server is temporarily unreachable
    }

    const bootToken = state.token;
    if (bootToken) {
      try {
        const me = await apiFetch('/api/me', { timeoutMs: 5000 });
        if (state.token === bootToken && !state.user) {
          state.user = me.user;
          connectWebSocket();
        }
      } catch {
        if (state.token === bootToken && !state.user) {
          localStorage.removeItem(TOKEN_KEY);
          state.token = '';
        }
      }
    }
  })();
}

init();
