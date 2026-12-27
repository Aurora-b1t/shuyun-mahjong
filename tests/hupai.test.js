import test from 'node:test';
import assert from 'node:assert/strict';
import { HuPaiRound } from '../src/engine/variants/hupai/round.js';
import { runAutoStep } from '../src/engine/variants/hupai/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

test('hupai round: privacy, lead/follow/pass pile clear, bluff catch, wild joker truth, and final challenge', () => {
  const r = new HuPaiRound({ dealerSeat: 0, rules: { seatCount: 4, deckMode: 'jokers_wild', baseScore: 2 } });
  assert.equal(r.playerCount, 4);
  assert.equal(r.subPhase, 'LEAD');
  assert.equal(r.players.reduce((s, p) => s + p.hand.length, 0), 54);

  // 控制手牌测试各种分支（保持牌总数守恒以便验证）
  r.players[0].hand = ['SA', 'HA', 'D3', 'C4'];
  r.players[1].hand = ['CA', 'BJ', 'H7', 'S8'];
  r.players[2].hand = ['DA', 'S9', 'H9'];
  r.players[3].hand = ['SK', 'HK', 'CK'];

  // 1. 领出必须声明点数且不能过牌/质疑
  assert.equal(r.performAction(0, { type: 'PASS' }).ok, false);
  assert.equal(r.performAction(0, { type: 'CHALLENGE' }).ok, false);
  assert.equal(r.performAction(0, { type: 'PLAY', cards: ['SA'] }).ok, false);

  // Seat 0 真出 2 张 A
  assert.equal(r.performAction(0, { type: 'PLAY', cards: ['SA', 'HA'], declaredRank: 'A' }).ok, true);
  assert.equal(r.subPhase, 'FOLLOW');
  assert.equal(r.declaredRank, 'A');
  assert.equal(r.pile.length, 2);

  // 隐私验证：玩家看不到牌堆与上一手具体牌面，管理员可以看到
  const v1 = r.getPlayerView(1);
  assert.equal(v1.pileCards, null);
  assert.equal(v1.lastPlay.cards, undefined);
  assert.equal(v1.lastPlay.count, 2);
  assert.equal(r.getAdminView().pileCards.length, 2);
  assert.equal(r.getAdminView().lastPlay.wasBluff, false);

  // 2. Seat 1 用 1 张 A + 小王（万能牌）真跟 2 张 A -> Seat 2 质疑 -> 误抓！Seat 2 收走全部 4 张牌，Seat 1 领出
  assert.equal(r.performAction(1, { type: 'PLAY', cards: ['CA', 'BJ'] }).ok, true);
  assert.equal(r.pile.length, 4);
  assert.equal(r.performAction(2, { type: 'CHALLENGE' }).ok, true);
  assert.equal(r.lastReveal.wasBluff, false);
  assert.equal(r.lastReveal.penaltySeat, 2);
  assert.equal(r.lastReveal.penaltyCount, 4);
  assert.equal(r.players[2].hand.length, 7); // 3 + 4
  assert.equal(r.subPhase, 'LEAD');
  assert.equal(r.currentTurnSeat, 1);

  // 3. Seat 1 领出 1 张 H7 声称是 7 -> 其余 3 人全过 -> 牌堆安全作废移出，Seat 1 继续领出
  assert.equal(r.performAction(1, { type: 'PLAY', cards: ['H7'], declaredRank: '7' }).ok, true);
  assert.equal(r.performAction(2, { type: 'PASS' }).ok, true);
  assert.equal(r.performAction(3, { type: 'PASS' }).ok, true);
  assert.equal(r.performAction(0, { type: 'PASS' }).ok, true);
  assert.equal(r.pile.length, 0);
  assert.equal(r.discardedPile.length, 1);
  assert.equal(r.subPhase, 'LEAD');
  assert.equal(r.currentTurnSeat, 1);

  // 4. 终局验牌：Seat 1 只剩 S8，却唬称是 K 打出最后一张 -> 进入 FINAL_CHALLENGE -> Seat 2 抓唬成功 -> Seat 1 收回 S8 继续打！
  assert.equal(r.players[1].hand.length, 1);
  assert.equal(r.performAction(1, { type: 'PLAY', cards: ['S8'], declaredRank: 'K' }).ok, true);
  assert.equal(r.phase, 'PLAYING');
  assert.equal(r.subPhase, 'FINAL_CHALLENGE');
  assert.equal(r.currentTurnSeat, 2);
  assert.equal(r.performAction(2, { type: 'CHALLENGE' }).ok, true);
  assert.equal(r.phase, 'PLAYING'); // 没有赢！被抓现行收回牌继续打
  assert.equal(r.lastReveal.wasBluff, true);
  assert.equal(r.players[1].hand.length, 1);
  assert.equal(r.currentTurnSeat, 2);

  // 5. Seat 2 领出 1 张 9 -> Seat 3 真出最后 3 张 K? 不行，先让 2 领 K，Seat 3 真出 3 张 K 清手 -> Seat 0 误抓 -> Seat 0 收 4 张，Seat 3 立即夺冠！
  r.players[2].hand = ['DK', 'S9'];
  r.players[3].hand = ['SK', 'HK', 'CK'];
  r.players[0].hand = ['D3', 'C4'];
  r.players[1].hand = ['S8'];
  assert.equal(r.performAction(2, { type: 'PLAY', cards: ['DK'], declaredRank: 'K' }).ok, true);
  assert.equal(r.performAction(3, { type: 'PLAY', cards: ['SK', 'HK', 'CK'] }).ok, true);
  assert.equal(r.subPhase, 'FINAL_CHALLENGE');
  assert.equal(r.currentTurnSeat, 0);
  assert.equal(r.performAction(0, { type: 'CHALLENGE' }).ok, true);

  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.winnerSeat, 3);
  assert.equal(r.settlement.endReason, 'challenge_failed_win');
  // Seat 0 原剩 2 张 + 误抓收 4 张 = 6 张 -> 赔 12; Seat 1 剩 1 张 -> 赔 2; Seat 2 剩 1 张 -> 赔 2; Seat 3 +16
  assert.deepEqual(r.settlement.deltas, [-12, -2, -2, 16]);
  assert.equal(r.settlement.deltas.reduce((a, b) => a + b, 0), 0);
});

