import { renderTileSvg, SUIT_NAMES, tileLabel } from './tilesSvg.js';
import { getVariantList, getVariantMeta, renderRuleFields, readRuleFields } from './variants.js';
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
      return `
        <tr>
          <td><strong>${escapeHtml(r.code)}</strong></td>
          <td>${escapeHtml(r.name)}</td>
          <td>${statusBadge}</td>
          <td>${r.playerCount}/4（人机 ${r.botCount}）</td>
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
      const voidBadge = gp?.voidSuit ? `<span class="badge badge-red">缺${SUIT_NAMES[gp.voidSuit]}</span>` : '';
      const winBadge = gp?.hasWon ? `<span class="badge badge-green">${gp.winOrder}胡</span>` : '';

      const handHtml = gp?.hand
        ? `<div class="mini-tiles-row">${gp.hand.map((t) => `<div class="mj-tile">${renderTileSvg(t)}</div>`).join('')}</div>`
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
              ${roleTag} ${voidBadge} ${winBadge}
              <span style="font-size:12px; color:var(--adm-gold);">总分 ${s.totalScore}</span>
            </div>
            ${seatOp}
          </div>
          ${handHtml}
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
      </div>
      <div style="display:flex; gap:6px;">
        <input id="rd-notice-input" class="input" style="width:200px; padding:6px 10px;" placeholder="向该房间发公告..." />
        <button id="btn-rd-notice" class="btn btn-sm btn-primary">发送</button>
        <button id="btn-rd-dissolve" class="btn btn-sm btn-danger">解散房间</button>
      </div>
    </div>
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
async function loadMatches() {
  try {
    const status = $('match-status-filter').value;
    const data = await apiFetch(`/api/admin/matches?page=${state.matchesPage}&limit=15&status=${encodeURIComponent(status)}`);
    const tbody = $('adm-matches-tbody');
    tbody.innerHTML = (data.items || [])
      .map((m) => {
        const playersStr = (m.players || [])
          .filter(Boolean)
          .map((p) => `${escapeHtml(p.nickname)}(${p.totalScore >= 0 ? '+' : ''}${p.totalScore})`)
          .join(' / ');
        return `
          <tr>
            <td>#${m.id}</td>
            <td><strong>${escapeHtml(m.room_code)}</strong> · ${escapeHtml(m.room_name)}</td>
            <td><span class="badge">${escapeHtml(m.status)}</span></td>
            <td>${m.rounds_completed}</td>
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
    const data = await apiFetch(`/api/admin/matches/${matchId}`);
    const { match, rounds } = data;
    $('md-title').textContent = `对局 #${match.id} · ${match.room_name}（${match.room_code}）`;
    if (!rounds.length) {
      $('md-body').innerHTML = '<p style="color:var(--adm-muted);">尚无已结算的小局记录。</p>';
      return;
    }
    $('md-body').innerHTML = rounds
      .map((r) => {
        const s = r.summary;
        const names = s.nicknames || [];
        const line = (s.deltas || [])
          .map((d, idx) => `${escapeHtml(names[idx] || `座${idx + 1}`)}: <strong>${d >= 0 ? '+' : ''}${d}</strong>`)
          .join(' | ');
        const endLabel =
          r.end_reason === 'wall_empty'
            ? '流局'
            : r.end_reason === 'hu'
              ? '胡牌结束'
              : r.end_reason === 'ended_early'
                ? '提前结束'
                : '血战结束';
        const guaiBadge = s.guaiRule
          ? ` <span class="badge badge-gold">${escapeHtml(`${s.guaiRule.icon}${s.guaiRule.name}`)}</span>`
          : '';
        const skillBadge = s.skillSummary
          ? ` <span class="badge badge-gold">⚡技能麻将（放${s.skillSummary.castCount}次/反${s.skillSummary.reflectCount}次）</span>`
          : '';
        return `
          <div class="god-seat-box">
            <div style="display:flex; justify-content:space-between; font-size:13px; gap:8px; flex-wrap:wrap;">
              <strong>第 ${r.round_number} 局（${endLabel}）${guaiBadge}${skillBadge}</strong>
              <span>${new Date(r.created_at).toLocaleTimeString()}</span>
            </div>
            <div style="font-size:12px; margin-top:4px;">${line}</div>
          </div>
        `;
      })
      .join('');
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

  $('btn-adm-create-room').addEventListener('click', () => $('adm-create-room-modal').classList.remove('hidden'));
  $('btn-close-adm-create').addEventListener('click', () => $('adm-create-room-modal').classList.add('hidden'));
  $('adm-create-room-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const botOpt = $('adm-new-room-bots').value;
    try {
      await apiFetch('/api/admin/rooms', {
        method: 'POST',
        body: JSON.stringify({
          name: $('adm-new-room-name').value.trim(),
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
