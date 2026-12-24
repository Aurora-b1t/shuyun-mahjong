import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.js';
import { chooseSwapThree, chooseDingQue } from '../src/engine/variants/sichuan/bot.js';

function waitForWsMessage(ws, predicate, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, timeoutMs);

    const onMsg = (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (predicate(data)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(data);
      }
    };

    ws.addEventListener('message', onMsg);
  });
}

async function connectWs(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  const authPromise = waitForWsMessage(ws, (m) => m.type === 'AUTH_OK' || m.type === 'AUTH_ERROR');
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const authMsg = await authPromise;
  return { ws, authMsg };
}

test('End-to-end Player Auth, WS Multiplayer + Bots, Privacy, Admin God-View, Ban & Audit', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 20,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;

  try {
    // 1. Public config & static assets
    const cfgRes = await fetch(`${base}/api/public/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.allow_guest, true);
    assert.equal(cfg.default_rules?.variant, 'sichuan');
    assert.ok(Array.isArray(cfg.variants));
    const scVariant = cfg.variants.find((v) => v.id === 'sichuan');
    assert.ok(scVariant && Array.isArray(scVariant.ruleFields) && scVariant.ruleFields.length > 0);
    assert.ok(Array.isArray(cfg.common_rule_fields) && cfg.common_rule_fields.length > 0);

    const tileRes = await fetch(`${base}/assets/tiles/B8.svg`);
    assert.equal(tileRes.status, 200);
    assert.match(tileRes.headers.get('content-type') || '', /image\/svg\+xml/);

    const sndRes = await fetch(`${base}/assets/sounds/discard.wav`);
    assert.equal(sndRes.status, 200);
    assert.match(sndRes.headers.get('content-type') || '', /audio\/wav/);

    // 2. Guest auth + Register + Duplicate check
    const gRes = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '麻将阿川' }),
    });
    assert.equal(gRes.status, 200);
    const guest = await gRes.json();
    assert.equal(guest.user.nickname, '麻将阿川');

    const regRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend1', password: 'pw1234', nickname: '成都老铁' }),
    });
    assert.equal(regRes.status, 201);
    const regUser = await regRes.json();

    const dupRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend1', password: 'pw1234', nickname: '重复号' }),
    });
    assert.equal(dupRes.status, 409);

    // 3. Connect both via WS
    const { ws: ws1, authMsg: a1 } = await connectWs(app.port, guest.token);
    const { ws: ws2, authMsg: a2 } = await connectWs(app.port, regUser.token);
    assert.equal(a1.type, 'AUTH_OK');
    assert.equal(a2.type, 'AUTH_OK');

    // 4. Create room -> Join -> Fill bots -> Start 1-round match
    const p1RoomCreated = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE');
    ws1.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '老铁开黑房',
        rules: { totalRounds: 1, swapThree: true, baseScore: 1, maxFan: 4 },
      })
    );
    const s1 = await p1RoomCreated;
    const roomCode = s1.room.code;
    assert.equal(s1.room.seats[0].nickname, '麻将阿川');

    const p2Joined = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.code === roomCode);
    ws2.send(JSON.stringify({ type: 'JOIN_ROOM', roomCode }));
    const s2 = await p2Joined;
    assert.equal(s2.room.mySeat, 1);

    // Player 2 toggles ready
    const p1ReadySeen = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats[1]?.ready === true);
    ws2.send(JSON.stringify({ type: 'TOGGLE_READY' }));
    await p1ReadySeen;

    // Player 1 fills remaining 2 seats with bots
    const p1Bots = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4
    );
    ws1.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await p1Bots;

    // Start match -> enters SWAP_THREE
    const p1Started = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.phase === 'SWAP_THREE'
    );
    const p2Started = waitForWsMessage(
      ws2,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.phase === 'SWAP_THREE'
    );
    ws1.send(JSON.stringify({ type: 'START_MATCH' }));
    const [r1Start, r2Start] = await Promise.all([p1Started, p2Started]);

    // Verify hand privacy: Seat 0 sees own hand, Seat 1 hand is hidden (null)
    assert.equal(Array.isArray(r1Start.room.game.players[0].hand), true);
    assert.equal(r1Start.room.game.players[1].hand, null);
    assert.equal(r2Start.room.game.players[0].hand, null);
    assert.equal(Array.isArray(r2Start.room.game.players[1].hand), true);

    // Both humans submit SWAP_THREE -> bots auto-complete -> transitions to DING_QUE
    const p1DingQue = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'DING_QUE'
    );
    const p2DingQue = waitForWsMessage(
      ws2,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'DING_QUE'
    );
    ws1.send(
      JSON.stringify({
        type: 'SWAP_THREE',
        tiles: chooseSwapThree(r1Start.room.game.players[0].hand),
      })
    );
    ws2.send(
      JSON.stringify({
        type: 'SWAP_THREE',
        tiles: chooseSwapThree(r2Start.room.game.players[1].hand),
      })
    );
    const [dq1, dq2] = await Promise.all([p1DingQue, p2DingQue]);

    // Both submit DING_QUE -> transitions to PLAYING
    const p1Playing = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'PLAYING'
    );
    ws1.send(
      JSON.stringify({
        type: 'DING_QUE',
        suit: chooseDingQue(dq1.room.game.players[0].hand),
      })
    );
    ws2.send(
      JSON.stringify({
        type: 'DING_QUE',
        suit: chooseDingQue(dq2.room.game.players[1].hand),
      })
    );
    await p1Playing;

    // 5. Admin API Checks (Non-admin blocked, Admin login, God-View, Chips, Settings, Ban, Dissolve, Audit)
    const forbidAdmin = await fetch(`${base}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${regUser.token}` },
    });
    assert.equal(forbidAdmin.status, 403);

    const adminLoginRes = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminLogin = await adminLoginRes.json();
    assert.equal(adminLogin.defaultPasswordWarning, true);
    const adminHeaders = {
      Authorization: `Bearer ${adminLogin.token}`,
      'Content-Type': 'application/json',
    };

    const ovRes = await fetch(`${base}/api/admin/overview`, { headers: adminHeaders });
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.equal(ov.activeRooms, 1);
    assert.equal(ov.playingRooms, 1);
    assert.equal(ov.activeBots, 2);

    // Admin God-View sees ALL 4 concealed hands!
    const roomDetailRes = await fetch(`${base}/api/admin/rooms/${roomCode}`, { headers: adminHeaders });
    assert.equal(roomDetailRes.status, 200);
    const roomDetail = await roomDetailRes.json();
    for (let s = 0; s < 4; s += 1) {
      assert.equal(Array.isArray(roomDetail.room.game.players[s].hand), true);
      assert.ok(roomDetail.room.game.players[s].hand.length >= 13);
    }

    // Complete the match by enabling trustee on both humans -> verify SQLite match & history
    const finishedPromise = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished',
      10000
    );
    ws1.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    ws2.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    const finMsg = await finishedPromise;
    assert.equal(finMsg.room.game.phase, 'FINISHED');
    assert.equal(
      finMsg.room.game.settlement.deltas.reduce((a, b) => a + b, 0),
      0
    );

    const histRes = await fetch(`${base}/api/history`, {
      headers: { Authorization: `Bearer ${regUser.token}` },
    });
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.matches.length, 1);
    assert.equal(hist.matches[0].rounds.length, 1);

    // Adjust friend1 chips
    const chipsRes = await fetch(`${base}/api/admin/users/${regUser.user.id}/chips`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ delta: 500, reason: '测试奖励' }),
    });
    assert.equal(chipsRes.status, 200);
    const chipsData = await chipsRes.json();
    assert.equal(chipsData.user.chips, regUser.user.chips + finMsg.room.game.settlement.deltas[1] + 500);

    // Update settings
    const setRes = await fetch(`${base}/api/admin/settings`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ announcement: '今晚茶馆全天开放！' }),
    });
    assert.equal(setRes.status, 200);
    const setData = await setRes.json();
    assert.equal(setData.settings.announcement, '今晚茶馆全天开放！');

    // Ban friend1 -> WS closes & re-login fails
    const ws2Closed = new Promise((resolve) => ws2.addEventListener('close', resolve, { once: true }));
    const banRes = await fetch(`${base}/api/admin/users/${regUser.user.id}/status`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ status: 'banned', reason: '测试封禁' }),
    });
    assert.equal(banRes.status, 200);
    await ws2Closed;

    const bannedLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend1', password: 'pw1234' }),
    });
    assert.equal(bannedLogin.status, 403);

    // Dissolve room -> ws1 notified
    const dissolvedPromise = waitForWsMessage(ws1, (m) => m.type === 'ROOM_DISSOLVED');
    const disRes = await fetch(`${base}/api/admin/rooms/${roomCode}/dissolve`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ reason: '测试解散' }),
    });
    assert.equal(disRes.status, 200);
    const disMsg = await dissolvedPromise;
    assert.equal(disMsg.reason, '测试解散');

    // Audit logs recorded
    const auditRes = await fetch(`${base}/api/admin/audit-logs`, { headers: adminHeaders });
    assert.equal(auditRes.status, 200);
    const audits = await auditRes.json();
    assert.ok(audits.items.some((a) => a.action === 'DISSOLVE_ROOM'));
    assert.ok(audits.items.some((a) => a.action === 'BAN_USER'));
    assert.ok(audits.items.some((a) => a.action === 'ADJUST_CHIPS'));

    ws1.close();
  } finally {
    await app.close();
  }
});

test('supports early match ending for solo bot matches and multi-human unanimous voting', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 40,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;

  try {
    const guestPost = async (nickname) => {
      const res = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };

    const g1 = await guestPost('独行侠');
    const g2 = await guestPost('川麻老哥');
    const { ws: ws1 } = await connectWs(app.port, g1.token);
    const { ws: ws2 } = await connectWs(app.port, g2.token);

    // 1. Solo human + 3 bots: END_MATCH_EARLY ends immediately with final settlement & supports RESTART_MATCH
    const soloCreated = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE');
    ws1.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '单人提前结束测试',
        rules: { totalRounds: 8, swapThree: false },
      })
    );
    const soloRoom = await soloCreated;
    assert.equal(soloRoom.room.status, 'waiting');

    const soloBots = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4
    );
    ws1.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await soloBots;

    const soloStarted = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing'
    );
    ws1.send(JSON.stringify({ type: 'START_MATCH' }));
    await soloStarted;

    const soloEndedP = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished'
    );
    ws1.send(JSON.stringify({ type: 'END_MATCH_EARLY' }));
    const soloEnded = await soloEndedP;
    assert.equal(soloEnded.room.earlyEnded, true);
    assert.equal(soloEnded.room.completedRounds, 0);
    assert.equal(soloEnded.room.game.settlement.endReason, 'ended_early');
    assert.deepEqual(soloEnded.room.game.settlement.deltas, [0, 0, 0, 0]);

    const soloRestartedP = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.earlyEnded === false
    );
    ws1.send(JSON.stringify({ type: 'RESTART_MATCH' }));
    const soloRestarted = await soloRestartedP;
    assert.equal(soloRestarted.room.currentRound, 1);

    const soloLeftP = waitForWsMessage(ws1, (m) => m.type === 'LEFT_ROOM');
    ws1.send(JSON.stringify({ type: 'LEAVE_ROOM' }));
    await soloLeftP;

    // 2. Multi-human room: rejection cancels vote cleanly; unanimous agreement ends match
    const setupTwoHumanRoom = async () => {
      const p1Created = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'waiting');
      ws1.send(
        JSON.stringify({
          type: 'CREATE_ROOM',
          name: '双人投票测试',
          rules: { totalRounds: 4, swapThree: false },
        })
      );
      const r1 = await p1Created;
      const code = r1.room.code;

      const p2Joined = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.code === code);
      ws2.send(JSON.stringify({ type: 'JOIN_ROOM', roomCode: code }));
      await p2Joined;

      const p1Ready = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats[1]?.ready === true);
      ws2.send(JSON.stringify({ type: 'TOGGLE_READY' }));
      await p1Ready;

      const p1Bots = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4);
      ws1.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
      await p1Bots;

      const p1Started = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing');
      const p2Started = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing');
      ws1.send(JSON.stringify({ type: 'START_MATCH' }));
      await Promise.all([p1Started, p2Started]);
      return code;
    };

    const codeA = await setupTwoHumanRoom();
    const voteStartedP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.endVote !== null);
    const voteStartedP2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.endVote !== null);
    ws1.send(JSON.stringify({ type: 'END_MATCH_EARLY' }));
    const [v1, v2] = await Promise.all([voteStartedP1, voteStartedP2]);
    assert.equal(v1.room.endVote.initiatorSeat, 0);
    assert.equal(v2.room.endVote.votes[0], 'agree');

    const voteCancelledP1 = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.endVote === null && m.room.status === 'playing'
    );
    ws2.send(JSON.stringify({ type: 'VOTE_END_MATCH', agree: false }));
    const cancelledState = await voteCancelledP1;
    assert.equal(cancelledState.room.status, 'playing');

    // Cleanly dissolve room A via admin or leave? Wait: createRoom automatically leaves waiting room, not playing; let's dissolve via admin!
    const adminLoginRes = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    const adminLogin = await adminLoginRes.json();
    const disP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_DISSOLVED');
    const disP2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_DISSOLVED');
    await fetch(`${base}/api/admin/rooms/${codeA}/dissolve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '切换第二轮投票用例' }),
    });
    await Promise.all([disP1, disP2]);

    // Room B: unanimous agree finishes match early for both humans
    await setupTwoHumanRoom();
    const vote2P2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.endVote !== null);
    ws1.send(JSON.stringify({ type: 'END_MATCH_EARLY' }));
    await vote2P2;

    const finP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished');
    const finP2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished');
    ws2.send(JSON.stringify({ type: 'VOTE_END_MATCH', agree: true }));
    const [f1, f2] = await Promise.all([finP1, finP2]);
    assert.equal(f1.room.earlyEnded, true);
    assert.equal(f2.room.earlyEnded, true);
    assert.equal(f1.room.game.settlement.endReason, 'ended_early');

    ws1.close();
    ws2.close();
  } finally {
    await app.close();
  }
});

