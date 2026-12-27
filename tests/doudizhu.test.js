import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_54_CARDS,
  CARD_DECKS,
  createCardDeck,
  cardLabel,
  cardShortLabel,
  sortCards,
  isValidCard,
} from '../src/engine/cards.js';
import {
  classifyHand,
  matchPatterns,
  canBeat,
  findBeatingMoves,
} from '../src/engine/variants/doudizhu/patterns.js';
import { DouDizhuRound } from '../src/engine/variants/doudizhu/round.js';
import { runAutoStep } from '../src/engine/variants/doudizhu/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

test('cards module: standard 54/52/48/108 decks, validation, labels, and Dou Dizhu sorting', () => {
  assert.equal(ALL_54_CARDS.length, 54);
  assert.equal(createCardDeck(CARD_DECKS.STANDARD_54).length, 54);
  assert.equal(createCardDeck(CARD_DECKS.STANDARD_52).length, 52);
  assert.equal(createCardDeck(CARD_DECKS.PAODEKUAI_48).length, 48);
  assert.equal(createCardDeck(CARD_DECKS.DOUBLE_108).length, 108);

  assert.ok(isValidCard('SA'));
  assert.ok(isValidCard('H10'));
  assert.ok(isValidCard('BJ'));
  assert.ok(isValidCard('RJ'));
  assert.ok(!isValidCard('X1'));
  assert.ok(!isValidCard('W1'));

  assert.equal(cardLabel('SA'), '黑桃A');
  assert.equal(cardLabel('H10'), '红桃10');
  assert.equal(cardLabel('BJ'), '小王');
  assert.equal(cardLabel('RJ'), '大王');
  assert.equal(cardShortLabel('DK'), '♦K');

  const sorted = sortCards(['D3', 'HA', 'C2', 'BJ', 'RJ', 'S2', 'SK']);
  assert.deepEqual(sorted, ['RJ', 'BJ', 'S2', 'C2', 'HA', 'SK', 'D3']);
});

