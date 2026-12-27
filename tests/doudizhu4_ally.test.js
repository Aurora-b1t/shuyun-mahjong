import test from 'node:test';
import assert from 'node:assert/strict';
import { DouDizhu4AllyRound } from '../src/engine/variants/doudizhu4_ally/round.js';
import { runAutoStep } from '../src/engine/variants/doudizhu4_ally/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

test('doudizhu4_ally: 12+6 single-deck dealing, secret ally privacy, reveal on play, and 2v2 zero-sum', () => {
  const r = new DouDizhu4AllyRound({
    dealerSeat: 0,
    rules: { bidMode: 'score', baseScore: 2, allowDouble: true, allowSoloCall: false },
  });
  assert.equal(r.playerCount, 4);
  assert.equal(r.bottomCards.length, 6);
  assert.deepEqual(r.players.map((p) => p.hand.length), [12, 12, 12, 12]);
  assert.equal(r.players.reduce((s, p) => s + p.hand.length, 0) + r.bottomCards.length, 54);

  // 0 叫 3 分成为地主，进入 CALL_ALLY 阶段（拿 18 张）
  assert.equal(r.performAction(0, { type: 'BID', score: 3 }).ok, true);
  assert.equal(r.phase, 'CALL_ALLY');
  assert.equal(r.landlordSeat, 0);
  assert.equal(r.players[0].hand.length, 18);

  // 非地主不可喊队友；allowSoloCall=false 时不能喊自己手牌或明牌独打
  assert.equal(r.performAction(1, { type: 'CALL_ALLY', card: r.players[2].hand[0] }).ok, false);
  assert.equal(r.performAction(0, { type: 'CALL_ALLY', solo: true }).ok, false);
  assert.equal(r.performAction(0, { type: 'CALL_ALLY', card: r.players[0].hand[0] }).ok, false);

  // 地主喊座位 2 手里的一张牌作为盟友牌
  const allyCard = r.players[2].hand[0];
  assert.equal(r.performAction(0, { type: 'CALL_ALLY', card: allyCard }).ok, true);
  assert.equal(r.phase, 'DOUBLING');
  assert.equal(r.allyCard, allyCard);
  assert.equal(r.allySeat, 2);
  assert.equal(r.isSolo, false);
  assert.equal(r.allyRevealed, false);

  // 严格隐私验证：未亮牌前，地主(0)和农民(1,3)都看不到谁是暗队友；只有暗队友(2)和管理员能看到！
  const v0 = r.getPlayerView(0);
  const v1 = r.getPlayerView(1);
  const v2 = r.getPlayerView(2);
  const vAdm = r.getAdminView();
  assert.equal(v0.allySeat, null);
  assert.equal(v0.players[2].role, 'unknown');
  assert.equal(v1.allySeat, null);
  assert.equal(v1.players[2].role, 'unknown');
  assert.equal(v2.allySeat, 2);
  assert.equal(v2.players[2].role, 'ally');
  assert.equal(vAdm.allySeat, 2);
  assert.equal(vAdm.players[2].role, 'ally');

  // 完成加倍（座位 0 加倍，其余不加倍）进入出牌
  assert.equal(r.performAction(0, { type: 'DOUBLE' }).ok, true);
  assert.equal(r.performAction(1, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.performAction(2, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.performAction(3, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.phase, 'PLAYING');

  // 构造简洁出牌：0 出 S3 -> 1 过 -> 2 打出盟友牌（单张压过，假定为 RJ）触发全桌亮身份并立刻走完获胜！
  r.allyCard = 'RJ';
  r.players[0].hand = ['S3', 'H4'];
  r.players[1].hand = ['S5'];
  r.players[2].hand = ['RJ'];
  r.players[3].hand = ['S6'];

  assert.equal(r.performAction(0, { type: 'PLAY', cards: ['S3'] }).ok, true);
  assert.equal(r.allyRevealed, false);
  assert.equal(r.performAction(1, { type: 'PASS' }).ok, true);
  assert.equal(r.performAction(2, { type: 'PLAY', cards: ['RJ'] }).ok, true);

  // 座位 2（队友）走完 -> 地主阵营(0, 2) 胜，身份已全桌公开，且农民未出牌触发春天(×2)！
  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.allyRevealed, true);
  assert.equal(r.settlement.landlordWon, true);
  assert.equal(r.settlement.springType, 'spring');
  // 叫分3 * 春天2 = 6；座位0加倍 -> (0 vs 1)=2*12=24, (0 vs 3)=24 => 0:+48
  // 座位2未加倍 -> (2 vs 1)=2*6=12, (2 vs 3)=12 => 2:+24; 农民1,3 各 -(24+12)=-36
  assert.deepEqual(r.settlement.deltas, [48, -36, 24, -36]);
  assert.equal(r.settlement.deltas.reduce((a, b) => a + b, 0), 0);
  assert.equal(r.settlement.players[0].hasWon, true);
  assert.equal(r.settlement.players[2].hasWon, true);
  assert.equal(r.settlement.players[1].hasWon, false);
  assert.equal(r.settlement.players[3].hasWon, false);
});

test('doudizhu4_ally: overt 1v3 solo call & secret self-card solo call both double multiplier cleanly', () => {
  // 1. 明牌独打（solo: true）立即公开并倍数 ×2
  const rSolo = new DouDizhu4AllyRound({
    dealerSeat: 0,
    rules: { bidMode: 'rob', baseScore: 1, allowSoloCall: true, enableSpring: false },
  });
  assert.equal(rSolo.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(rSolo.performAction(1, { type: 'PASS_BID' }).ok, true);
  assert.equal(rSolo.performAction(2, { type: 'PASS_BID' }).ok, true);
  assert.equal(rSolo.performAction(3, { type: 'PASS_BID' }).ok, true);
  assert.equal(rSolo.phase, 'CALL_ALLY');

  assert.equal(rSolo.performAction(0, { type: 'CALL_ALLY', solo: true }).ok, true);
  assert.equal(rSolo.isSolo, true);
  assert.equal(rSolo.allyRevealed, true);
  assert.equal(rSolo.getPublicMultiplier(), 2);

  rSolo.players[0].hand = ['RJ'];
  rSolo.players[1].hand = ['S3'];
  rSolo.players[2].hand = ['S4'];
  rSolo.players[3].hand = ['S5'];
  assert.equal(rSolo.performAction(0, { type: 'PLAY', cards: ['RJ'] }).ok, true);
  assert.equal(rSolo.phase, 'FINISHED');
  assert.deepEqual(rSolo.settlement.deltas, [6, -2, -2, -2]);

  // 2. 暗喊自己手牌：打出前对外不泄露 isSolo 和 ×2 倍数，打出后真相大白！
  const rSecretSolo = new DouDizhu4AllyRound({
    dealerSeat: 0,
    rules: { bidMode: 'rob', baseScore: 1, allowSoloCall: true, enableSpring: false },
  });
  rSecretSolo.performAction(0, { type: 'CALL' });
  rSecretSolo.performAction(1, { type: 'PASS_BID' });
  rSecretSolo.performAction(2, { type: 'PASS_BID' });
  rSecretSolo.performAction(3, { type: 'PASS_BID' });
  const ownCard = rSecretSolo.players[0].hand[0];
  assert.equal(rSecretSolo.performAction(0, { type: 'CALL_ALLY', card: ownCard }).ok, true);
  assert.equal(rSecretSolo.isSolo, true);
  assert.equal(rSecretSolo.allyRevealed, false);
  // 对其他玩家视图既不暴露 isSolo 也不提前暴露 ×2
  const farmerView = rSecretSolo.getPlayerView(1);
  assert.equal(farmerView.isSolo, false);
  assert.equal(farmerView.multiplier, 1);
  // 打出该牌后全桌揭晓 ×2
  assert.equal(rSecretSolo.performAction(0, { type: 'PLAY', cards: [ownCard] }).ok, true);
  assert.equal(rSecretSolo.allyRevealed, true);
  assert.equal(rSecretSolo.getPlayerView(1).isSolo, true);
  assert.equal(rSecretSolo.getPlayerView(1).multiplier, 2);
});

test('doudizhu4_ally stress test: 40 full 4-bot rounds across levels & rules with exact zero-sum', () => {
  const v = getVariant('doudizhu4_ally');
  assert.ok(v);
  assert.equal(v.playerCount, 4);
  assert.equal(v.category, 'poker');
  assert.equal(v.tableLayout, 'doudizhu');

  const levels = ['easy', 'normal', 'hard'];
  for (let i = 0; i < 40; i += 1) {
    const rules = sanitizeRules({
      variant: 'doudizhu4_ally',
      bidMode: i % 3 === 0 ? 'score' : 'rob',
      baseScore: [1, 2, 5][i % 3],
      maxMultiplier: [32, 64, 0][i % 3],
      allowSoloCall: i % 2 === 0,
      allowDouble: i % 2 === 1,
      enableSpring: i % 4 !== 0,
    });
    const round = createRoundForRules(rules, { dealerSeat: i % 4, roundNumber: i + 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 700) {
      const pending = round.getPendingSeats();
      assert.ok(pending.length > 0, `No pending seats at round ${i} step ${steps}`);
      const ok = runAutoStep(round, pending, (s) => levels[(s + i) % 3]);
      assert.equal(ok, true, `AutoStep failed at round ${i} step ${steps} phase=${round.phase}`);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `Round ${i} did not finish within 700 steps`);
    assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0);
    assert.ok(round.players.some((p) => p.hand.length === 0));
  }
});