test('hupai stress test: 40 full bot rounds across 3~6 players & deck/penalty modes with exact zero-sum & conservation', () => {
  const v = getVariant('hupai');
  assert.ok(v);
  assert.equal(v.category, 'poker');
  assert.equal(v.tableLayout, 'hupai');

  const levels = ['easy', 'normal', 'hard'];
  const seatCounts = [3, 4, 5, 6];

  for (let i = 0; i < 40; i += 1) {
    const seatCount = seatCounts[i % seatCounts.length];
    const deckMode = i % 3 === 0 ? 'standard_52' : 'jokers_wild';
    const expectedCards = deckMode === 'standard_52' ? 52 : 54;
    const rules = sanitizeRules({
      variant: 'hupai',
      seatCount,
      deckMode,
      maxPlayCount: i % 2 === 0 ? 4 : 6,
      baseScore: [1, 2, 5][i % 3],
      penaltyMode: i % 4 === 0 ? 'flat' : 'per_card',
    });
    const round = createRoundForRules(rules, { dealerSeat: i % seatCount, roundNumber: i + 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 600) {
      const pending = round.getPendingSeats();
      assert.equal(pending.length, 1);
      const ok = runAutoStep(round, pending, (s) => levels[(s + i) % 3]);
      assert.equal(ok, true, `Hupai AutoStep failed at round ${i} step ${steps}`);
      // 每一步牌张数严格守恒
      const totalHeld = round.players.reduce((s, p) => s + p.hand.length, 0);
      assert.equal(totalHeld + round.pile.length + round.discardedPile.length, expectedCards);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `Hupai round ${i} did not finish within 600 steps`);
    assert.equal(round.settlement.deltas.length, seatCount);
    assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0);
    assert.equal(round.players[round.winnerSeat].hand.length, 0);
  }
});