test('doudizhu patterns: recognizes all classic hand types and rejects illegal combos', () => {
  // 单张 / 对子 / 三张 / 三带一 / 三带二
  assert.equal(classifyHand(['S3']).type, 'SINGLE');
  assert.equal(classifyHand(['S7', 'H7']).type, 'PAIR');
  assert.equal(classifyHand(['S7', 'H7', 'C7']).type, 'TRIPLE');
  assert.equal(classifyHand(['S7', 'H7', 'C7', 'D3']).type, 'TRIPLE_SINGLE');
  assert.equal(classifyHand(['S7', 'H7', 'C7', 'D3', 'H3']).type, 'TRIPLE_PAIR');

  // 炸弹 / 王炸
  assert.equal(classifyHand(['S9', 'H9', 'C9', 'D9']).type, 'BOMB');
  assert.equal(classifyHand(['BJ', 'RJ']).type, 'ROCKET');
  // 大小王不是对子
  assert.equal(classifyHand(['S7', 'H7', 'C7', 'BJ', 'RJ']), null);

  // 顺子（5~12张，不含 2 和王）
  const st = classifyHand(['S3', 'H4', 'C5', 'D6', 'S7']);
  assert.equal(st.type, 'STRAIGHT');
  assert.equal(st.mainRank, 3);
  assert.equal(st.length, 5);
  assert.equal(classifyHand(['S3', 'H4', 'C5', 'D6']), null); // 4 张不够顺子
  assert.equal(classifyHand(['S10', 'HJ', 'CQ', 'DK', 'SA']).type, 'STRAIGHT');
  assert.equal(classifyHand(['SJ', 'HQ', 'CK', 'DA', 'S2']), null); // 顺子不能含 2

  // 连对（3 对起，不含 2）
  const ps = classifyHand(['S5', 'H5', 'C6', 'D6', 'S7', 'H7']);
  assert.equal(ps.type, 'PAIR_STRAIGHT');
  assert.equal(ps.chainLen, 3);
  assert.equal(classifyHand(['S5', 'H5', 'C6', 'D6']), null);
  assert.equal(classifyHand(['SK', 'HK', 'CA', 'DA', 'S2', 'H2']), null);

  // 飞机 / 飞机带单 / 飞机带对
  assert.equal(classifyHand(['S4', 'H4', 'C4', 'S5', 'H5', 'C5']).type, 'AIRPLANE');
  assert.equal(classifyHand(['S4', 'H4', 'C4', 'S5', 'H5', 'C5', 'D9', 'DK']).type, 'AIRPLANE_SINGLES');
  assert.equal(classifyHand(['S4', 'H4', 'C4', 'S5', 'H5', 'C5', 'D9', 'H9', 'DK', 'HK']).type, 'AIRPLANE_PAIRS');
  assert.equal(classifyHand(['SA', 'HA', 'CA', 'S2', 'H2', 'C2']), null); // 飞机不含 2

  // 歧义飞机：444 555 666 777 既可是 4 连纯飞机，也能作为 3 连飞机带单压 333 444 555 + 8,9,10
  const ambig = ['S4', 'H4', 'C4', 'S5', 'H5', 'C5', 'S6', 'H6', 'C6', 'S7', 'H7', 'C7'];
  const allInterp = matchPatterns(ambig);
  assert.ok(allInterp.some((p) => p.type === 'AIRPLANE' && p.chainLen === 4));
  assert.ok(allInterp.some((p) => p.type === 'AIRPLANE_SINGLES' && p.chainLen === 3 && p.mainRank === 5));
  const targetPlaneSingles = classifyHand(['S3', 'H3', 'C3', 'S4', 'H4', 'C4', 'S5', 'H5', 'C5', 'D8', 'D9', 'D10']);
  const beatAmbig = classifyHand(ambig, {}, targetPlaneSingles);
  assert.ok(beatAmbig && beatAmbig.type === 'AIRPLANE_SINGLES' && beatAmbig.mainRank === 5);

  // 四带二受规则开关控制
  const fourTwoSingles = ['S8', 'H8', 'C8', 'D8', 'S3', 'H4'];
  const fourTwoPairs = ['S8', 'H8', 'C8', 'D8', 'S3', 'H3', 'S4', 'H4'];
  assert.equal(classifyHand(fourTwoSingles, { allowFourWithTwo: 'both' }).type, 'FOUR_TWO_SINGLES');
  assert.equal(classifyHand(fourTwoPairs, { allowFourWithTwo: 'both' }).type, 'FOUR_TWO_PAIRS');
  assert.equal(classifyHand(fourTwoSingles, { allowFourWithTwo: 'singles_only' }).type, 'FOUR_TWO_SINGLES');
  assert.equal(classifyHand(fourTwoPairs, { allowFourWithTwo: 'singles_only' }), null);
  assert.equal(classifyHand(fourTwoSingles, { allowFourWithTwo: 'none' }), null);

  // 大小比较（炸弹 > 常规；王炸 > 炸弹；不同长度顺子不能互压）
  const bomb3 = classifyHand(['S3', 'H3', 'C3', 'D3']);
  const bombA = classifyHand(['SA', 'HA', 'CA', 'DA']);
  const rocket = classifyHand(['BJ', 'RJ']);
  assert.ok(canBeat(bomb3, st));
  assert.ok(canBeat(bombA, bomb3));
  assert.ok(!canBeat(bomb3, bombA));
  assert.ok(canBeat(rocket, bombA));
  assert.ok(!canBeat(bombA, rocket));
  assert.ok(!canBeat(classifyHand(['S4', 'H5', 'C6', 'D7', 'S8', 'H9']), st));
});

