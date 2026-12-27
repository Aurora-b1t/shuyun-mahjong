import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.js';
import {
  listVariants,
  sanitizeRules,
  createRoundForRules,
} from '../src/engine/variants/index.js';

function waitForWsMessage(ws, predicate, timeoutMs = 8000) {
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
  await authPromise;
  return ws;
}

test('all 9 variants produce complete getRecordSummary with hand types and cards/tiles for every seat', () => {
  const variants = listVariants();
  assert.ok(variants.length >= 9);

  for (const variant of variants) {
    const rules = sanitizeRules({ variant: variant.id });
    const round = createRoundForRules(rules, { dealerSeat: 0, roundNumber: 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 600) {
      const pending = round.getPendingSeats();
      assert.ok(pending.length > 0, `${variant.id} stalled with no pending seats`);
      const mutated = variant.runAutoStep(round, pending, () => 'normal');
      assert.equal(mutated, true, `${variant.id} auto step failed at step ${steps}`);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `${variant.id} did not finish within 600 steps`);
    assert.equal(typeof round.getRecordSummary, 'function', `${variant.id} missing getRecordSummary`);

    const rec = round.getRecordSummary();
    assert.equal(rec.variantId, variant.id);
    assert.equal(rec.category, variant.category);
    assert.equal(rec.players.length, round.players.length);

    for (const p of rec.players) {
      assert.equal(typeof p.handType, 'string', `${variant.id} seat ${p.seat} handType must be string`);
      assert.ok(p.handType.length > 0, `${variant.id} seat ${p.seat} handType must be non-empty`);
    }

    if (variant.category === 'mahjong') {
      assert.ok(Number.isInteger(rec.remainingWall), `${variant.id} missing integer remainingWall`);
      for (const p of rec.players) {
        const hasTiles =
          Array.isArray(p.hand) || (p.winInfo && Array.isArray(p.winInfo.concealedHand));
        assert.equal(hasTiles, true, `${variant.id} seat ${p.seat} missing tiles`);
        assert.equal(Array.isArray(p.discards), true, `${variant.id} seat ${p.seat} missing discards`);
      }
      if (variant.id === 'skill') {
        for (const p of rec.players) {
          assert.equal(Array.isArray(p.remainingSkills), true);
        }
      }
    } else if (['doudizhu', 'doudizhu4', 'doudizhu4_ally'].includes(variant.id)) {
      assert.ok(rec.winningPlay, `${variant.id} missing winningPlay`);
      for (const p of rec.players) {
        assert.ok(Array.isArray(p.initialHand) && p.initialHand.length > 0, `${variant.id} missing initialHand`);
        assert.equal(Array.isArray(p.playedHistory), true, `${variant.id} missing playedHistory`);
      }
    } else if (variant.id === 'hupai') {
      assert.equal(Array.isArray(rec.challengeHistory), true);
      for (const p of rec.players) {
        assert.ok(Array.isArray(p.initialHand) && p.initialHand.length > 0);
      }
    } else if (variant.id === 'texasholdem') {
      assert.ok(Array.isArray(rec.actionLog) && rec.actionLog.length > 0);
      for (const p of rec.players) {
        assert.equal(p.hand.length, 2, 'texasholdem record must include all hole cards');
        assert.ok(p.evaluated && p.evaluated.description.length > 0);
      }
    }
  }
});

test('admin matches API persists enriched round records for Sichuan Mahjong and Texas Holdem fold win', async () => {
  const app = await createAppServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    botDelayMs: 15,
    heartbeatIntervalMs: 0,
  });
  const base = `http://127.0.0.1:${app.port}`;

  try {
    const adminLogin = await (
      await fetch(`${base}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin123' }),
      })
    ).json();
    const adminHeaders = { Authorization: `Bearer ${adminLogin.token}` };

    const g1 = await (
      await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '记录玩家A' }),
      })
    ).json();
    const g2 = await (
      await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: '记录玩家B' }),
      })
    ).json();

    const ws1 = await connectWs(app.port, g1.token);
    const ws2 = await connectWs(app.port, g2.token);

    // 1. 四川麻将 1 局
    const mjCreatedP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.rules.variant === 'sichuan');
    ws1.send(JSON.stringify({ type: 'CREATE_ROOM', name: '川麻记录测试', rules: { variant: 'sichuan', totalRounds: 1, swapThree: false } }));
    await mjCreatedP;

    const mjFillP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats.every(Boolean));
    ws1.send(JSON.stringify({ type: 'FILL_BOTS', level: 'normal' }));
    await mjFillP;

    const mjStartP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing');
    ws1.send(JSON.stringify({ type: 'START_MATCH' }));
    await mjStartP;

    const mjFinP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished', 15000);
    ws1.send(JSON.stringify({ type: 'TOGGLE_TRUSTEE', trustee: true }));
    await mjFinP;

    const mjLeftP = waitForWsMessage(ws1, (m) => m.type === 'LEFT_ROOM');
    ws1.send(JSON.stringify({ type: 'LEAVE_ROOM' }));
    await mjLeftP;

    // 2. 德州扑克 2 人局：seat 0 主动弃牌，验证 seat 1 亮牌获胜 + 后台保留双方底牌与牌型
    const thCreatedP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.rules.variant === 'texasholdem');
    ws1.send(JSON.stringify({ type: 'CREATE_ROOM', name: '德州弃牌亮牌测试', rules: { variant: 'texasholdem', seatCount: 2, smallBlind: 5, totalRounds: 1 } }));
    const thCreated = await thCreatedP;
    const thCode = thCreated.room.code;

    const thJoinP = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.code === thCode);
    ws2.send(JSON.stringify({ type: 'JOIN_ROOM', roomCode: thCode }));
    await thJoinP;

    const thReadyP = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.seats[1]?.ready === true);
    ws2.send(JSON.stringify({ type: 'TOGGLE_READY' }));
    await thReadyP;

    const thStartP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'playing' && m.room.game?.variantId === 'texasholdem');
    ws1.send(JSON.stringify({ type: 'START_MATCH' }));
    await thStartP1;

    const thFinP1 = waitForWsMessage(ws1, (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished');
    const thFinP2 = waitForWsMessage(ws2, (m) => m.type === 'ROOM_STATE' && m.room.status === 'finished');
    ws1.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'FOLD' } }));
    const [fin1, fin2] = await Promise.all([thFinP1, thFinP2]);

    // 玩家视角下：弃牌胜者(seat 1)已公布底牌和牌型，弃牌方(seat 0)对对手保持隐藏
    assert.equal(fin1.room.game.settlement.endReason, 'all_fold');
    assert.equal(fin1.room.game.settlement.players[1].hand.length, 2);
    assert.ok(fin1.room.game.settlement.players[1].evaluated.description.length > 0);
    assert.equal(fin2.room.game.settlement.players[0].hand, null);
    assert.equal(fin2.room.game.settlement.players[1].hand.length, 2);

    // 后台历史记录 API 检查
    const listRes = await (await fetch(`${base}/api/admin/matches?limit=10`, { headers: adminHeaders })).json();
    assert.equal(listRes.items.length, 2);

    const mjMatch = listRes.items.find((m) => m.rules.variant === 'sichuan');
    const thMatch = listRes.items.find((m) => m.rules.variant === 'texasholdem');
    assert.ok(mjMatch && thMatch);

    const mjDetail = await (await fetch(`${base}/api/admin/matches/${mjMatch.id}`, { headers: adminHeaders })).json();
    const mjSum = mjDetail.rounds[0].summary;
    assert.equal(mjSum.variantId, 'sichuan');
    assert.equal(mjSum.variantName, '四川麻将');
    assert.equal(mjSum.category, 'mahjong');
    assert.equal(mjSum.seatProfiles.length, 4);
    assert.ok(mjSum.rulesSnapshot);
    assert.ok(mjSum.durationMs >= 0);
    for (const p of mjSum.players) {
      assert.ok(typeof p.handType === 'string' && p.handType.length > 0);
      assert.equal(Array.isArray(p.discards), true);
    }

    const thDetail = await (await fetch(`${base}/api/admin/matches/${thMatch.id}`, { headers: adminHeaders })).json();
    const thSum = thDetail.rounds[0].summary;
    assert.equal(thSum.variantId, 'texasholdem');
    assert.equal(thSum.variantName, '德州扑克');
    assert.equal(thSum.category, 'poker');
    assert.equal(thSum.finalStreet, 'PREFLOP');
    assert.equal(thSum.seatProfiles.length, 2);
    assert.ok(thSum.rulesSnapshot);
    assert.ok(thSum.durationMs >= 0);
    assert.ok(thSum.actionLog.length >= 3);
    for (const p of thSum.players) {
      assert.equal(p.hand.length, 2);
      assert.ok(typeof p.handType === 'string' && p.handType.length > 0);
    }

    ws1.close();
    ws2.close();
  } finally {
    await app.close();
  }
});
