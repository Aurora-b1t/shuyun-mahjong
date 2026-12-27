import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HAND_CATEGORY,
  compareEvaluated,
  evaluateBestHand,
} from '../src/engine/variants/texasholdem/evaluator.js';
import { TexasHoldemRound } from '../src/engine/variants/texasholdem/round.js';
import { runAutoStep } from '../src/engine/variants/texasholdem/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

test('texasholdem evaluator: ranks all 10 hand categories, wheel straight, kickers, and ties', () => {
  const royal = evaluateBestHand(['SA', 'SK', 'SQ', 'SJ', 'S10', 'D2', 'C3']);
  const sf9 = evaluateBestHand(['H9', 'H8', 'H7', 'H6', 'H5', 'SA', 'DK']);
  const sfWheel = evaluateBestHand(['DA', 'D2', 'D3', 'D4', 'D5', 'CK', 'SQ']);
  const quads = evaluateBestHand(['SA', 'HA', 'CA', 'DA', 'K2'.replace('K2', 'SK'), 'S3', 'D4']);
  const boat = evaluateBestHand(['SK', 'HK', 'CK', 'SQ', 'HQ', 'D2', 'C5']);
  const flush = evaluateBestHand(['HA', 'HJ', 'H9', 'H6', 'H3', 'SK', 'DQ']);
  const straight = evaluateBestHand(['S10', 'H9', 'C8', 'D7', 'S6', 'HA', 'CK']);
  const wheel = evaluateBestHand(['SA', 'H2', 'C3', 'D4', 'S5', 'HK', 'CQ']);
  const trips = evaluateBestHand(['SQ', 'HQ', 'CQ', 'SA', 'D9', 'C2', 'H4']);
  const twoPair = evaluateBestHand(['SK', 'HK', 'S8', 'H8', 'DA', 'C3', 'H2']);
  const onePair = evaluateBestHand(['SJ', 'HJ', 'SA', 'DK', 'C9', 'H4', 'D2']);
  const highCard = evaluateBestHand(['SA', 'HK', 'CQ', 'D9', 'S7', 'H4', 'C2']);

  assert.equal(royal.category, HAND_CATEGORY.ROYAL_FLUSH);
  assert.equal(sf9.category, HAND_CATEGORY.STRAIGHT_FLUSH);
  assert.equal(sfWheel.category, HAND_CATEGORY.STRAIGHT_FLUSH);
  assert.equal(sfWheel.tiebreakers[0], 5);
  assert.equal(quads.category, HAND_CATEGORY.FOUR_OF_A_KIND);
  assert.equal(boat.category, HAND_CATEGORY.FULL_HOUSE);
  assert.equal(flush.category, HAND_CATEGORY.FLUSH);
  assert.equal(straight.category, HAND_CATEGORY.STRAIGHT);
  assert.equal(wheel.category, HAND_CATEGORY.STRAIGHT);
  assert.equal(wheel.tiebreakers[0], 5);
  assert.equal(trips.category, HAND_CATEGORY.THREE_OF_A_KIND);
  assert.equal(twoPair.category, HAND_CATEGORY.TWO_PAIR);
  assert.equal(onePair.category, HAND_CATEGORY.ONE_PAIR);
  assert.equal(highCard.category, HAND_CATEGORY.HIGH_CARD);

  const ladder = [royal, sf9, sfWheel, quads, boat, flush, straight, wheel, trips, twoPair, onePair, highCard];
  for (let i = 0; i < ladder.length - 1; i += 1) {
    assert.ok(compareEvaluated(ladder[i], ladder[i + 1]) > 0, `Expected rank ${i} > ${i + 1}`);
  }

  // 公共牌平分底池验证
  const board = ['SA', 'HK', 'CQ', 'DJ', 'S10'];
  const p1 = evaluateBestHand(['H2', 'C3', ...board]);
  const p2 = evaluateBestHand(['D4', 'C5', ...board]);
  assert.equal(compareEvaluated(p1, p2), 0);
  assert.equal(p1.bestFive.length, 5);
});