test('handles CORS headers and OPTIONS preflight for Capacitor origins', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;

  try {
    const preflightHttps = await fetch(`${base}/api/auth/guest`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://localhost',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    });
    assert.equal(preflightHttps.status, 204);
    assert.equal(preflightHttps.headers.get('access-control-allow-origin'), 'https://localhost');
    assert.equal(preflightHttps.headers.get('vary'), 'Origin');
    assert.match(preflightHttps.headers.get('access-control-allow-methods') || '', /POST/);
    assert.match(preflightHttps.headers.get('access-control-allow-headers') || '', /Authorization/);
    assert.match(preflightHttps.headers.get('access-control-allow-headers') || '', /Content-Type/);

    const preflightHttp = await fetch(`${base}/api/auth/guest`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(preflightHttp.status, 204);
    assert.equal(preflightHttp.headers.get('access-control-allow-origin'), 'http://localhost');

    const allowedGet = await fetch(`${base}/api/public/config`, {
      headers: { Origin: 'http://localhost' },
    });
    assert.equal(allowedGet.status, 200);
    assert.equal(allowedGet.headers.get('access-control-allow-origin'), 'http://localhost');
    assert.equal(allowedGet.headers.get('vary'), 'Origin');

    const blockedGet = await fetch(`${base}/api/public/config`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedGet.status, 200);
    assert.equal(blockedGet.headers.get('access-control-allow-origin'), null);

    const blockedOptions = await fetch(`${base}/api/public/config`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedOptions.status, 204);
    assert.equal(blockedOptions.headers.get('access-control-allow-origin'), null);
  } finally {
    await app.close();
  }
});

test('broadcasts turnDeadlineAt and serverNow when turnTimeoutSec is enabled, and clears it on unlimited/trustee', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 20,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;

  try {
    const gRes = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '倒计时测试员' }),
    });
    assert.equal(gRes.status, 200);
    const guest = await gRes.json();

    const { ws } = await connectWs(app.port, guest.token);

    // 1. Timed room (30s)
    const createdP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE' && m.room.status === 'waiting');
    ws.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '限时倒计时测试房',
        rules: { totalRounds: 1, swapThree: true, turnTimeoutSec: 30 },
      })
    );
    await createdP;

    const filledP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4
    );
    ws.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await filledP;

    const swapStartP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.phase === 'SWAP_THREE'
    );
    ws.send(JSON.stringify({ type: 'START_MATCH' }));
    const swapStart = await swapStartP;

    assert.equal(typeof swapStart.room.serverNow, 'number');
    assert.equal(typeof swapStart.room.turnDeadlineAt, 'number');
    const swapRemaining = swapStart.room.turnDeadlineAt - swapStart.room.serverNow;
    assert.ok(swapRemaining > 25000 && swapRemaining <= 31000, `Unexpected SWAP_THREE remaining: ${swapRemaining}`);

    // Submit SWAP_THREE -> enter DING_QUE -> verify turnDeadlineAt
    const dingQueP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'DING_QUE'
    );
    ws.send(
      JSON.stringify({
        type: 'SWAP_THREE',
        tiles: chooseSwapThree(swapStart.room.game.players[0].hand),
      })
    );
    const dingQue = await dingQueP;
    assert.equal(typeof dingQue.room.serverNow, 'number');
    assert.equal(typeof dingQue.room.turnDeadlineAt, 'number');
    const dqRemaining = dingQue.room.turnDeadlineAt - dingQue.room.serverNow;
    assert.ok(dqRemaining > 25000 && dqRemaining <= 31000, `Unexpected DING_QUE remaining: ${dqRemaining}`);

    // Submit DING_QUE -> enter PLAYING (seat 0 is dealer) -> verify turnDeadlineAt
    const playingP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'PLAYING' && m.room.game?.currentTurnSeat === 0
    );
    ws.send(
      JSON.stringify({
        type: 'DING_QUE',
        suit: chooseDingQue(dingQue.room.game.players[0].hand),
      })
    );
    const playing = await playingP;
    assert.equal(typeof playing.room.serverNow, 'number');
    assert.equal(typeof playing.room.turnDeadlineAt, 'number');
    const playRemaining = playing.room.turnDeadlineAt - playing.room.serverNow;
    assert.ok(playRemaining > 25000 && playRemaining <= 31000, `Unexpected PLAYING remaining: ${playRemaining}`);

    // Enable trustee -> turnDeadlineAt clears to null
    const trusteeP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.seats[0]?.trustee === true
    );
    ws.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    const trusteeState = await trusteeP;
    assert.equal(trusteeState.room.turnDeadlineAt, null);

    // Leave solo-human room cleanly
    const dissolvedP = waitForWsMessage(ws, (m) => m.type === 'ROOM_DISSOLVED' || m.type === 'LEFT_ROOM');
    ws.send(JSON.stringify({ type: 'LEAVE_ROOM' }));
    await dissolvedP;

    // 2. Unlimited room (turnTimeoutSec: 0)
    const createdUnlimitedP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE' && m.room.status === 'waiting');
    ws.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '不限时测试房',
        rules: { totalRounds: 1, swapThree: false, turnTimeoutSec: 0 },
      })
    );
    await createdUnlimitedP;

    const filledUnlimitedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4
    );
    ws.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await filledUnlimitedP;

    const startUnlimitedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing'
    );
    ws.send(JSON.stringify({ type: 'START_MATCH' }));
    const startUnlimited = await startUnlimitedP;
    assert.equal(typeof startUnlimited.room.serverNow, 'number');
    assert.equal(startUnlimited.room.turnDeadlineAt, null);

    ws.close();
  } finally {
    await app.close();
  }
});

