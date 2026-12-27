import { renderTileSvg, renderTileBackSvg, SUIT_NAMES, tileLabel } from './tilesSvg.js';
import { renderCardHtml, cardShortLabel } from './cardsAssets.js';
import {
  getVariantList,
  getVariantMeta,
  variantDisplayName,
  formatRulesSummary,
  renderRuleFields,
  readRuleFields,
} from './variants.js';
import { GameWsClient } from './wsClient.js';

const ADMIN_TOKEN_KEY = 'mj_admin_token';
const BOT_LABELS = { easy: '萌新', normal: '老手', hard: '雀神' };

const state = {
  token: localStorage.getItem(ADMIN_TOKEN_KEY) || '',
  admin: null,
  ws: null,
  activeTab: 'overview',
  watchingRoomCode: null,
  usersPage: 1,
  matchesPage: 1,
  auditPage: 1,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast(msg, isError = false) {
  const box = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function formatDuration(ms) {
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}小时 ${m}分 ${s}秒`;
}

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  document.querySelectorAll('.adm-tab').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `tab-${tab}`);
  });
  if (tab === 'overview') loadOverview();
  if (tab === 'rooms') loadRooms();
  if (tab === 'users') loadUsers();
  if (tab === 'matches') loadMatches();
  if (tab === 'settings') loadSettings();
  if (tab === 'audit') loadAudits();
}

function connectAdminWs() {
  if (state.ws) state.ws.close();
  const ws = new GameWsClient({ token: state.token, adminSubscribe: true });
  state.ws = ws;

  ws.on('ADMIN_ROOMS', (msg) => {
    if (state.activeTab === 'rooms') renderRoomsTable(msg.rooms || []);
  });

  ws.on('ADMIN_ROOM_UPDATED', (msg) => {
    if (state.activeTab === 'rooms' && msg.rooms) {
      renderRoomsTable(msg.rooms);
    }
    if (state.watchingRoomCode && msg.room?.code === state.watchingRoomCode) {
      renderRoomDetailModal(msg.room);
    }
  });

  ws.on('ADMIN_METRICS', () => {
    if (state.activeTab === 'overview') loadOverview();
  });

  ws.connect(state.token);
}

// ---- Overview ----
async function loadOverview() {
  try {
    const data = await apiFetch('/api/admin/overview');
    $('default-pwd-warn').classList.toggle('hidden', !data.defaultPasswordWarning);
    $('kpi-grid').innerHTML = [
      ['在线人数', data.onlineUsers],
      ['活跃房间', data.activeRooms],
      ['进行中对局', data.playingRooms],
      ['在线人机', data.activeBots],
      ['总用户数', data.totalUsers],
      ['累计对局', data.totalMatches],
      ['今日已完局数', data.todayRounds],
      ['服务运行', formatDuration(data.uptimeMs)],
    ]
      .map(
        ([label, val]) => `
        <div class="kpi-card">
          <div class="k-label">${label}</div>
          <div class="k-val">${val}</div>
        </div>`
      )
      .join('');

    const origin = window.location.origin;
    $('adm-access-urls').innerHTML = `<div>玩家端：<code>${escapeHtml(origin)}</code> · 后台：<code>${escapeHtml(origin)}/admin</code></div>`;

    $('adm-recent-audits').innerHTML = `
      <table class="adm-table">
        <thead><tr><th>时间</th><th>管理员</th><th>操作</th><th>目标</th></tr></thead>
        <tbody>
          ${(data.recentAudits || [])
            .map(
              (a) => `<tr>
                <td>${new Date(a.created_at).toLocaleString()}</td>
                <td>${escapeHtml(a.admin_username)}</td>
                <td><span class="badge badge-gold">${escapeHtml(a.action)}</span></td>
                <td>${escapeHtml(a.target_type)}:${escapeHtml(a.target_id)}</td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---- Live Rooms ----
async function loadRooms() {
  try {
    await ensureSettingsMeta();
    const data = await apiFetch('/api/admin/rooms');
    renderRoomsTable(data.rooms || []);
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderRoomsTable(rooms) {
  const tbody = $('adm-rooms-tbody');
  if (!rooms.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--adm-muted); padding:24px;">当前无活跃房间</td></tr>';
    return;
  }

  tbody.innerHTML = rooms
    .map((r) => {
      const statusBadge =
        r.status === 'waiting'
          ? '<span class="badge badge-green">等待中</span>'
          : r.status === 'playing'
            ? '<span class="badge badge-gold">对局中</span>'
            : '<span class="badge">已结束</span>';
      const maxPlayers = r.maxPlayers || 4;
      const vLabel = variantDisplayName(settingsMeta, r.rules?.variant);
      return `
        <tr>
          <td><strong>${escapeHtml(r.code)}</strong></td>
          <td>${escapeHtml(r.name)} <span class="badge" style="margin-left:4px;">${escapeHtml(vLabel)}</span></td>
          <td>${statusBadge}</td>
          <td>${r.playerCount}/${maxPlayers}（人机 ${r.botCount}）</td>
          <td>${r.currentRound}/${r.totalRounds}</td>
          <td>${escapeHtml(r.phase || '-')} ${r.remainingWall !== null ? `(余${r.remainingWall}张)` : ''}</td>
          <td style="display:flex; gap:6px; flex-wrap:wrap;">
            <button class="btn btn-sm btn-primary" data-watch-room="${escapeHtml(r.code)}">监控/操作</button>
            <button class="btn btn-sm btn-danger" data-dissolve-room="${escapeHtml(r.code)}">解散</button>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-watch-room]').forEach((b) => {
    b.addEventListener('click', () => openRoomDetail(b.dataset.watchRoom));
  });
  tbody.querySelectorAll('[data-dissolve-room]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!confirm(`确定强制解散房间 ${b.dataset.dissolveRoom} 吗？`)) return;
      try {
        await apiFetch(`/api/admin/rooms/${encodeURIComponent(b.dataset.dissolveRoom)}/dissolve`, {
          method: 'POST',
          body: JSON.stringify({ reason: '管理员后台解散' }),
        });
        showToast(`已解散房间 ${b.dataset.dissolveRoom}`);
        loadRooms();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

async function openRoomDetail(code) {
  state.watchingRoomCode = code;
  $('room-detail-modal').classList.remove('hidden');
  try {
    const data = await apiFetch(`/api/admin/rooms/${encodeURIComponent(code)}`);
    renderRoomDetailModal(data.room);
  } catch (err) {
    $('rd-body').innerHTML = `<p style="color:#ff9b94;">${escapeHtml(err.message)}</p>`;
  }
}

function renderRoomDetailModal(room) {
  if (!room) return;
  $('rd-title').textContent = `牌桌监控 · ${room.name}（${room.code}）`;
  const g = room.game;

  const seatsHtml = room.seats
    .map((s, idx) => {
      const gp = g?.players?.[idx];
      if (!s) {
        return `
          <div class="god-seat-box" style="display:flex; justify-content:space-between; align-items:center;">
            <span style="color:var(--adm-muted);">座位 ${idx + 1}：空位</span>
            ${
              room.status === 'waiting'
                ? `<div style="display:flex; gap:6px;">
                    <button class="btn btn-sm" data-rd-add-bot="${idx}" data-level="easy">+萌新</button>
                    <button class="btn btn-sm btn-primary" data-rd-add-bot="${idx}" data-level="normal">+老手</button>
                    <button class="btn btn-sm btn-gold" data-rd-add-bot="${idx}" data-level="hard">+雀神</button>
                  </div>`
                : ''
            }
          </div>
        `;
      }

      const roleTag = s.isBot
        ? `<span class="badge badge-gold">人机·${BOT_LABELS[s.botLevel] || ''}</span>`
        : `<span class="badge">${escapeHtml(s.username)}</span>`;
      const isPoker = g?.category === 'poker';
      const isHoldem = g?.variantId === 'texasholdem';
      const isHupai = g?.variantId === 'hupai';
      const pokerRoleBadge =
        isHoldem && Array.isArray(gp?.roles) && gp.roles.length > 0
          ? gp.roles.map((role) => `<span class="badge badge-gold">${escapeHtml(role)}</span>`).join(' ')
          : gp?.role === 'landlord'
            ? '<span class="ddz-role-badge landlord">🎩 地主</span>'
            : gp?.role === 'ally'
              ? '<span class="ddz-role-badge ally">🤝 队友</span>'
              : gp?.role === 'farmer'
                ? '<span class="ddz-role-badge farmer">🌾 农民</span>'
                : '';
      const holdemStackBadge = isHoldem && gp
        ? `<span class="badge">筹码 ${gp.stack}${gp.streetBet ? ` · 本街 ${gp.streetBet}` : ''}${gp.folded ? ' · 弃牌' : gp.allIn ? ' · ALL-IN' : ''}</span>`
        : '';
      const doubleBadge = gp?.doubled ? '<span class="ddz-double-badge">加倍×2</span>' : '';
      const voidBadge = gp?.voidSuit ? `<span class="badge badge-red">缺${SUIT_NAMES[gp.voidSuit]}</span>` : '';
      const winBadge = gp?.hasWon
        ? `<span class="badge badge-green">${isPoker ? '胜' : `${gp.winOrder}胡`}</span>`
        : '';

      const handHtml = gp?.hand
        ? isPoker
          ? `<div class="ddz-settle-cards" style="margin-top:6px;">${gp.hand.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>`
          : `<div class="mini-tiles-row">${gp.hand.map((t) => `<div class="mj-tile">${renderTileSvg(t)}</div>`).join('')}</div>`
        : '';

      const formatPokerAction = (la) => {
        if (!la) return '';
        if (isHoldem) {
          if (la.type === 'FOLD') return '弃牌';
          if (la.type === 'CHECK') return '过牌';
          if (la.type === 'CALL') return `跟注 ${la.amount}`;
          if (la.type === 'BET' || la.type === 'RAISE') return `加注至 ${la.streetBet}`;
          if (la.type === 'ALL_IN') return `ALL-IN (${la.streetBet})`;
          if (la.type === 'POST_SB') return `小盲 ${la.amount}`;
          if (la.type === 'POST_BB') return `大盲 ${la.amount}`;
          return la.type;
        }
        if (isHupai) {
          if (la.type === 'PLAY') return `扣出 ${la.count} 张 ${la.declaredRank}`;
          if (la.type === 'PASS') return la.isFinal ? '放行' : '过牌';
          if (la.type === 'CHALLENGE') return la.wasBluff ? '抓唬成功' : `误抓收 ${la.penaltyCount} 张`;
          return la.type;
        }
        if (la.type === 'PLAY') return `${la.description || '出牌'}（${(la.cards || []).join(' ')}）`;
        if (la.type === 'PASS') return '不出';
        if (la.type === 'BID') {
          if (la.action === 'call') return '叫地主';
          if (la.action === 'rob') return '抢地主 ×2';
          if (la.action === 'pass_rob') return '不抢';
          return la.score > 0 ? `叫 ${la.score} 分` : '不叫';
        }
        if (la.type === 'DOUBLE') return la.doubled ? '加倍' : '不加倍';
        return '';
      };

      const lastActionHtml =
        isPoker && gp?.lastAction
          ? `<div style="font-size:11px; color:var(--adm-muted); margin-top:4px;">最近动作：${escapeHtml(formatPokerAction(gp.lastAction))}${isHoldem && gp.evaluated?.description ? ` · 当前成牌：${escapeHtml(gp.evaluated.description)}` : ''}</div>`
          : '';

      const meldParts = [
        ...(gp?.melds || []).map((m) => (m.type === 'CHI' ? `吃(${(m.tiles || []).join('')})` : `${m.type}(${m.tile})`)),
        ...(gp?.bonusGangs || []).map((bg) => `${bg.type}(${bg.tile})`),
      ];
      const meldsHtml = meldParts.length
        ? `<div style="font-size:11px; color:var(--adm-muted); margin-top:4px;">副露：${meldParts.join(', ')}</div>`
        : '';

      const skillsHtml = Array.isArray(gp?.skills)
        ? `<div style="font-size:11px; color:#e2b8ff; margin-top:4px;">技能(${gp.skills.length})：${gp.skills.map((sk) => escapeHtml(`${sk.icon}${sk.name}`)).join(' / ') || '无'}</div>`
        : '';
      const statusParts = [];
      if (gp?.debuffs) {
        const d = gp.debuffs;
        if (d.blindDiscard) statusParts.push('🤪手滑');
        if (d.frozenTurns > 0) statusParts.push('🧊冰封');
        if (d.sealTurns > 0) statusParts.push(`🔒封口×${d.sealTurns}`);
        if (d.exposedTurns > 0) statusParts.push(`👁️明牌×${d.exposedTurns}`);
        if (d.bounty) statusParts.push('🎯通缉×2');
      }
      if (gp?.buffs?.fanBoost > 0) statusParts.push(`🔥狂暴+${gp.buffs.fanBoost}番`);
      const statusHtml = statusParts.length
        ? `<div style="font-size:11px; color:#ffc89c; margin-top:3px;">状态：${statusParts.join(' · ')}</div>`
        : '';

      const discardHtml = gp?.discards?.length
        ? `<div style="font-size:11px; color:var(--adm-muted); margin-top:4px;">出牌：${gp.discards.join(' ')}</div>`
        : '';

      let seatOp = '';
      if (room.status === 'waiting') {
        seatOp = s.isBot
          ? `<button class="btn btn-sm btn-danger" data-rd-rm-bot="${idx}">移除人机</button>`
          : `<button class="btn btn-sm btn-danger" data-rd-kick="${idx}">踢出</button>`;
      }

      return `
        <div class="god-seat-box">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong>座位${idx + 1}：${escapeHtml(s.nickname)}</strong>
              ${roleTag} ${pokerRoleBadge} ${holdemStackBadge} ${doubleBadge} ${voidBadge} ${winBadge}
              <span style="font-size:12px; color:var(--adm-gold);">总分 ${s.totalScore}</span>
            </div>
            ${seatOp}
          </div>
          ${handHtml}
          ${lastActionHtml}
          ${meldsHtml}
          ${skillsHtml}
          ${statusHtml}
          ${discardHtml}
        </div>
      `;
    })
    .join('');

  $('rd-body').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:12px; flex-wrap:wrap;">
      <div style="font-size:13px; color:var(--adm-muted);">
        状态：<strong>${room.status}</strong>
        ${g ? ` · 第${room.currentRound}/${room.totalRounds}局 · 阶段 ${g.phase}/${g.subPhase || '-'} · 余${g.remainingWall}张` : ''}
        ${g?.piziTile ? ` · 皮子:${tileLabel(g.piziTile)} / 赖子:${tileLabel(g.laiziTile)}` : ''}
        ${g?.guaiRule ? ` · 怪规则:${escapeHtml(`${g.guaiRule.icon}${g.guaiRule.name}`)}${g.guaiRule.luckyTile ? `（幸运牌 ${tileLabel(g.guaiRule.luckyTile)}）` : ''}` : ''}
        ${g?.skillState ? ` · 技能麻将(${g.skillState.turnDirection === -1 ? '顺时针·已逆转' : '逆时针'})` : ''}
        ${
          g?.variantId === 'texasholdem'
            ? ` · 德州扑克（盲注 ${g.smallBlind}/${g.bigBlind} · 总底池 ${g.totalPot || 0}）`
            : g?.variantId === 'hupai'
              ? ` · 唬牌（当前声明:${g.declaredRank || '无'} · 牌堆:${g.pileCount || 0}张 · 作废:${g.discardedCount || 0}张）`
              : g?.category === 'poker'
                ? ` · ${g.variantId === 'doudizhu4_ally' ? '四人找朋友斗地主' : g.variantId === 'doudizhu4' ? '四人斗地主(两副牌)' : '斗地主'}（${g.bidMode === 'score' ? `叫分:${g.highestBid || 0}` : `抢地主:${g.robCount || 0}次`} · 倍数:×${g.multiplier || 1} · 炸弹:${(g.bombCount || 0) + (g.rocketCount || 0)}${g.allyMode ? (g.isSolo ? ' · 1v3独打' : g.allyCard ? ` · 盟友牌:${g.allyCardLabel || g.allyCard}(座位${(g.allySeat ?? 0) + 1}${g.allyRevealed ? '/已现身' : '/暗'})` : ' · 喊队友中') : ''}）`
                : ''
        }
      </div>
      <div style="display:flex; gap:6px;">
        <input id="rd-notice-input" class="input" style="width:200px; padding:6px 10px;" placeholder="向该房间发公告..." />
        <button id="btn-rd-notice" class="btn btn-sm btn-primary">发送</button>
        <button id="btn-rd-dissolve" class="btn btn-sm btn-danger">解散房间</button>
      </div>
    </div>
    ${
      g?.variantId === 'texasholdem'
        ? `<div class="god-seat-box" style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
             <strong style="font-size:12px; color:var(--adm-gold);">公共牌：</strong>
             <div style="display:flex; gap:4px;">${(g.communityCards || []).length ? g.communityCards.map((c) => renderCardHtml(c, { size: 'mini' })).join('') : '<span style="font-size:12px; color:var(--adm-muted);">尚未翻牌</span>'}</div>
             <span style="font-size:12px; color:var(--adm-muted);">底池 ${g.totalPot || 0}（${(g.pots || []).map((p) => `${p.name}:${p.amount}`).join(' / ') || '0'}）</span>
           </div>`
        : g?.variantId === 'hupai'
          ? `<div class="god-seat-box" style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
               <strong style="font-size:12px; color:var(--adm-gold);">中央暗牌堆（${g.pileCount || 0}张 · 声明 ${escapeHtml(g.declaredRank || '无')}）：</strong>
               <div class="ddz-settle-cards">${(g.pileCards || []).map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>
               ${g.lastPlay ? `<span style="font-size:12px; color:${g.lastPlay.wasBluff ? '#ff9b94' : '#9af7ce'};">最近一手：座位${g.lastPlay.seat + 1} 扣出 ${(g.lastPlay.cards || []).join(' ')}（${g.lastPlay.wasBluff ? '🎭 唬牌' : '✅ 真牌'}）</span>` : ''}
             </div>`
          : g?.category === 'poker' && Array.isArray(g.bottomCards)
            ? `<div class="god-seat-box" style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                 <strong style="font-size:12px; color:var(--adm-gold);">底牌：</strong>
                 <div style="display:flex; gap:4px; flex-wrap:wrap;">${g.bottomCards.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>
                 ${g.allyCard ? `<strong style="font-size:12px; color:#93c5fd;">盟友牌：</strong>${renderCardHtml(g.allyCard, { size: 'mini' })}<span style="font-size:12px; color:#bae6fd;">${g.isSolo ? '暗独打(地主自持)' : `暗队友:座位${(g.allySeat ?? 0) + 1}${g.allyRevealed ? '(已亮明)' : '(未现身)'}`}</span>` : ''}
                 ${g.lastPlay ? `<span style="font-size:12px; color:var(--adm-muted);">当前上手：座位${g.lastPlay.seat + 1} · ${escapeHtml(g.lastPlay.description || '')}</span>` : ''}
               </div>`
            : ''
    }
    ${seatsHtml}
  `;

  $('rd-body').querySelectorAll('[data-rd-add-bot]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/admin/rooms/${encodeURIComponent(room.code)}/bot`, {
          method: 'POST',
          body: JSON.stringify({ op: 'add', seat: Number(b.dataset.rdAddBot), level: b.dataset.level }),
        });
        openRoomDetail(room.code);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('rd-body').querySelectorAll('[data-rd-rm-bot]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/admin/rooms/${encodeURIComponent(room.code)}/bot`, {
          method: 'POST',
          body: JSON.stringify({ op: 'remove', seat: Number(b.dataset.rdRmBot) }),
        });
        openRoomDetail(room.code);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('rd-body').querySelectorAll('[data-rd-kick]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/admin/rooms/${encodeURIComponent(room.code)}/kick`, {
          method: 'POST',
          body: JSON.stringify({ seat: Number(b.dataset.rdKick) }),
        });
        openRoomDetail(room.code);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  $('btn-rd-notice').addEventListener('click', async () => {
    const message = $('rd-notice-input').value.trim();
    if (!message) return;
    try {
      await apiFetch(`/api/admin/rooms/${encodeURIComponent(room.code)}/notice`, {
        method: 'POST',
        body: JSON.stringify({ message }),
      });
      showToast('已向房间发送公告');
      $('rd-notice-input').value = '';
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('btn-rd-dissolve').addEventListener('click', async () => {
    if (!confirm(`确定强制解散房间 ${room.code}？`)) return;
    try {
      await apiFetch(`/api/admin/rooms/${encodeURIComponent(room.code)}/dissolve`, {
        method: 'POST',
        body: JSON.stringify({ reason: '管理员监控室强制解散' }),
      });
      $('room-detail-modal').classList.add('hidden');
      state.watchingRoomCode = null;
      loadRooms();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

// ---- Users ----
async function loadUsers() {
  try {
    const q = encodeURIComponent($('user-search-q').value.trim());
    const filter = encodeURIComponent($('user-filter').value);
    const data = await apiFetch(`/api/admin/users?q=${q}&filter=${filter}&page=${state.usersPage}&limit=15`);
    const tbody = $('adm-users-tbody');
    tbody.innerHTML = (data.items || [])
      .map((u) => {
        const typeBadge =
          u.role === 'admin'
            ? '<span class="badge badge-gold">管理员</span>'
            : u.isGuest
              ? '<span class="badge">游客</span>'
              : '<span class="badge badge-green">注册</span>';
        const statusBadge =
          u.status === 'banned'
            ? `<span class="badge badge-red" title="${escapeHtml(u.banReason)}">已封禁</span>`
            : u.online
              ? `<span class="badge badge-green">在线${u.activeRoomCode ? `(${u.activeRoomCode})` : ''}</span>`
              : '<span class="badge">离线</span>';

        return `
          <tr>
            <td>${u.id}</td>
            <td><strong>${escapeHtml(u.nickname)}</strong><div style="font-size:11px; color:var(--adm-muted);">@${escapeHtml(u.username)}</div></td>
            <td>${typeBadge}</td>
            <td><strong style="color:var(--adm-gold);">${u.chips}</strong></td>
            <td>${u.wins}/${u.roundsPlayed}</td>
            <td>${u.totalScore >= 0 ? '+' : ''}${u.totalScore}</td>
            <td>${statusBadge}</td>
            <td style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-sm" data-u-chips="${u.id}" data-cur="${u.chips}" data-name="${escapeHtml(u.nickname)}">调筹码</button>
              ${
                u.role !== 'admin'
                  ? `<button class="btn btn-sm ${u.status === 'banned' ? 'btn-primary' : 'btn-danger'}" data-u-ban="${u.id}" data-status="${u.status}" data-name="${escapeHtml(u.nickname)}">${u.status === 'banned' ? '解封' : '封禁'}</button>
                     <button class="btn btn-sm" data-u-pwd="${u.id}" data-name="${escapeHtml(u.nickname)}">改密</button>
                     <button class="btn btn-sm btn-danger" data-u-del="${u.id}" data-name="${escapeHtml(u.nickname)}">删</button>`
                  : ''
              }
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-u-chips]').forEach((b) => {
      b.addEventListener('click', () => openChipsModal(Number(b.dataset.uChips), Number(b.dataset.cur), b.dataset.name));
    });
    tbody.querySelectorAll('[data-u-ban]').forEach((b) => {
      b.addEventListener('click', () => openBanModal(Number(b.dataset.uBan), b.dataset.status, b.dataset.name));
    });
    tbody.querySelectorAll('[data-u-pwd]').forEach((b) => {
      b.addEventListener('click', () => openResetPwdModal(Number(b.dataset.uPwd), b.dataset.name));
    });
    tbody.querySelectorAll('[data-u-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`确定永久删除用户 ${b.dataset.name} 吗？`)) return;
        try {
          await apiFetch(`/api/admin/users/${b.dataset.uDel}`, { method: 'DELETE' });
          showToast('账号已删除');
          loadUsers();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    renderPager('users-pager', data.page, Math.ceil(data.total / data.limit), (p) => {
      state.usersPage = p;
      loadUsers();
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

function openChipsModal(userId, currentChips, name) {
  $('ua-title').textContent = `调整筹码 · ${name}`;
  $('ua-body').innerHTML = `
    <form id="ua-chips-form" class="form-stack">
      <div style="font-size:13px; color:var(--adm-muted);">当前筹码：<strong>${currentChips}</strong></div>
      <div class="form-field">
        <label>增减数量（正数增加，负数扣除）</label>
        <input id="ua-delta" class="input" type="number" placeholder="例如 500 或 -200" />
      </div>
      <div class="form-field">
        <label>或直接设置为</label>
        <input id="ua-set" class="input" type="number" min="0" placeholder="留空则按增减数量计算" />
      </div>
      <div class="form-field">
        <label>调整原因</label>
        <input id="ua-reason" class="input" placeholder="例如：活动奖励 / 异常处理" />
      </div>
      <button class="btn btn-gold" type="submit">确认调整</button>
    </form>
  `;
  $('user-action-modal').classList.remove('hidden');
  $('ua-chips-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const setVal = $('ua-set').value.trim();
      const deltaVal = $('ua-delta').value.trim();
      const body = setVal !== '' ? { set: Number(setVal) } : { delta: Number(deltaVal || 0) };
      body.reason = $('ua-reason').value.trim();
      await apiFetch(`/api/admin/users/${userId}/chips`, { method: 'PATCH', body: JSON.stringify(body) });
      $('user-action-modal').classList.add('hidden');
      showToast('筹码调整成功');
      loadUsers();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

function openBanModal(userId, curStatus, name) {
  const isBanned = curStatus === 'banned';
  $('ua-title').textContent = isBanned ? `解封账号 · ${name}` : `封禁账号 · ${name}`;
  $('ua-body').innerHTML = `
    <form id="ua-ban-form" class="form-stack">
      <div class="form-field">
        <label>${isBanned ? '解封备注' : '封禁原因（玩家登录时可见）'}</label>
        <input id="ua-ban-reason" class="input" placeholder="请输入原因" />
      </div>
      <button class="btn ${isBanned ? 'btn-primary' : 'btn-danger'}" type="submit">${isBanned ? '确认解封' : '确认封禁并踢下线'}</button>
    </form>
  `;
  $('user-action-modal').classList.remove('hidden');
  $('ua-ban-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch(`/api/admin/users/${userId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: isBanned ? 'active' : 'banned',
          reason: $('ua-ban-reason').value.trim(),
        }),
      });
      $('user-action-modal').classList.add('hidden');
      showToast(isBanned ? '已解封账号' : '已封禁账号');
      loadUsers();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

function openResetPwdModal(userId, name) {
  $('ua-title').textContent = `重置密码 · ${name}`;
  $('ua-body').innerHTML = `
    <form id="ua-pwd-form" class="form-stack">
      <div class="form-field">
        <label>新密码（4-64位）</label>
        <input id="ua-new-pwd" class="input" type="password" required />
      </div>
      <button class="btn btn-primary" type="submit">保存新密码</button>
    </form>
  `;
  $('user-action-modal').classList.remove('hidden');
  $('ua-pwd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiFetch(`/api/admin/users/${userId}/password`, {
        method: 'PATCH',
        body: JSON.stringify({ password: $('ua-new-pwd').value }),
      });
      $('user-action-modal').classList.add('hidden');
      showToast('密码已重置');
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

// ---- Matches ----
const MATCH_STATUS_META = {
  playing: { label: '对局中', cls: 'badge-gold' },
  finished: { label: '已完成', cls: 'badge-green' },
  ended_early: { label: '提前结束', cls: 'badge' },
  dissolved: { label: '已解散', cls: 'badge-red' },
};

const END_REASON_LABELS = {
  wall_empty: '流局',
  hu: '胡牌结束',
  three_hu: '血战结束',
  landlord_win: '地主胜',
  farmer_win: '农民胜',
  showdown: '摊牌比牌',
  all_fold: '弃牌收池',
  escaped: '清手获胜',
  challenge_failed_win: '验牌清白胜',
  ended_early: '提前结束',
};

const STREET_NAMES_CN = {
  PREFLOP: '翻牌前',
  FLOP: '翻牌圈',
  TURN: '转牌圈',
  RIVER: '河牌圈',
};

const BONUS_GANG_SHORT = {
  HONGZHONG_GANG: '中',
  PIZI_GANG: '皮',
  LAIZI_GANG: '赖',
};

function formatDurationShort(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}秒`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}分${s}秒`;
}

function renderMatchStatusBadge(status) {
  const meta = MATCH_STATUS_META[status] || { label: status || '-', cls: 'badge' };
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

function renderAdminMeldsHtml(melds = [], bonusGangs = [], laiziTile = null) {
  if ((!melds || !melds.length) && (!bonusGangs || !bonusGangs.length)) return '';
  const tileCls = (code) => (laiziTile && code === laiziTile ? 'md-laizi-tile' : '');
  const meldHtml = (melds || [])
    .map((m) => {
      if (m.type === 'AN_GANG') {
        return `<div class="md-meld-group" title="暗杠 ${escapeHtml(tileLabel(m.tile))}">
          <div class="mj-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile tile-back">${renderTileBackSvg()}</div>
          <div class="mj-tile ${tileCls(m.tile)}">${renderTileSvg(m.tile)}</div>
        </div>`;
      }
      if (m.type === 'CHI') {
        const tiles = Array.isArray(m.tiles) && m.tiles.length ? m.tiles : [m.tile];
        return `<div class="md-meld-group" title="吃">${tiles
          .map((t) => `<div class="mj-tile ${tileCls(t)}">${renderTileSvg(t)}</div>`)
          .join('')}</div>`;
      }
      const cnt = m.type === 'PENG' ? 3 : 4;
      const tip = m.type === 'PENG' ? '碰' : m.type === 'BU_GANG' ? '补杠' : '明杠';
      return `<div class="md-meld-group" title="${tip} ${escapeHtml(tileLabel(m.tile))}">${Array.from(
        { length: cnt },
        () => `<div class="mj-tile ${tileCls(m.tile)}">${renderTileSvg(m.tile)}</div>`
      ).join('')}</div>`;
    })
    .join('');
  const bonusHtml = (bonusGangs || [])
    .map((bg) => {
      const tag = BONUS_GANG_SHORT[bg.type] || '杠';
      return `<div class="md-bonus-gang" title="${escapeHtml(tileLabel(bg.tile))}">
        <span>${escapeHtml(tag)}</span>
        <div class="mj-tile ${bg.type === 'LAIZI_GANG' ? 'md-laizi-tile' : ''}">${renderTileSvg(bg.tile)}</div>
      </div>`;
    })
    .join('');
  return `<div class="md-melds-row">${meldHtml}${bonusHtml}</div>`;
}

function formatHoldemLogEntry(entry, seatName) {
  if (entry.type === 'ANTE') return `[前注] 全员投入前注 ${entry.amount}`;
  if (entry.type === 'STREET') {
    const label = STREET_NAMES_CN[entry.street] || entry.street;
    const cards = (entry.cards || []).map((c) => cardShortLabel(c)).join(' ');
    return `--- ${label}${entry.isRunout ? '（全下跑马）' : ''}：${cards} ---`;
  }
  const st = STREET_NAMES_CN[entry.street] || entry.street || '';
  const who = seatName(entry.seat);
  const actMap = {
    POST_SB: `小盲 ${entry.amount}`,
    POST_BB: `大盲 ${entry.amount}`,
    FOLD: '弃牌',
    CHECK: '过牌',
    CALL: `跟注 ${entry.amount}`,
    BET: `下注 ${entry.streetBet ?? entry.amount}`,
    RAISE: `加注至 ${entry.streetBet ?? entry.amount}`,
    ALL_IN: `ALL-IN (${entry.streetBet ?? entry.amount})`,
  };
  return `[${st}] ${who}：${actMap[entry.action] || entry.action}`;
}

async function ensureSettingsMeta() {
  if (settingsMeta) return settingsMeta;
  try {
    const data = await apiFetch('/api/admin/settings');
    settingsMeta = { variants: data.variants, common_rule_fields: data.common_rule_fields };
  } catch {
    // ignore; callers fall back gracefully
  }
  return settingsMeta;
}

async function loadMatches() {
  try {
    await ensureSettingsMeta();
    const status = $('match-status-filter').value;
    const data = await apiFetch(`/api/admin/matches?page=${state.matchesPage}&limit=15&status=${encodeURIComponent(status)}`);
    const tbody = $('adm-matches-tbody');
    if (!(data.items || []).length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--adm-muted); padding:24px;">暂无历史对局记录</td></tr>';
      renderPager('matches-pager', 1, 1, () => {});
      return;
    }
    tbody.innerHTML = (data.items || [])
      .map((m) => {
        const vLabel = variantDisplayName(settingsMeta, m.rules?.variant);
        const playersStr = (m.players || [])
          .filter(Boolean)
          .map((p) => {
            const cls = p.totalScore > 0 ? 'score-pos' : p.totalScore < 0 ? 'score-neg' : '';
            const scoreStr = `${p.totalScore > 0 ? '+' : ''}${p.totalScore}`;
            return `${escapeHtml(p.nickname)}(<span class="${cls}">${scoreStr}</span>)`;
          })
          .join(' / ');
        return `
          <tr>
            <td>#${m.id}</td>
            <td><strong>${escapeHtml(m.room_code)}</strong> · ${escapeHtml(m.room_name)} <span class="badge" style="margin-left:4px;">${escapeHtml(vLabel)}</span></td>
            <td>${renderMatchStatusBadge(m.status)}</td>
            <td>${m.rounds_completed}/${m.rules?.totalRounds || '?'}</td>
            <td style="font-size:12px;">${playersStr}</td>
            <td>${new Date(m.started_at).toLocaleString()}</td>
            <td><button class="btn btn-sm btn-primary" data-m-detail="${m.id}">详情</button></td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-m-detail]').forEach((b) => {
      b.addEventListener('click', () => openMatchDetail(Number(b.dataset.mDetail)));
    });

    renderPager('matches-pager', data.page, Math.ceil(data.total / data.limit), (p) => {
      state.matchesPage = p;
      loadMatches();
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

async function openMatchDetail(matchId) {
  $('match-detail-modal').classList.remove('hidden');
  $('md-body').innerHTML = '<p style="color:var(--adm-muted);">加载中...</p>';
  try {
    await ensureSettingsMeta();
    const data = await apiFetch(`/api/admin/matches/${matchId}`);
    const { match, rounds } = data;
    const matchVariantLabel = variantDisplayName(settingsMeta, match.rules?.variant);
    const rulesSummary = formatRulesSummary(settingsMeta, match.rules || {});
    $('md-title').textContent = `对局 #${match.id} · ${match.room_name}（${match.room_code}）`;

    const standingsHtml = (match.players || [])
      .filter(Boolean)
      .map((p) => {
        const cls = p.totalScore > 0 ? 'score-pos' : p.totalScore < 0 ? 'score-neg' : '';
        const botTag = p.isBot ? `<span class="badge" style="font-size:10px; padding:1px 5px;">${escapeHtml(BOT_LABELS[p.botLevel] || '人机')}</span>` : '';
        return `<span class="md-standing-chip">
          <strong>${escapeHtml(p.nickname)}</strong>${botTag}
          <span style="color:var(--adm-muted);">胜${p.wins ?? 0}</span>
          <span class="${cls}">${p.totalScore > 0 ? '+' : ''}${p.totalScore}</span>
        </span>`;
      })
      .join('');

    const overviewHtml = `
      <div class="md-match-overview">
        <div class="md-overview-top">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="badge badge-gold">${escapeHtml(matchVariantLabel)}</span>
            ${renderMatchStatusBadge(match.status)}
            <span style="font-size:12px; color:var(--adm-muted);">完成 ${match.rounds_completed}/${match.rules?.totalRounds || '?'} 局</span>
          </div>
          <div style="font-size:12px; color:var(--adm-muted);">
            开局：${new Date(match.started_at).toLocaleString()}${match.ended_at ? ` · 结束：${new Date(match.ended_at).toLocaleString()}` : ''}
          </div>
        </div>
        ${rulesSummary ? `<div style="font-size:12px; color:#c8dbd3;">规则：${escapeHtml(rulesSummary)}</div>` : ''}
        <div class="md-standings">${standingsHtml}</div>
      </div>
    `;

    if (!rounds.length) {
      $('md-body').innerHTML = `${overviewHtml}<p style="color:var(--adm-muted);">尚无已结算的小局记录。</p>`;
      return;
    }

    const roundsHtml = rounds
      .map((r) => {
        const s = r.summary || {};
        const variantId = s.variantId || match.rules?.variant || 'sichuan';
        const isHoldem = variantId === 'texasholdem';
        const isHupai = variantId === 'hupai';
        const isDdz = ['doudizhu', 'doudizhu4', 'doudizhu4_ally'].includes(variantId);
        const isPoker = s.category === 'poker' || isHoldem || isHupai || isDdz;
        const isWuhan = variantId === 'wuhan';
        const isSichuanFamily = ['sichuan', 'guai', 'skill'].includes(variantId);

        const names = s.nicknames || [];
        const profiles = s.seatProfiles || [];
        const seatName = (seat) => {
          if (!Number.isInteger(seat) || seat < 0) return '未知';
          return names[seat] || match.players?.[seat]?.nickname || `座位${seat + 1}`;
        };
        const replaceSeatMentions = (txt) =>
          escapeHtml(txt).replace(/座位(\d+)/g, (_, idx) => escapeHtml(seatName(Number(idx) - 1)));

        const endLabel = END_REASON_LABELS[r.end_reason] || '血战结束';
        const vLabel = s.variantName || variantDisplayName(settingsMeta, variantId);
        const dealerSeat = Number.isInteger(s.dealerSeat) ? s.dealerSeat : r.dealer_seat;
        const durStr = formatDurationShort(s.durationMs);

        // Public table context strip
        let publicStripHtml = '';
        if (isHoldem) {
          const streetLbl = STREET_NAMES_CN[s.finalStreet] || s.finalStreet || '';
          const blindInfo = `盲注 ${s.smallBlind ?? '-'}/${s.bigBlind ?? '-'}${s.ante ? ` · 前注 ${s.ante}` : ''}`;
          const potsText = (s.pots || [])
            .map((p) => {
              const wNames = (p.winnerSeats || []).map((ws) => seatName(ws)).join('、');
              return `${escapeHtml(p.name)} ${p.amount}${wNames ? `→${escapeHtml(wNames)}` : ''}`;
            })
            .join(' / ');
          const boardCards = (s.communityCards || []).length
            ? s.communityCards.map((c) => renderCardHtml(c, { size: 'mini' })).join('')
            : '<span style="color:var(--adm-muted);">翻牌前结束，未发公共牌</span>';
          publicStripHtml = `
            <div class="md-public-strip">
              <span class="badge badge-gold">♠ ${escapeHtml(blindInfo)}</span>
              ${streetLbl ? `<span class="badge">结束街：${escapeHtml(streetLbl)}</span>` : ''}
              <span class="badge badge-green">总底池 ${s.totalPot || 0}</span>
              ${potsText ? `<span style="color:var(--adm-muted);">${potsText}</span>` : ''}
              <div style="display:flex; align-items:center; gap:4px; width:100%; margin-top:2px;">
                <span style="color:var(--adm-gold); font-weight:700;">公共牌：</span>
                ${boardCards}
              </div>
            </div>
          `;
        } else if (isDdz) {
          const bidDesc = s.bidMode === 'score' ? `叫分 ${s.bidScore || 0}` : `抢地主 ${s.robCount || 0}次`;
          const springBadge =
            s.springType === 'spring'
              ? '<span class="badge badge-gold">🌸 春天</span>'
              : s.springType === 'anti_spring'
                ? '<span class="badge badge-gold">⚡ 反春天</span>'
                : '';
          const bottomHtml = (s.bottomCards || []).map((c) => renderCardHtml(c, { size: 'mini' })).join('');
          const allyHtml = s.allyCard
            ? `<span style="color:#93c5fd; font-weight:700;">盟友牌：</span>${renderCardHtml(s.allyCard, { size: 'mini' })}<span style="color:#bae6fd;">${s.isSolo ? '1v3独打' : escapeHtml(seatName(s.allySeat))}</span>`
            : '';
          const winPlayHtml =
            s.winningPlay?.cards?.length
              ? `<div style="display:flex; align-items:center; gap:4px; width:100%; margin-top:2px;">
                   <span style="color:#9af7ce; font-weight:700;">收尾牌（${escapeHtml(seatName(s.winningPlay.seat))}）：</span>
                   ${s.winningPlay.cards.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}
                   <span style="color:var(--adm-muted);">${escapeHtml(s.winningPlay.description || '')}</span>
                 </div>`
              : '';
          publicStripHtml = `
            <div class="md-public-strip">
              <span class="badge badge-gold">🃏 ${escapeHtml(bidDesc)} · ×${s.publicMultiplier || 1}倍</span>
              <span class="badge">炸弹 ${s.bombCount || 0} / 王炸 ${s.rocketCount || 0}</span>
              ${springBadge}
              ${bottomHtml ? `<span style="color:var(--adm-gold); font-weight:700;">底牌：</span><div style="display:flex; gap:3px; flex-wrap:wrap;">${bottomHtml}</div>` : ''}
              ${allyHtml}
              ${winPlayHtml}
            </div>
          `;
        } else if (isHupai) {
          const deckLbl = s.jokersWild ? '54张（大小王万能）' : '52张纯博弈';
          const penLbl = s.penaltyMode === 'flat' ? `固定罚分(${(s.baseScore || 1) * 5})` : `按余牌计分(${s.baseScore || 1}/张)`;
          const lr = s.lastReveal;
          const revealTxt = lr
            ? `末次开牌：${escapeHtml(seatName(lr.challengerSeat))} 质疑 ${escapeHtml(seatName(lr.accusedSeat))} 声明 ${escapeHtml(lr.declaredRank)}（${lr.wasBluff ? '抓唬成功' : '质疑失败'}）`
            : '';
          publicStripHtml = `
            <div class="md-public-strip">
              <span class="badge badge-gold">🎭 ${escapeHtml(deckLbl)}</span>
              <span class="badge">${escapeHtml(penLbl)}</span>
              ${Number.isFinite(s.totalPlays) ? `<span class="badge">共出 ${s.totalPlays} 手</span>` : ''}
              ${s.finalDeclaredRank ? `<span class="badge">终局声明 ${escapeHtml(s.finalDeclaredRank)}</span>` : ''}
              ${Number.isFinite(s.discardedCount) ? `<span class="badge">作废 ${s.discardedCount} 张</span>` : ''}
              ${Number.isFinite(s.pileCount) ? `<span class="badge">牌堆余 ${s.pileCount} 张</span>` : ''}
              ${revealTxt ? `<span style="color:var(--adm-muted);">${revealTxt}</span>` : ''}
            </div>
          `;
        } else {
          const bits = [];
          if (Number.isFinite(s.remainingWall)) {
            bits.push(`<span class="badge">牌墙余 ${s.remainingWall} 张</span>`);
          }
          if (isWuhan && (s.piziTile || s.laiziTile)) {
            bits.push(
              `<span style="display:inline-flex; align-items:center; gap:4px;"><span style="color:var(--adm-muted);">皮子</span>${
                s.piziTile ? `<div class="mj-tile" style="width:20px;height:28px;">${renderTileSvg(s.piziTile)}</div>` : '-'
              }<span style="color:var(--adm-gold);">→ 赖子</span>${
                s.laiziTile ? `<div class="mj-tile md-laizi-tile" style="width:20px;height:28px;">${renderTileSvg(s.laiziTile)}</div>` : '-'
              }</span>`
            );
            if (s.isJinDing) bits.push('<span class="badge badge-gold">金顶</span>');
            if (s.baoInfo) {
              bits.push(
                `<span class="badge badge-red">${escapeHtml(s.baoInfo.reason || '包胡')}：${escapeHtml(seatName(s.baoInfo.baoSeat))} 赔 ${s.baoInfo.amount}</span>`
              );
            }
          }
          if (s.guaiRule) {
            bits.push(
              `<span class="badge badge-gold">${escapeHtml(`${s.guaiRule.icon}${s.guaiRule.name}`)}</span>`
            );
            if (s.guaiRule.luckyTile) {
              bits.push(`<span style="color:#f5d896;">幸运牌 ${escapeHtml(tileLabel(s.guaiRule.luckyTile))}</span>`);
            }
          }
          if (s.skillSummary) {
            bits.push(
              `<span class="badge badge-gold">⚡ 释放 ${s.skillSummary.castCount} 次 / 反弹 ${s.skillSummary.reflectCount} 次 / 方向 ${s.skillSummary.turnDirection === -1 ? '顺时针' : '逆时针'}</span>`
            );
          }
          if (isSichuanFamily && Array.isArray(s.gangLedger) && s.gangLedger.length > 0) {
            bits.push(`<span class="badge">杠牌 ${s.gangLedger.length} 次</span>`);
          }
          if (bits.length > 0) {
            publicStripHtml = `<div class="md-public-strip">${bits.join('')}</div>`;
          }
        }

        // Notes & special transfers
        const noteLines = [];
        for (const n of s.notes || []) {
          noteLines.push(replaceSeatMentions(n));
        }
        for (const hz of s.huaZhuList || []) {
          noteLines.push(`🐷 查花猪：${escapeHtml(seatName(hz.fromSeat))} → ${escapeHtml(seatName(hz.toSeat))} ${hz.amount} 分`);
        }
        for (const cj of s.chaJiaoList || []) {
          noteLines.push(`📣 查大叫：${escapeHtml(seatName(cj.fromSeat))} → ${escapeHtml(seatName(cj.toSeat))} ${cj.amount} 分（${cj.fan}番）`);
        }
        for (const ts of s.tuiShuiList || []) {
          noteLines.push(`💸 退税：${escapeHtml(seatName(ts.fromSeat))} 退 ${escapeHtml(seatName(ts.toSeat))} ${ts.amount} 分`);
        }
        const notesHtml = noteLines.length
          ? `<div class="md-notes-box">${noteLines.map((l) => `<div>${l}</div>`).join('')}</div>`
          : '';

        // Players final hands & hand types
        const playersArr = Array.isArray(s.players) && s.players.length > 0
          ? s.players
          : (s.deltas || []).map((delta, idx) => ({ seat: idx, delta }));

        const playersHtml = playersArr
          .map((p) => {
            const seatIdx = p.seat;
            const prof = profiles[seatIdx] || match.players?.[seatIdx];
            const botBadge = prof?.isBot
              ? `<span class="badge" style="font-size:10px; padding:1px 5px;">${escapeHtml(BOT_LABELS[prof.botLevel] || '人机')}</span>`
              : '';
            const deltaVal = Number(p.delta ?? s.deltas?.[seatIdx] ?? 0);
            const deltaCls = deltaVal > 0 ? 'score-pos' : deltaVal < 0 ? 'score-neg' : '';
            const deltaStr = `${deltaVal > 0 ? '+' : ''}${deltaVal}`;

            const statusTags = [];
            let handTypeText = p.handType || '';
            let handTypeCls = '';
            let cardsOrTilesHtml = '';
            const extraDetails = [];

            if (isHoldem) {
              for (const role of p.roles || []) {
                statusTags.push(`<span class="badge badge-gold">${escapeHtml(role)}</span>`);
              }
              if (p.hasWon) statusTags.push('<span class="badge badge-green">赢家</span>');
              else if (p.folded) statusTags.push('<span class="badge">已弃牌</span>');
              else statusTags.push('<span class="badge">摊牌负</span>');
              if (p.allIn) statusTags.push('<span class="badge badge-red">ALL-IN</span>');
              statusTags.push(`<span style="font-size:11px; color:var(--adm-muted);">投入 ${p.totalContribution ?? 0}${p.wonAmount ? ` · 赢得 ${p.wonAmount}` : ''}</span>`);

              const desc = p.handType || p.evaluated?.description || '';
              if (desc) {
                handTypeText = p.folded ? `${desc}（弃牌时牌型）` : desc;
                handTypeCls = p.folded ? 'muted' : '';
              } else {
                handTypeText = p.folded ? '旧记录未留存弃牌牌型' : '未记录牌型';
                handTypeCls = 'muted';
              }

              const bestFiveSet = new Set(p.bestFive || p.evaluated?.bestFive || []);
              if (Array.isArray(p.hand) && p.hand.length > 0) {
                cardsOrTilesHtml = `<div class="md-cards-row">${p.hand
                  .map((c) => renderCardHtml(c, { size: 'mini', extraClass: bestFiveSet.has(c) ? 'md-card-glow' : '' }))
                  .join('')}</div>`;
              } else {
                cardsOrTilesHtml = `<div style="font-size:11px; color:var(--adm-muted); margin-top:4px;">旧记录未留存底牌</div>`;
              }
            } else if (isDdz) {
              if (p.role === 'landlord') statusTags.push(`<span class="ddz-role-badge landlord">${s.isSolo ? '🔥 独打地主' : '🎩 地主'}</span>`);
              else if (p.role === 'ally') statusTags.push('<span class="ddz-role-badge ally">🤝 队友</span>');
              else if (p.role === 'farmer') statusTags.push('<span class="ddz-role-badge farmer">🌾 农民</span>');
              if (p.doubled) statusTags.push('<span class="ddz-double-badge">加倍×2</span>');
              statusTags.push(p.hasWon ? '<span class="badge badge-green">胜</span>' : '<span class="badge">负</span>');
              if (Number.isFinite(p.playCount)) statusTags.push(`<span class="badge">出${p.playCount}手</span>`);
              if (p.bombsPlayed > 0) statusTags.push(`<span class="badge badge-red">炸弹×${p.bombsPlayed}</span>`);

              if (!handTypeText) {
                handTypeText = p.hasWon && (p.remainingCount ?? p.hand?.length ?? 0) === 0 ? '出完获胜' : `余 ${p.remainingCount ?? p.hand?.length ?? 0} 张`;
              }
              handTypeCls = p.hasWon ? '' : 'muted';

              if (Array.isArray(p.hand) && p.hand.length > 0) {
                cardsOrTilesHtml = `<div class="md-cards-row"><span style="font-size:11px; color:var(--adm-muted); margin-right:4px;">余牌：</span>${p.hand
                  .map((c) => renderCardHtml(c, { size: 'mini' }))
                  .join('')}</div>`;
              } else if (p.hasWon) {
                cardsOrTilesHtml = `<div style="font-size:12px; color:#88f0c7; margin-top:4px; font-weight:700;">✨ 手牌已出完</div>`;
              }

              if (Array.isArray(p.initialHand) && p.initialHand.length > 0) {
                extraDetails.push(
                  `<details class="md-details"><summary>起手牌（${p.initialHand.length}张）</summary><div class="md-cards-row">${p.initialHand
                    .map((c) => renderCardHtml(c, { size: 'mini' }))
                    .join('')}</div></details>`
                );
              }
              if (Array.isArray(p.playedHistory) && p.playedHistory.length > 0) {
                extraDetails.push(
                  `<details class="md-details"><summary>出牌记录（${p.playedHistory.length}手）</summary><div class="md-log-list">${p.playedHistory
                    .map(
                      (h, idx) =>
                        `<div>${idx + 1}. ${escapeHtml(h.description || h.name || '出牌')}：${escapeHtml((h.cards || []).map((c) => cardShortLabel(c)).join(' '))}</div>`
                    )
                    .join('')}</div></details>`
                );
              }
            } else if (isHupai) {
              statusTags.push(p.hasWon ? '<span class="badge badge-green">🏆 胜</span>' : `<span class="badge">余 ${p.remainingCount ?? p.hand?.length ?? 0} 张</span>`);
              if (p.successfulBluffs > 0) statusTags.push(`<span class="badge" style="color:#ffd89b;">唬过×${p.successfulBluffs}</span>`);
              if (p.successfulCatches > 0) statusTags.push(`<span class="badge badge-green">抓唬×${p.successfulCatches}</span>`);
              if (p.caughtBluffs > 0) statusTags.push(`<span class="badge badge-red">被抓×${p.caughtBluffs}</span>`);
              if (p.falseAccusations > 0) statusTags.push(`<span class="badge badge-red">误抓×${p.falseAccusations}</span>`);

              if (!handTypeText) {
                handTypeText = p.hasWon ? '清空手牌获胜' : `余 ${p.remainingCount ?? p.hand?.length ?? 0} 张`;
              }
              handTypeCls = p.hasWon ? '' : 'muted';

              if (Array.isArray(p.hand) && p.hand.length > 0) {
                cardsOrTilesHtml = `<div class="md-cards-row"><span style="font-size:11px; color:var(--adm-muted); margin-right:4px;">余牌：</span>${p.hand
                  .map((c) => renderCardHtml(c, { size: 'mini' }))
                  .join('')}</div>`;
              } else if (p.hasWon) {
                cardsOrTilesHtml = `<div style="font-size:12px; color:#88f0c7; margin-top:4px; font-weight:700;">✨ 手牌已清空</div>`;
              }

              if (Array.isArray(p.initialHand) && p.initialHand.length > 0) {
                extraDetails.push(
                  `<details class="md-details"><summary>起手牌（${p.initialHand.length}张）</summary><div class="md-cards-row">${p.initialHand
                    .map((c) => renderCardHtml(c, { size: 'mini' }))
                    .join('')}</div></details>`
                );
              }
            } else {
              // Mahjong (sichuan / wuhan / guai / skill)
              if (p.voidSuit) statusTags.push(`<span class="badge badge-red">缺${SUIT_NAMES[p.voidSuit] || p.voidSuit}</span>`);
              if (isWuhan && p.kaiKouCount > 0) {
                statusTags.push(`<span class="badge">${p.kaiKouCount > 1 ? `开口×${p.kaiKouCount}` : '已开口'}</span>`);
              }
              if (p.hasWon && p.winInfo) {
                const method = p.winInfo.isZimo ? '自摸' : p.winInfo.isQiangGang ? '抢杠胡' : '接炮';
                statusTags.push(
                  `<span class="badge badge-green">${isWuhan ? '' : `${p.winOrder}胡 · `}${method} · ${p.winInfo.fan}番</span>`
                );
                if (isWuhan) {
                  statusTags.push(`<span class="badge">${p.winInfo.isHard ? '硬胡' : '软胡'}</span>`);
                }
                if (p.winInfo.isJinDing) statusTags.push('<span class="badge badge-gold">金顶</span>');
                if (!handTypeText) {
                  const pats = (p.winInfo.patterns || []).map((x) => x.name).join(' + ') || '平胡';
                  handTypeText = `${method} ${p.winInfo.fan}番（${pats}）`;
                }
              } else {
                if (p.isHuaZhu) {
                  statusTags.push('<span class="badge badge-red">花猪</span>');
                  handTypeCls = 'warn';
                } else if (p.isTing) {
                  statusTags.push('<span class="badge badge-gold">听牌</span>');
                  handTypeCls = '';
                } else {
                  statusTags.push('<span class="badge">未胡</span>');
                  handTypeCls = 'muted';
                }
                if (!handTypeText) handTypeText = '未胡';
              }

              const laizi = s.laiziTile || null;
              const meldsHtml = renderAdminMeldsHtml(p.melds, p.bonusGangs, laizi);
              let concealedHtml = '';
              if (p.hasWon && p.winInfo) {
                concealedHtml = `${(p.winInfo.concealedHand || [])
                  .map((t) => `<div class="mj-tile ${laizi && t === laizi ? 'md-laizi-tile' : ''}">${renderTileSvg(t)}</div>`)
                  .join('')}${
                  p.winInfo.winTile
                    ? `<div class="mj-tile md-win-tile ${laizi && p.winInfo.winTile === laizi ? 'md-laizi-tile' : ''}" title="胡牌">${renderTileSvg(p.winInfo.winTile)}</div>`
                    : ''
                }`;
              } else if (Array.isArray(p.hand) && p.hand.length > 0) {
                concealedHtml = p.hand
                  .map((t) => `<div class="mj-tile ${laizi && t === laizi ? 'md-laizi-tile' : ''}">${renderTileSvg(t)}</div>`)
                  .join('');
              }
              if (meldsHtml || concealedHtml) {
                cardsOrTilesHtml = `<div class="md-tiles-wrap">${meldsHtml}<div style="display:flex; gap:1px; flex-wrap:wrap; align-items:center;">${concealedHtml}</div></div>`;
              }

              if (Array.isArray(p.discards) && p.discards.length > 0) {
                extraDetails.push(
                  `<details class="md-details"><summary>弃牌池（${p.discards.length}张）</summary><div style="margin-top:4px; line-height:1.6;">${escapeHtml(
                    p.discards.map((t) => tileLabel(t)).join(' ')
                  )}</div></details>`
                );
              }
              if (Array.isArray(p.remainingSkills) && p.remainingSkills.length > 0) {
                extraDetails.push(
                  `<details class="md-details"><summary>剩余技能（${p.remainingSkills.length}个）</summary><div style="margin-top:4px;">${escapeHtml(
                    p.remainingSkills.map((sk) => `${sk.icon}${sk.name}`).join(' / ')
                  )}</div></details>`
                );
              }
            }

            return `
              <div class="md-player-row">
                <div class="md-player-head">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <strong>座${seatIdx + 1} · ${escapeHtml(seatName(seatIdx))}</strong>
                    ${botBadge}
                    ${statusTags.join('')}
                  </div>
                  <span class="${deltaCls}" style="font-size:14px;">本局 ${deltaStr}</span>
                </div>
                ${
                  handTypeText
                    ? `<div class="md-hand-type-line"><span style="color:var(--adm-muted);">牌型：</span><span class="md-hand-type-pill ${handTypeCls}">${escapeHtml(handTypeText)}</span></div>`
                    : ''
                }
                ${cardsOrTilesHtml}
                ${extraDetails.join('')}
              </div>
            `;
          })
          .join('');

        // Collapsible round event logs
        const roundLogs = [];
        if (isHoldem && Array.isArray(s.actionLog) && s.actionLog.length > 0) {
          roundLogs.push(
            `<details class="md-details"><summary>本手行动流水（${s.actionLog.length}条）</summary><div class="md-log-list">${s.actionLog
              .map((entry) => `<div>${escapeHtml(formatHoldemLogEntry(entry, seatName))}</div>`)
              .join('')}</div></details>`
          );
        }
        if (isHupai && Array.isArray(s.challengeHistory) && s.challengeHistory.length > 0) {
          roundLogs.push(
            `<details class="md-details"><summary>开牌质疑记录（${s.challengeHistory.length}次）</summary><div class="md-log-list">${s.challengeHistory
              .map(
                (ch, idx) =>
                  `<div>${idx + 1}. ${escapeHtml(seatName(ch.challengerSeat))} 质疑 ${escapeHtml(seatName(ch.accusedSeat))} 声明 ${escapeHtml(ch.declaredRank)} → 翻出 ${escapeHtml((ch.revealedCards || []).map((c) => cardShortLabel(c)).join(' '))}（${ch.wasBluff ? '抓唬成功' : '质疑失败'}，${escapeHtml(seatName(ch.penaltySeat))} 收 ${ch.penaltyCount} 张）</div>`
              )
              .join('')}</div></details>`
          );
        }
        if (Array.isArray(s.skillSummary?.logs) && s.skillSummary.logs.length > 0) {
          roundLogs.push(
            `<details class="md-details"><summary>技能释放记录（${s.skillSummary.logs.length}条）</summary><div class="md-log-list">${s.skillSummary.logs
              .map(
                (lg, idx) =>
                  `<div>${idx + 1}. ${escapeHtml(`${lg.icon || '⚡'}${lg.name || lg.skillId || ''}`)}：${escapeHtml(seatName(lg.seat))}${Number.isInteger(lg.targetSeat) ? ` → ${escapeHtml(seatName(lg.targetSeat))}` : ''}${lg.summary ? `（${replaceSeatMentions(lg.summary)}）` : ''}</div>`
              )
              .join('')}</div></details>`
          );
        }
        if (Array.isArray(s.gangLedger) && s.gangLedger.length > 0) {
          const gangTypeNames = { AN_GANG: '暗杠', MING_GANG: '明杠', BU_GANG: '补杠' };
          roundLogs.push(
            `<details class="md-details"><summary>杠牌流水（${s.gangLedger.length}笔）</summary><div class="md-log-list">${s.gangLedger
              .map((gl, idx) => {
                const pays = (gl.payments || []).map((py) => `${seatName(py.fromSeat)}-${py.amount}`).join('，');
                const flags = [gl.transferred ? '已转移' : '', gl.refunded ? '已退税' : ''].filter(Boolean).join('/');
                return `<div>${idx + 1}. ${escapeHtml(seatName(gl.gangSeat))} ${escapeHtml(gangTypeNames[gl.gangType] || gl.gangType)}【${escapeHtml(tileLabel(gl.tile))}】${pays ? `（${escapeHtml(pays)}）` : ''}${flags ? ` [${flags}]` : ''}</div>`;
              })
              .join('')}</div></details>`
          );
        }

        return `
          <div class="md-round-card">
            <div class="md-round-head">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <strong style="font-size:14px;">第 ${r.round_number} 局（${escapeHtml(endLabel)}）</strong>
                <span class="badge badge-gold">${escapeHtml(vLabel)}</span>
                <span class="badge">${isHoldem ? 'BTN' : '庄'}：${escapeHtml(seatName(dealerSeat))}</span>
                ${durStr ? `<span class="badge">耗时 ${escapeHtml(durStr)}</span>` : ''}
              </div>
              <div class="md-round-meta">
                <span>${new Date(r.created_at).toLocaleString()}</span>
              </div>
            </div>
            ${publicStripHtml}
            ${notesHtml}
            ${playersHtml}
            ${roundLogs.join('')}
          </div>
        `;
      })
      .join('');

    $('md-body').innerHTML = `${overviewHtml}${roundsHtml}`;
  } catch (err) {
    $('md-body').innerHTML = `<p style="color:#ff9b94;">${escapeHtml(err.message)}</p>`;
  }
}

// ---- Settings ----
let settingsMeta = null; // { variants, common_rule_fields }
let settingsBaseRules = null;

function renderSettingsVariantFields(variantId, values) {
  const v = getVariantMeta(settingsMeta, variantId);
  renderRuleFields($('set-variant-fields'), v.ruleFields || [], values || v.defaultRules || {}, {
    idPrefix: 'set-rule-',
    numberInputs: true,
    labelPrefix: '默认',
  });
}

async function loadSettings() {
  try {
    const data = await apiFetch('/api/admin/settings');
    const s = data.settings;
    const r = s.default_rules || {};
    settingsMeta = { variants: data.variants, common_rule_fields: data.common_rule_fields };
    const variantId = getVariantMeta(settingsMeta, r.variant).id;
    settingsBaseRules = { ...r, variant: variantId };
    $('set-variant').innerHTML = getVariantList(settingsMeta)
      .map((v) => `<option value="${v.id}">${v.subtitle ? `${v.name}·${v.subtitle}` : v.name}</option>`)
      .join('');
    $('set-variant').value = variantId;
    renderSettingsVariantFields(variantId, r);
    $('set-total-rounds').value = String(r.totalRounds ?? 8);
    $('set-timeout').value = r.turnTimeoutSec ?? 30;
    $('set-bot-delay').value = s.bot_delay_ms ?? 700;
    $('set-init-chips').value = s.initial_chips ?? 1000;
    $('set-allow-guest').value = String(s.allow_guest !== false);
    $('set-allow-register').value = String(s.allow_register !== false);
    $('set-maintenance').value = String(Boolean(s.maintenance_mode));
    $('set-announcement').value = s.announcement || '';
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---- Audit Logs ----
async function loadAudits() {
  try {
    const data = await apiFetch(`/api/admin/audit-logs?page=${state.auditPage}&limit=20`);
    $('adm-audit-tbody').innerHTML = (data.items || [])
      .map(
        (a) => `
        <tr>
          <td>${new Date(a.created_at).toLocaleString()}</td>
          <td>${escapeHtml(a.admin_username)}</td>
          <td><span class="badge badge-gold">${escapeHtml(a.action)}</span></td>
          <td>${escapeHtml(a.target_type)}:${escapeHtml(a.target_id)}</td>
          <td style="font-size:12px; color:var(--adm-muted); max-width:320px; word-break:break-all;">${escapeHtml(JSON.stringify(a.details))}</td>
        </tr>`
      )
      .join('');
    renderPager('audit-pager', data.page, Math.ceil(data.total / data.limit), (p) => {
      state.auditPage = p;
      loadAudits();
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderPager(elId, page, totalPages, onPage) {
  const tp = Math.max(1, totalPages || 1);
  const el = $(elId);
  el.innerHTML = `
    <button class="btn btn-sm" ${page <= 1 ? 'disabled' : ''} data-pg="${page - 1}">上一页</button>
    <span>第 ${page} / ${tp} 页</span>
    <button class="btn btn-sm" ${page >= tp ? 'disabled' : ''} data-pg="${page + 1}">下一页</button>
  `;
  el.querySelectorAll('[data-pg]').forEach((b) => {
    b.addEventListener('click', () => onPage(Number(b.dataset.pg)));
  });
}

function showDashboard(user) {
  state.admin = user;
  $('adm-whoami').textContent = `${user.nickname} (@${user.username})`;
  $('adm-login-screen').classList.add('hidden');
  $('adm-app').classList.remove('hidden');
  ensureSettingsMeta();
  connectAdminWs();
  switchTab('overview');
}

function bindEvents() {
  $('adm-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await apiFetch('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('adm-user').value,
          password: $('adm-pass').value,
        }),
      });
      state.token = data.token;
      localStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      showDashboard(data.user);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('btn-adm-logout').addEventListener('click', () => {
    apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    if (state.ws) state.ws.close();
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    state.token = '';
    state.admin = null;
    $('adm-app').classList.add('hidden');
    $('adm-login-screen').classList.remove('hidden');
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-goto-pwd').addEventListener('click', () => switchTab('settings'));
  $('btn-refresh-overview').addEventListener('click', loadOverview);
  $('btn-refresh-rooms').addEventListener('click', loadRooms);
  $('btn-refresh-matches').addEventListener('click', loadMatches);
  $('btn-refresh-audit').addEventListener('click', loadAudits);

  $('broadcast-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = $('broadcast-msg').value.trim();
    if (!message) return;
    try {
      await apiFetch('/api/admin/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          message,
          saveAsAnnouncement: $('broadcast-pin').checked,
        }),
      });
      $('broadcast-msg').value = '';
      showToast('已发送全服广播');
      loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('btn-adm-create-room').addEventListener('click', async () => {
    if (!settingsMeta) {
      try {
        const data = await apiFetch('/api/admin/settings');
        settingsMeta = { variants: data.variants, common_rule_fields: data.common_rule_fields };
      } catch {
        // ignore
      }
    }
    const sel = $('adm-new-room-variant');
    if (sel) {
      sel.innerHTML = getVariantList(settingsMeta)
        .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.subtitle ? `${v.name}·${v.subtitle}` : v.name)}（${v.playerCount || 4}人）</option>`)
        .join('');
    }
    $('adm-create-room-modal').classList.remove('hidden');
  });
  $('btn-close-adm-create').addEventListener('click', () => $('adm-create-room-modal').classList.add('hidden'));
  $('adm-create-room-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const botOpt = $('adm-new-room-bots').value;
    const variantId = $('adm-new-room-variant')?.value;
    try {
      await apiFetch('/api/admin/rooms', {
        method: 'POST',
        body: JSON.stringify({
          name: $('adm-new-room-name').value.trim(),
          rules: variantId ? { variant: variantId } : undefined,
          fillBots: botOpt !== 'none',
          botLevel: botOpt === 'none' ? 'normal' : botOpt,
        }),
      });
      $('adm-create-room-modal').classList.add('hidden');
      showToast('房间已创建');
      loadRooms();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('btn-close-rd').addEventListener('click', () => {
    state.watchingRoomCode = null;
    $('room-detail-modal').classList.add('hidden');
  });
  $('btn-close-md').addEventListener('click', () => $('match-detail-modal').classList.add('hidden'));
  $('btn-close-ua').addEventListener('click', () => $('user-action-modal').classList.add('hidden'));

  $('btn-search-users').addEventListener('click', () => {
    state.usersPage = 1;
    loadUsers();
  });
  $('user-filter').addEventListener('change', () => {
    state.usersPage = 1;
    loadUsers();
  });
  $('match-status-filter').addEventListener('change', () => {
    state.matchesPage = 1;
    loadMatches();
  });

  $('set-variant').addEventListener('change', () => {
    const variantId = $('set-variant').value;
    renderSettingsVariantFields(
      variantId,
      settingsBaseRules && settingsBaseRules.variant === variantId ? settingsBaseRules : null
    );
  });

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const variant = getVariantMeta(settingsMeta, $('set-variant').value);
      const nextDefaultRules = {
        variant: variant.id,
        ...readRuleFields($('set-variant-fields'), variant.ruleFields || []),
        totalRounds: Number($('set-total-rounds').value),
        turnTimeoutSec: Number($('set-timeout').value),
      };
      const res = await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_rules: nextDefaultRules,
          bot_delay_ms: Number($('set-bot-delay').value),
          initial_chips: Number($('set-init-chips').value),
          allow_guest: $('set-allow-guest').value === 'true',
          allow_register: $('set-allow-register').value === 'true',
          maintenance_mode: $('set-maintenance').value === 'true',
          announcement: $('set-announcement').value.trim(),
        }),
      });
      settingsBaseRules = res.settings?.default_rules || nextDefaultRules;
      showToast('全局配置已保存并生效');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('change-pwd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await apiFetch('/api/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({
          oldPassword: $('pwd-old').value,
          newPassword: $('pwd-new').value,
        }),
      });
      $('pwd-old').value = '';
      $('pwd-new').value = '';
      $('default-pwd-warn').classList.toggle('hidden', !data.defaultPasswordWarning);
      showToast('管理员密码已更新');
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function init() {
  bindEvents();
  if (state.token) {
    try {
      const me = await apiFetch('/api/me');
      if (me.user?.role === 'admin') {
        showDashboard(me.user);
        return;
      }
    } catch {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      state.token = '';
    }
  }
}

init();