test('doudizhu findBeatingMoves finds regular beats, bombs, and rocket in ascending order', () => {
  const hand = ['RJ', 'BJ', 'S2', 'H2', 'C2', 'D2', 'SA', 'HA', 'SK', 'S8', 'S5', 'S3'];
  const targetPairQ = classifyHand(['SQ', 'HQ']);
  const moves = findBeatingMoves(hand, targetPairQ);
  assert.ok(moves.length >= 3);
  assert.equal(moves[0].pattern.type, 'PAIR'); // 对A
  assert.equal(moves[0].pattern.mainRank, 14);
  assert.ok(moves.some((m) => m.pattern.type === 'BOMB' && m.pattern.mainRank === 15));
  assert.equal(moves[moves.length - 1].pattern.type, 'ROCKET');

  // 王炸不可压
  assert.deepEqual(findBeatingMoves(hand, classifyHand(['BJ', 'RJ'])), []);
});

test('doudizhu round (rob mode - default): dealer calls first, others rob, caller gets final rob-back, skipped callers cannot rob', () => {
  // 场景 A: 庄家叫 -> 下家抢(×2) -> 上家抢(×4) -> 庄家回抢(×8)
  const rA = new DouDizhuRound({ dealerSeat: 0, rules: { baseScore: 2, allowDouble: true } });
  assert.equal(rA.rules.bidMode, 'rob');
  assert.equal(rA.phase, 'BIDDING');
  assert.equal(rA.subPhase, 'CALL_LANDLORD');
  assert.equal(rA.currentTurnSeat, 0);

  // 隐私验证：叫地主阶段他人手牌与底牌均隐藏，管理员可见
  const v0 = rA.getPlayerView(0);
  assert.equal(v0.bottomCards, null);
  assert.equal(v0.players[0].hand.length, 17);
  assert.equal(v0.players[1].hand, null);
  const adm = rA.getAdminView();
  assert.equal(adm.bottomCards.length, 3);
  assert.equal(adm.players[1].hand.length, 17);

  // 非庄家不能先喊；叫地主阶段不能直接 ROB
  assert.equal(rA.performAction(1, { type: 'CALL' }).ok, false);
  assert.equal(rA.performAction(0, { type: 'ROB' }).ok, false);

  assert.equal(rA.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(rA.subPhase, 'ROB_LANDLORD');
  assert.equal(rA.currentTurnSeat, 1);
  assert.equal(rA.performAction(1, { type: 'ROB' }).ok, true);
  assert.equal(rA.robCount, 1);
  assert.equal(rA.currentTurnSeat, 2);
  assert.equal(rA.performAction(2, { type: 'ROB' }).ok, true);
  assert.equal(rA.robCount, 2);
  assert.equal(rA.currentTurnSeat, 0); // 回到庄家最终回抢
  assert.equal(rA.performAction(0, { type: 'ROB' }).ok, true);
  assert.equal(rA.robCount, 3);
  assert.equal(rA.landlordSeat, 0);
  assert.equal(rA.players[0].hand.length, 20);
  assert.equal(rA.bottomRevealed, true);
  assert.equal(rA.getPublicMultiplier(), 8);
  assert.equal(rA.phase, 'DOUBLING');

  // 加倍阶段完成后进入出牌阶段，地主先出且不可过
  assert.equal(rA.performAction(0, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(rA.performAction(1, { type: 'DOUBLE' }).ok, true);
  assert.equal(rA.performAction(2, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(rA.phase, 'PLAYING');
  assert.equal(rA.currentTurnSeat, 0);
  assert.equal(rA.performAction(0, { type: 'PASS' }).ok, false);

  // 场景 B: 庄家叫 -> 后两家都不抢 -> 直接庄家当选（不重复问庄家），倍数 ×1
  const rB = new DouDizhuRound({ dealerSeat: 1 });
  assert.equal(rB.performAction(1, { type: 'CALL' }).ok, true);
  assert.equal(rB.performAction(2, { type: 'PASS_BID' }).ok, true);
  assert.equal(rB.performAction(0, { type: 'PASS_BID' }).ok, true);
  assert.equal(rB.phase, 'PLAYING');
  assert.equal(rB.landlordSeat, 1);
  assert.equal(rB.getPublicMultiplier(), 1);

  // 场景 C: 庄家不叫 -> 下家叫 -> 上家抢(×2) -> 庄家不可再抢，直接回下家回抢 -> 下家不抢 -> 上家当选(×2)
  const rC = new DouDizhuRound({ dealerSeat: 0 });
  assert.equal(rC.performAction(0, { type: 'PASS_BID' }).ok, true);
  assert.equal(rC.performAction(1, { type: 'CALL' }).ok, true);
  assert.equal(rC.currentTurnSeat, 2);
  assert.equal(rC.performAction(2, { type: 'ROB' }).ok, true);
  assert.equal(rC.currentTurnSeat, 1); // 跳过已不叫的 0 号庄家
  assert.equal(rC.performAction(1, { type: 'PASS_BID' }).ok, true);
  assert.equal(rC.phase, 'PLAYING');
  assert.equal(rC.landlordSeat, 2);
  assert.equal(rC.getPublicMultiplier(), 2);

  // 场景 D: 前两家均不叫 -> 第三家叫地主 -> 无人可抢立即成为地主
  const rD = new DouDizhuRound({ dealerSeat: 0 });
  assert.equal(rD.performAction(0, { type: 'PASS_BID' }).ok, true);
  assert.equal(rD.performAction(1, { type: 'PASS_BID' }).ok, true);
  assert.equal(rD.performAction(2, { type: 'CALL' }).ok, true);
  assert.equal(rD.phase, 'PLAYING');
  assert.equal(rD.landlordSeat, 2);
  assert.equal(rD.getPublicMultiplier(), 1);

  // 场景 E: 连续 3 次三家全不叫 -> 重发并最终保底给庄家，防止死循环
  const rRedeal = new DouDizhuRound({ dealerSeat: 2 });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    for (let k = 0; k < 3; k += 1) {
      const seat = rRedeal.currentTurnSeat;
      assert.equal(rRedeal.performAction(seat, { type: 'PASS_BID' }).ok, true);
    }
  }
  assert.equal(rRedeal.phase, 'PLAYING');
  assert.equal(rRedeal.landlordSeat, 2);
});

test('doudizhu round (score mode, spring & anti-spring settlement)', () => {
  // 1. 叫分模式（可选）：叫分 3 分直接成为地主
  const r1 = new DouDizhuRound({ dealerSeat: 0, rules: { bidMode: 'score', baseScore: 2, allowDouble: true } });
  assert.equal(r1.subPhase, 'CALL_SCORE');
  assert.equal(r1.performAction(1, { type: 'BID', score: 1 }).ok, false);
  assert.equal(r1.performAction(0, { type: 'BID', score: 1 }).ok, true);
  assert.equal(r1.performAction(1, { type: 'BID', score: 1 }).ok, false);
  assert.equal(r1.performAction(1, { type: 'BID', score: 3 }).ok, true);
  assert.equal(r1.landlordSeat, 1);
  assert.equal(r1.phase, 'DOUBLING');

  // 2. 构造「春天」+ 炸弹 + 王炸翻倍结算验证
  const rSpring = new DouDizhuRound({ dealerSeat: 0, rules: { bidMode: 'score', baseScore: 2, maxMultiplier: 64, enableSpring: true } });
  rSpring.performAction(0, { type: 'BID', score: 3 });
  rSpring.players[0].hand = ['RJ', 'BJ', 'S2', 'H2', 'C2', 'D2'];
  rSpring.players[1].hand = ['S3', 'H3'];
  rSpring.players[2].hand = ['C4', 'D4'];
  assert.equal(rSpring.performAction(0, { type: 'PLAY', cards: ['S2', 'H2', 'C2', 'D2'] }).ok, true);
  assert.equal(rSpring.performAction(1, { type: 'PASS' }).ok, true);
  assert.equal(rSpring.performAction(2, { type: 'PASS' }).ok, true);
  assert.equal(rSpring.performAction(0, { type: 'PLAY', cards: ['RJ', 'BJ'] }).ok, true);

  assert.equal(rSpring.phase, 'FINISHED');
  assert.equal(rSpring.settlement.landlordWon, true);
  assert.equal(rSpring.settlement.springType, 'spring');
  assert.equal(rSpring.settlement.bombCount, 1);
  assert.equal(rSpring.settlement.rocketCount, 1);
  // 倍数 = 叫分 3 * 炸弹(2) * 王炸(2) * 春天(2) = 24；每农民赔 2 * 24 = 48，地主 +96
  assert.equal(rSpring.settlement.publicMultiplier, 24);
  assert.deepEqual(rSpring.settlement.deltas, [96, -48, -48]);

  // 3. 构造「反春天」+ 抢地主翻倍结算验证
  const rAnti = new DouDizhuRound({ dealerSeat: 0, rules: { bidMode: 'rob', baseScore: 1, maxMultiplier: 64, enableSpring: true } });
  rAnti.performAction(0, { type: 'CALL' });
  rAnti.performAction(1, { type: 'ROB' });
  rAnti.performAction(2, { type: 'PASS_BID' });
  rAnti.performAction(0, { type: 'PASS_BID' }); // 1 号玩家抢地主成功 (×2)
  assert.equal(rAnti.phase, 'PLAYING');
  assert.equal(rAnti.landlordSeat, 1);
  rAnti.players[1].hand = ['S3', 'H4'];
  rAnti.players[2].hand = ['SA', 'HA', 'CA', 'DA'];
  rAnti.players[0].hand = ['S5', 'H5'];
  assert.equal(rAnti.performAction(1, { type: 'PLAY', cards: ['S3'] }).ok, true);
  assert.equal(rAnti.performAction(2, { type: 'PLAY', cards: ['SA', 'HA', 'CA', 'DA'] }).ok, true);

  assert.equal(rAnti.phase, 'FINISHED');
  assert.equal(rAnti.settlement.landlordWon, false);
  assert.equal(rAnti.settlement.springType, 'anti_spring');
  // 倍数 = 抢地主 1 次(2) * 炸弹(2) * 反春天(2) = 8；地主赔两农民各 8 分
  assert.equal(rAnti.settlement.publicMultiplier, 8);
  assert.deepEqual(rAnti.settlement.deltas, [8, -16, 8]);
  assert.equal(rAnti.settlement.players[1].hasWon, false);
  assert.equal(rAnti.settlement.players[0].hasWon, true);
  assert.equal(rAnti.settlement.players[2].hasWon, true);
});

test('doudizhu stress test: 40 full 3-bot rounds across levels and rule presets with exact zero-sum', () => {
  const v = getVariant('doudizhu');
  assert.ok(v);
  assert.equal(v.playerCount, 3);
  assert.equal(v.category, 'poker');
  assert.equal(v.tableLayout, 'doudizhu');

  const levels = ['easy', 'normal', 'hard'];
  const fourModes = ['both', 'singles_only', 'none'];

  for (let i = 0; i < 40; i += 1) {
    const rules = sanitizeRules({
      variant: 'doudizhu',
      bidMode: i % 3 === 0 ? 'score' : 'rob',
      baseScore: [1, 2, 5][i % 3],
      maxMultiplier: [32, 64, 0][i % 3],
      allowFourWithTwo: fourModes[i % 3],
      allowDouble: i % 2 === 0,
      enableSpring: i % 4 !== 0,
    });
    const round = createRoundForRules(rules, { dealerSeat: i % 3, roundNumber: i + 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 600) {
      const pending = round.getPendingSeats();
      assert.ok(pending.length > 0, `No pending seats at round ${i} step ${steps}`);
      const ok = runAutoStep(round, pending, (s) => levels[(s + i) % 3]);
      assert.equal(ok, true, `AutoStep failed at round ${i} step ${steps} phase=${round.phase}`);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `Round ${i} did not finish within 600 steps`);
    assert.ok(round.settlement);
    const sum = round.settlement.deltas.reduce((a, b) => a + b, 0);
    assert.equal(sum, 0, `Round ${i} non-zero-sum deltas: ${round.settlement.deltas}`);
    assert.ok(round.players.some((p) => p.hand.length === 0));
  }
});