test('serves interactive prop assets and broadcasts unlimited spam THROW_PROP events', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 40,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;

  const collectWsMessages = (ws, predicate, expectedCount, timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      const collected = [];
      const timer = setTimeout(() => {
        ws.removeEventListener('message', onMsg);
        reject(new Error(`Timed out collecting WS messages (${collected.length}/${expectedCount})`));
      }, timeoutMs);

      const onMsg = (ev) => {
        let data;
        try {
          data = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (predicate(data)) {
          collected.push(data);
          if (collected.length >= expectedCount) {
            clearTimeout(timer);
            ws.removeEventListener('message', onMsg);
            resolve(collected);
          }
        }
      };

      ws.addEventListener('message', onMsg);
    });

  try {
    // 1. Verify prop visual & audio assets are served cleanly
    const assetChecks = [
      ['/assets/props/flower.png', /image\/png/],
      ['/assets/props/egg.png', /image\/png/],
      ['/assets/props/egg-splat.svg', /image\/svg\+xml/],
      ['/assets/props/bomb-boom.png', /image\/png/],
      ['/assets/sounds/props/throw.mp3', /audio\/mpeg/],
      ['/assets/sounds/props/flower.mp3', /audio\/mpeg/],
      ['/assets/sounds/props/egg.mp3', /audio\/mpeg/],
      ['/assets/sounds/props/bomb.mp3', /audio\/mpeg/],
    ];
    for (const [assetPath, mimeRe] of assetChecks) {
      const res = await fetch(`${base}${assetPath}`);
      assert.equal(res.status, 200, `Expected 200 for ${assetPath}`);
      assert.match(res.headers.get('content-type') || '', mimeRe, `MIME mismatch for ${assetPath}`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.ok(buf.length > 5120, `Asset too small for ${assetPath}: ${buf.length}`);
    }

    // 2. Setup 2-human + 2-bot room
    const g1Res = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '送花大王' }),
    });
    const g2Res = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '鸡蛋靶子' }),
    });
    const g1 = await g1Res.json();
    const g2 = await g2Res.json();

    const { ws: ws1 } = await connectWs(app.port, g1.token);
    const { ws: ws2 } = await connectWs(app.port, g2.token);

    const createdP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE');
    ws1.send(JSON.stringify({ type: 'CREATE_ROOM', name: '互动狂扔测试房', rules: { swapThree: false } }));
    const created = await createdP;
    const roomCode = created.room.code;

    const joinedP = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.code === roomCode);
    ws2.send(JSON.stringify({ type: 'JOIN_ROOM', roomCode }));
    await joinedP;

    const filledP = waitForWsMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.room.seats.filter(Boolean).length === 4
    );
    ws1.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    const filledState = await filledP;
    const botSeat2Name = filledState.room.seats[2].nickname;

    const readyP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats[1]?.ready === true);
    ws2.send(JSON.stringify({ type: 'TOGGLE_READY' }));
    await readyP;

    const startP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing');
    const startP2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing');
    ws1.send(JSON.stringify({ type: 'START_MATCH' }));
    await Promise.all([startP1, startP2]);

    const errorsSeen = [];
    const onErr = (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d.type === 'ACTION_ERROR') errorsSeen.push(d);
      } catch {
        // ignore
      }
    };
    ws1.addEventListener('message', onErr);
    ws2.addEventListener('message', onErr);

    // 3. Test all 6 props across human seat (1) and bot seat (2)
    const allProps = ['flower', 'egg', 'tomato', 'bomb', 'beer', 'kiss'];
    const p1All = collectWsMessages(ws1, (m) => m.type === 'PROP_THROWN', allProps.length);
    const p2All = collectWsMessages(ws2, (m) => m.type === 'PROP_THROWN', allProps.length);

    allProps.forEach((propId, idx) => {
      const targetSeat = idx % 2 === 0 ? 1 : 2;
      ws1.send(JSON.stringify({ type: 'THROW_PROP', targetSeat, propId }));
    });

    const [r1All, r2All] = await Promise.all([p1All, p2All]);
    assert.deepEqual(
      r1All.map((m) => m.event.propId),
      allProps
    );
    assert.deepEqual(
      r2All.map((m) => m.event.propId),
      allProps
    );
    assert.equal(r1All[0].event.fromSeat, 0);
    assert.equal(r1All[0].event.fromNickname, '送花大王');
    assert.equal(r1All[0].event.targetSeat, 1);
    assert.equal(r1All[0].event.targetNickname, '鸡蛋靶子');
    assert.equal(r1All[1].event.targetSeat, 2);
    assert.equal(r1All[1].event.targetNickname, botSeat2Name);

    // 4. Unlimited rapid spam test: 25 zero-delay throws
    const spamCount = 25;
    const p1Spam = collectWsMessages(ws1, (m) => m.type === 'PROP_THROWN', spamCount);
    const p2Spam = collectWsMessages(ws2, (m) => m.type === 'PROP_THROWN', spamCount);

    for (let i = 0; i < spamCount; i += 1) {
      ws1.send(
        JSON.stringify({
          type: 'THROW_PROP',
          targetSeat: 1,
          propId: i % 2 === 0 ? 'egg' : 'flower',
        })
      );
    }

    const [s1Msgs, s2Msgs] = await Promise.all([p1Spam, p2Spam]);
    assert.equal(s1Msgs.length, spamCount);
    assert.equal(s2Msgs.length, spamCount);
    assert.equal(errorsSeen.length, 0);

    // Ensure chatHistory was not polluted by prop events
    const roomObj = app.roomManager.rooms.get(roomCode);
    assert.equal(
      roomObj.chatHistory.some((c) => c.propId || String(c.text).includes('THROW_PROP')),
      false
    );

    ws1.removeEventListener('message', onErr);
    ws2.removeEventListener('message', onErr);

    // 5. Invalid throw error-path checks
    const selfErrP = waitForWsMessage(ws1, (m) => m.type === 'ACTION_ERROR');
    ws1.send(JSON.stringify({ type: 'THROW_PROP', targetSeat: 0, propId: 'egg' }));
    const selfErr = await selfErrP;
    assert.match(selfErr.error, /不能对自己/);

    const unknownErrP = waitForWsMessage(ws1, (m) => m.type === 'ACTION_ERROR');
    ws1.send(JSON.stringify({ type: 'THROW_PROP', targetSeat: 1, propId: 'laser' }));
    const unknownErr = await unknownErrP;
    assert.match(unknownErr.error, /未知互动道具/);

    const seatErrP = waitForWsMessage(ws1, (m) => m.type === 'ACTION_ERROR');
    ws1.send(JSON.stringify({ type: 'THROW_PROP', targetSeat: 9, propId: 'flower' }));
    const seatErr = await seatErrP;
    assert.match(seatErr.error, /目标座位不存在/);

    ws1.close();
    ws2.close();
  } finally {
    await app.close();
  }
});