test('texasholdem round: Heads-Up (2P) blind order, fold victory privacy, and full street flow', () => {
  const r = new TexasHoldemRound({ dealerSeat: 0, rules: { seatCount: 2, smallBlind: 5, buyInBB: 100 } });
  assert.equal(r.playerCount, 2);
  // 2人单挑：庄家0同时为SB，1为BB，翻前0先动
  assert.equal(r.sbSeat, 0);
  assert.equal(r.bbSeat, 1);
  assert.equal(r.currentTurnSeat, 0);
  assert.equal(r.totalPot, 15);
  assert.equal(r.computePots().length, 1);
  assert.equal(r.computePots()[0].amount, 15);

  // 隐私校验：0看不到1底牌，管理员都能看到
  assert.equal(r.getPlayerView(0).players[1].hand, null);
  assert.equal(r.getAdminView().players[1].hand.length, 2);

  // 0 弃牌 -> 1 赢底池 15，赢家公布底牌与牌型，弃牌方在玩家结算视图保持隐私，严格零和
  assert.equal(r.performAction(0, { type: 'FOLD' }).ok, true);
  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.settlement.endReason, 'all_fold');
  assert.deepEqual(r.settlement.deltas, [-5, 5]);
  assert.equal(r.settlement.players[0].hand, null);
  assert.equal(r.settlement.players[1].hand.length, 2);
  assert.equal(r.settlement.players[1].shownAtShowdown, true);
  assert.equal(r.settlement.players[1].evaluated.isPreflop, true);
  assert.ok(r.settlement.players[1].evaluated.description.length > 0);
  assert.ok(r.settlement.pots[0].winningHand.includes(r.settlement.players[1].evaluated.description));
  assert.equal(r.getPlayerView(0).players[1].hand.length, 2);
  assert.ok(r.getPlayerView(0).players[1].evaluated.description.length > 0);
  // 后台完整记录包含已弃牌玩家的底牌与牌型
  const rec = r.getRecordSummary();
  assert.equal(rec.players[0].hand.length, 2);
  assert.ok(rec.players[0].handType.length > 0);
  assert.equal(rec.players[1].hand.length, 2);
  assert.ok(rec.players[1].handType.length > 0);

  // 完整四条街过牌到摊牌：翻前0跟注->1过牌 -> 翻后1先动
  const r2 = new TexasHoldemRound({ dealerSeat: 0, rules: { seatCount: 2, smallBlind: 5, buyInBB: 100 } });
  assert.equal(r2.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(r2.currentTurnSeat, 1);
  assert.equal(r2.performAction(1, { type: 'CHECK' }).ok, true);
  assert.equal(r2.phase, 'FLOP');
  assert.equal(r2.communityCards.length, 3);
  assert.equal(r2.currentTurnSeat, 1); // 翻后 BB(1) 先动

  for (const expectedStreet of ['TURN', 'RIVER', 'FINISHED']) {
    assert.equal(r2.performAction(1, { type: 'CHECK' }).ok, true);
    assert.equal(r2.performAction(0, { type: 'CHECK' }).ok, true);
    assert.equal(r2.phase, expectedStreet);
  }
  assert.equal(r2.communityCards.length, 5);
  assert.equal(r2.settlement.deltas.reduce((a, b) => a + b, 0), 0);
});