test('Wuhan Mahjong end-to-end room creation, 1-round bot match, and DB persistence', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 20,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;
  try {
    const cfgRes = await fetch(`${base}/api/public/config`);
    const cfg = await cfgRes.json();
    const wuhan = cfg.variants.find((v) => v.id === 'wuhan');
    assert.ok(wuhan, 'wuhan variant should be listed in /api/public/config');
    assert.equal(wuhan.tileKinds.length, 34);

    const gRes = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '汉口雀友' }),
    });
    const guest = await gRes.json();

    const { ws } = await connectWs(app.port, guest.token);
    const createdP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE');
    ws.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '武汉红中赖子房',
        rules: { variant: 'wuhan', totalRounds: 1, baseScore: 2, fanMode: 'koukou' },
      })
    );
    const created = await createdP;
    assert.equal(created.room.rules.variant, 'wuhan');
    assert.equal(created.room.rules.fanMode, 'koukou');

    const filledP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE' && m.room.seats.every(Boolean));
    ws.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await filledP;

    const startedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.phase === 'PLAYING'
    );
    ws.send(JSON.stringify({ type: 'START_MATCH' }));
    await startedP;

    // 托管自己，让 4 家自动打完 1 局武汉麻将
    const finishedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished' && m.room.game?.phase === 'FINISHED',
      15000
    );
    ws.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    const finished = await finishedP;

    assert.equal(finished.room.game.variantId, 'wuhan');
    assert.ok(finished.room.game.piziTile);
    assert.ok(finished.room.game.laiziTile);
    assert.equal(
      finished.room.game.settlement.deltas.reduce((a, b) => a + b, 0),
      0
    );

    const histRes = await fetch(`${base}/api/history`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    const hist = await histRes.json();
    assert.equal(hist.matches.length, 1);
    assert.equal(hist.matches[0].rules.variant, 'wuhan');

    ws.close();
  } finally {
    await app.close();
  }
});

test('Guai Mahjong end-to-end room creation, high maxFan, 1-round bot match, and DB persistence', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 20,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;
  try {
    const cfgRes = await fetch(`${base}/api/public/config`);
    const cfg = await cfgRes.json();
    const guai = cfg.variants.find((v) => v.id === 'guai');
    assert.ok(guai, 'guai variant should be listed in /api/public/config');
    const maxFanField = guai.ruleFields.find((f) => f.key === 'maxFan');
    assert.ok(maxFanField);
    assert.equal(maxFanField.max, 20);

    const gRes = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '怪规则雀友' }),
    });
    const guest = await gRes.json();

    const { ws } = await connectWs(app.port, guest.token);
    const createdP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE');
    ws.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '高封顶怪规则房',
        rules: { variant: 'guai', totalRounds: 1, maxFan: 16, guaiRule: 'random' },
      })
    );
    const created = await createdP;
    assert.equal(created.room.rules.variant, 'guai');
    assert.equal(created.room.rules.maxFan, 16);

    const filledP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE' && m.room.seats.every(Boolean));
    ws.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await filledP;

    const startedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.guaiRule
    );
    ws.send(JSON.stringify({ type: 'START_MATCH' }));
    const started = await startedP;
    assert.ok(started.room.game.guaiRule.id);

    const finishedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished' && m.room.game?.phase === 'FINISHED',
      15000
    );
    ws.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    const finished = await finishedP;

    assert.equal(finished.room.game.variantId, 'guai');
    assert.ok(finished.room.game.settlement.guaiRule?.id);
    assert.equal(
      finished.room.game.settlement.deltas.reduce((a, b) => a + b, 0),
      0
    );

    const histRes = await fetch(`${base}/api/history`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    const hist = await histRes.json();
    assert.equal(hist.matches.length, 1);
    assert.equal(hist.matches[0].rules.variant, 'guai');
    assert.equal(hist.matches[0].rules.maxFan, 16);
    assert.ok(hist.matches[0].rounds[0].summary.guaiRule?.id);

    ws.close();
  } finally {
    await app.close();
  }
});