test('texasholdem round: exact main/side pot splitting, all-in runout, and incomplete all-in raise rule', () => {
  // 构造 3 人局精确边池测试：
  // Seat 0: AA (筹码仅 50), Seat 1: KK (筹码 150), Seat 2: QQ (筹码 200)
  // 公共牌：2, 5, 8, J, 3 (无同花顺，AA > KK > QQ)
  // 预期：主池 150 (50*3) 归 Seat 0 (净 +100)，边池 200 (100*2) 归 Seat 1 (净 +50)，Seat 2 净 -150
  const deck = [
    'SA', 'HA', // seat 0
    'SK', 'HK', // seat 1
    'SQ', 'HQ', // seat 2
    'C9',       // burn
    'C2', 'D5', 'S8', // flop
    'C4',       // burn
    'DJ',       // turn
    'C6',       // burn
    'H3',       // river
    ...Array(38).fill('C7'), // padding not used
  ];
  // Fill remaining cards cleanly to length 52
  const used = new Set(deck.slice(0, 14));
  const fullDeck = deck.slice(0, 14);
  for (const s of ['S', 'H', 'C', 'D']) {
    for (const rank of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']) {
      const code = `${s}${rank}`;
      if (!used.has(code)) fullDeck.push(code);
    }
  }
  assert.equal(fullDeck.length, 52);

  const r = new TexasHoldemRound({ dealerSeat: 0, rules: { seatCount: 3, smallBlind: 5, buyInBB: 20 }, deck: fullDeck });
  // 手动设置差异筹码以精确测试边池（同时保持 startStack 匹配当前总投入+剩余）
  r.players[0].startStack = 50;
  r.players[0].stack = 50; // BTN 未投盲
  r.players[1].startStack = 150;
  r.players[1].stack = 145; // SB 已投 5
  r.players[2].startStack = 200;
  r.players[2].stack = 190; // BB 已投 10

  // Seat 0 (BTN/UTG) ALL-IN 50 -> Seat 1 (SB) ALL-IN 150 -> Seat 2 (BB) CALL 150 -> 自动跑马摊牌！
  assert.equal(r.currentTurnSeat, 0);
  assert.equal(r.performAction(0, { type: 'ALL_IN' }).ok, true);
  assert.equal(r.currentTurnSeat, 1);
  assert.equal(r.performAction(1, { type: 'ALL_IN' }).ok, true);
  assert.equal(r.currentTurnSeat, 2);
  assert.equal(r.performAction(2, { type: 'CALL' }).ok, true);

  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.communityCards.length, 5);
  assert.equal(r.settlement.pots.length, 2);
  assert.equal(r.settlement.pots[0].amount, 150);
  assert.deepEqual(r.settlement.pots[0].winnerSeats, [0]);
  assert.equal(r.settlement.pots[1].amount, 200);
  assert.deepEqual(r.settlement.pots[1].winnerSeats, [1]);
  assert.deepEqual(r.settlement.deltas, [100, 50, -150]);
  assert.equal(r.settlement.deltas.reduce((a, b) => a + b, 0), 0);

  // 短码不完整全下加注不重开已表态者加注权测试
  const rInc = new TexasHoldemRound({ dealerSeat: 0, rules: { seatCount: 3, smallBlind: 5, buyInBB: 100 } });
  // 0 加注至 40 (加注幅度 30, lastRaiseSize=30)
  assert.equal(rInc.performAction(0, { type: 'RAISE', amount: 40 }).ok, true);
  // 1 设为短码总筹码只够到 50 (不完整加注 +10 < 30)
  rInc.players[1].stack = 45; // streetBet=5 -> maxRaiseTo=50
  rInc.players[1].startStack = 50;
  assert.equal(rInc.performAction(1, { type: 'ALL_IN' }).ok, true);
  assert.equal(rInc.currentBet, 50);
  // 2 尚未在 fullRaiseSeq=1 行动过，仍可正常加注；但 2 只跟注 50
  assert.equal(rInc.getBettingContextForSeat(2).canRaise, true);
  assert.equal(rInc.performAction(2, { type: 'CALL' }).ok, true);
  // 回到 0：0 已在 fullRaiseSeq=1 行动过，面对不完整加注只能跟注或弃牌，不能再加注！
  assert.equal(rInc.currentTurnSeat, 0);
  assert.equal(rInc.getBettingContextForSeat(0).canRaise, false);
  assert.equal(rInc.performAction(0, { type: 'RAISE', amount: 100 }).ok, false);
  assert.equal(rInc.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(rInc.phase, 'FLOP');
});