test('Skill Mahjong end-to-end room creation, player skill casting via WS, 1-round match, and DB persistence', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 20,
    heartbeatIntervalMs: 0,
  });

  const base = `http://127.0.0.1:${app.port}`;
  try {
    const cfgRes = await fetch(`${base}/api/public/config`);
    const cfg = await cfgRes.json();
    const skillVar = cfg.variants.find((v) => v.id === 'skill');
    assert.ok(skillVar, 'skill variant should be listed in /api/public/config');
    assert.equal(skillVar.tileKinds.length, 27);
    assert.ok(skillVar.ruleFields.some((f) => f.key === 'skillsPerPlayer'));
    assert.ok(skillVar.ruleFields.some((f) => f.key === 'skillPool'));

    const gRes = await fetch(`${base}/api/auth/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '技能雀友' }),
    });
    const guest = await gRes.json();

    const { ws } = await connectWs(app.port, guest.token);
    const createdP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE');
    ws.send(
      JSON.stringify({
        type: 'CREATE_ROOM',
        name: '恶搞技能麻将房',
        rules: {
          variant: 'skill',
          totalRounds: 1,
          swapThree: false,
          skillsPerPlayer: 4,
          skillPool: 'all',
          baseScore: 2,
        },
      })
    );
    const created = await createdP;
    assert.equal(created.room.rules.variant, 'skill');
    assert.equal(created.room.rules.skillsPerPlayer, 4);

    const filledP = waitForWsMessage(ws, (m) => m.type === 'ROOM_STATE' && m.room.seats.every(Boolean));
    ws.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await filledP;

    const startedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.skillState
    );
    ws.send(JSON.stringify({ type: 'START_MATCH' }));
    const started = await startedP;
    assert.equal(started.room.game.skillState.mySkills.length, 4);
    assert.equal(started.room.game.players[1].skillCount, 4);
    assert.equal(started.room.game.players[1].skills, undefined);

    // 玩家手动定缺条子进入行牌阶段（庄家是座位 0，轮到自己）
    const playingP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.game?.phase === 'PLAYING' && m.room.game?.subPhase === 'TURN_ACTION'
    );
    ws.send(JSON.stringify({ type: 'DING_QUE', suit: 'B' }));
    const playing = await playingP;

    // 若抽到了可主动释放的技能牌，通过 WS 亲自释放 1 张
    const castableAction = playing.room.game.validActions.find((a) => a.type === 'CAST_SKILL');
    if (castableAction && castableAction.skills.length > 0) {
      const pick = castableAction.skills[0];
      const payload = { type: 'CAST_SKILL', instanceId: pick.instanceId };
      if (pick.targetType === 'opponent' || pick.targetType === 'opponent_and_tile') {
        payload.targetSeat = pick.validTargets[0];
      }
      if (pick.targetType === 'self_tile' || pick.targetType === 'opponent_and_tile') {
        payload.giveTile = playing.room.game.players[0].hand[0];
      }
      const afterCastP = waitForWsMessage(
        ws,
        (m) =>
          m.type === 'ROOM_STATE' &&
          (m.room.game?.skillState?.skillUsedThisTurn === true ||
            m.room.game?.events?.some((ev) => ev.type === 'SKILL_CAST'))
      );
      ws.send(JSON.stringify({ type: 'GAME_ACTION', action: payload }));
      const afterCast = await afterCastP;
      assert.ok(afterCast.room.game.events.some((ev) => ev.type === 'SKILL_CAST'));
    }

    // 托管打完 1 局，验证零和与历史入库
    const finishedP = waitForWsMessage(
      ws,
      (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished' && m.room.game?.phase === 'FINISHED',
      15000
    );
    ws.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    const finished = await finishedP;

    assert.equal(finished.room.game.variantId, 'skill');
    assert.ok(finished.room.game.settlement.skillSummary);
    assert.equal(
      finished.room.game.settlement.deltas.reduce((a, b) => a + b, 0),
      0
    );

    const histRes = await fetch(`${base}/api/history`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    const hist = await histRes.json();
    assert.equal(hist.matches.length, 1);
    assert.equal(hist.matches[0].rules.variant, 'skill');
    assert.ok(hist.matches[0].rounds[0].summary.skillSummary);

    ws.close();
  } finally {
    await app.close();
  }
});