test('texasholdem round: postflop fold reveals winner 5-card hand rank and backend record captures all seats', () => {
  const head = [
    'SA', 'HA', // seat 0 (BTN): 口袋A，翻牌圈击中三条A
    'SK', 'DQ', // seat 1 (SB)
    'C9', 'D8', // seat 2 (BB)
    'C2',       // burn
    'CA', 'D5', 'H10', // flop
  ];
  const used = new Set(head);
  const fullDeck = [...head];
  for (const s of ['S', 'H', 'C', 'D']) {
    for (const rank of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']) {
      const code = `${s}${rank}`;
      if (!used.has(code)) fullDeck.push(code);
    }
  }
  assert.equal(fullDeck.length, 52);

  const r = new TexasHoldemRound({ dealerSeat: 0, rules: { seatCount: 3, smallBlind: 5, buyInBB: 100 }, deck: fullDeck });
  // 翻牌前 0 跟注, 1 跟注, 2 过牌 -> 进入 FLOP
  assert.equal(r.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(r.performAction(1, { type: 'CALL' }).ok, true);
  assert.equal(r.performAction(2, { type: 'CHECK' }).ok, true);
  assert.equal(r.phase, 'FLOP');
  // 翻牌后 1 先动过牌, 2 过牌, 0 下注 20, 1 弃牌, 2 弃牌 -> 0 未亮牌收池
  assert.equal(r.performAction(1, { type: 'CHECK' }).ok, true);
  assert.equal(r.performAction(2, { type: 'CHECK' }).ok, true);
  assert.equal(r.performAction(0, { type: 'RAISE', amount: 20 }).ok, true);
  assert.equal(r.performAction(1, { type: 'FOLD' }).ok, true);
  assert.equal(r.performAction(2, { type: 'FOLD' }).ok, true);

  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.settlement.endReason, 'all_fold');
  assert.equal(r.settlement.players[0].hand.length, 2);
  assert.equal(r.settlement.players[0].shownAtShowdown, true);
  assert.equal(r.settlement.players[0].evaluated.category, HAND_CATEGORY.THREE_OF_A_KIND);
  assert.equal(r.settlement.players[0].evaluated.bestFive.length, 5);
  assert.equal(r.settlement.pots[0].bestFive.length, 5);
  assert.ok(r.settlement.players[0].evaluated.description.includes('三条'));
  assert.equal(r.settlement.players[1].hand, null);
  assert.equal(r.settlement.players[2].hand, null);

  const rec = r.getRecordSummary();
  assert.equal(rec.finalStreet, 'FLOP');
  assert.ok(rec.actionLog.length > 0);
  assert.equal(rec.players.length, 3);
  for (const p of rec.players) {
    assert.equal(p.hand.length, 2);
    assert.ok(p.evaluated && p.evaluated.description.length > 0);
    assert.ok(p.handType.length > 0);
  }
});

test('texasholdem stress test: 40 full bot hands across 2P/4P/6P & ante modes with exact zero-sum', () => {
  const v = getVariant('texasholdem');
  assert.ok(v);
  assert.equal(v.category, 'poker');
  assert.equal(v.tableLayout, 'texasholdem');

  const levels = ['easy', 'normal', 'hard'];
  const seatCounts = [2, 4, 6];

  for (let i = 0; i < 40; i += 1) {
    const seatCount = seatCounts[i % seatCounts.length];
    const rules = sanitizeRules({
      variant: 'texasholdem',
      seatCount,
      smallBlind: [1, 5, 10][i % 3],
      buyInBB: [50, 100, 200][i % 3],
      ante: i % 3 === 0,
    });
    const round = createRoundForRules(rules, { dealerSeat: i % seatCount, roundNumber: i + 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 300) {
      const pending = round.getPendingSeats();
      assert.equal(pending.length, 1);
      const ok = runAutoStep(round, pending, (s) => levels[(s + i) % 3]);
      assert.equal(ok, true, `Holdem AutoStep failed at round ${i} step ${steps}`);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `Holdem round ${i} did not finish within 300 steps`);
    assert.equal(round.settlement.deltas.length, seatCount);
    assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0);
    // 所有玩家筹码非负且总筹码守恒
    const totalStart = round.players.reduce((s, p) => s + p.startStack, 0);
    const totalEnd = round.players.reduce((s, p) => s + p.stack, 0);
    assert.equal(totalEnd, totalStart);
    assert.ok(round.players.every((p) => p.stack >= 0));
  }
});
