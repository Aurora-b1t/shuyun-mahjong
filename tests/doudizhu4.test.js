import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD_DECKS,
  baseCardCode,
  createCardDeck,
  isValidCard,
  cardLabel,
  sortCards,
} from '../src/engine/cards.js';
import {
  bombMultiplierFactor,
  classifyHand,
  canBeat,
  findBeatingMoves,
} from '../src/engine/variants/doudizhu4/patterns.js';
import { DouDizhu4Round } from '../src/engine/variants/doudizhu4/round.js';
import { runAutoStep } from '../src/engine/variants/doudizhu4/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

test('doudizhu4 deck: 108 unique card instances with baseCardCode helpers', () => {
  const deck = createCardDeck(CARD_DECKS.DOUBLE_108, { uniqueIds: true });
  assert.equal(deck.length, 108);
  assert.equal(new Set(deck).size, 108);
  assert.equal(baseCardCode('SA#1'), 'SA');
  assert.equal(baseCardCode('RJ#2'), 'RJ');
  assert.ok(isValidCard('SA#1'));
  assert.ok(isValidCard('BJ#2'));
  assert.ok(!isValidCard('SA#0'));
  assert.ok(!isValidCard('XX#1'));
  assert.equal(cardLabel('H10#2'), '红桃10');
  assert.equal(cardLabel('RJ#1'), '大王');
  const sorted = sortCards(['D3#2', 'D3#1', 'RJ#2', 'BJ#1', 'S2#1']);
  assert.deepEqual(sorted, ['RJ#2', 'BJ#1', 'S2#1', 'D3#1', 'D3#2']);
});

test('doudizhu4 patterns: multi-size bombs (4..8), 4-joker rocket, joker pairs, and wing rules', () => {
  // 对小王 / 对大王合法；单大王+单小王不合法
  assert.equal(classifyHand(['BJ#1', 'BJ#2']).type, 'PAIR');
  assert.equal(classifyHand(['RJ#1', 'RJ#2']).type, 'PAIR');
  assert.equal(classifyHand(['BJ#1', 'RJ#1']), null);
  assert.ok(canBeat(classifyHand(['RJ#1', 'RJ#2']), classifyHand(['BJ#1', 'BJ#2'])));
  assert.ok(canBeat(classifyHand(['BJ#1', 'BJ#2']), classifyHand(['S2#1', 'H2#1'])));

  // 四王天王炸
  const rocket = classifyHand(['BJ#1', 'BJ#2', 'RJ#1', 'RJ#2']);
  assert.equal(rocket.type, 'ROCKET');
  assert.equal(bombMultiplierFactor(rocket), 8);

  // 4~8 张炸弹：张数优先于点数
  const bomb4A = classifyHand(['SA#1', 'HA#1', 'CA#1', 'DA#1']);
  const bomb5_3 = classifyHand(['S3#1', 'H3#1', 'C3#1', 'D3#1', 'S3#2']);
  const bomb6_4 = classifyHand(['S4#1', 'H4#1', 'C4#1', 'D4#1', 'S4#2', 'H4#2']);
  const bomb8_2 = classifyHand(['S2#1', 'H2#1', 'C2#1', 'D2#1', 'S2#2', 'H2#2', 'C2#2', 'D2#2']);
  assert.equal(bomb4A.type, 'BOMB');
  assert.equal(bomb4A.bombSize, 4);
  assert.equal(bomb5_3.bombSize, 5);
  assert.equal(bomb6_4.bombSize, 6);
  assert.equal(bomb8_2.bombSize, 8);

  assert.equal(bombMultiplierFactor(bomb4A), 2);
  assert.equal(bombMultiplierFactor(bomb5_3), 2);
  assert.equal(bombMultiplierFactor(bomb6_4), 4);
  assert.equal(bombMultiplierFactor(bomb8_2), 8);

  // 5张3 压过 4张A；8张2 压过 6张4；天王炸 压过 8张2
  assert.ok(canBeat(bomb5_3, bomb4A));
  assert.ok(!canBeat(bomb4A, bomb5_3));
  assert.ok(canBeat(bomb8_2, bomb6_4));
  assert.ok(canBeat(rocket, bomb8_2));
  assert.ok(!canBeat(bomb8_2, rocket));

  // 带牌规则：pairs_only 默认禁三带一，允许三带二和飞机带对；classic 模式允许三带一/飞机带单
  const threeOne = ['S7#1', 'H7#1', 'C7#1', 'D3#1'];
  const threeTwo = ['S7#1', 'H7#1', 'C7#1', 'D3#1', 'H3#1'];
  const planeSingles = ['S5#1', 'H5#1', 'C5#1', 'S6#1', 'H6#1', 'C6#1', 'D9#1', 'DK#1'];
  const planePairs = ['S5#1', 'H5#1', 'C5#1', 'S6#1', 'H6#1', 'C6#1', 'D9#1', 'H9#1', 'DK#1', 'HK#1'];

  assert.equal(classifyHand(threeOne, { wingRule: 'pairs_only' }), null);
  assert.equal(classifyHand(threeOne, { wingRule: 'classic' }).type, 'TRIPLE_SINGLE');
  assert.equal(classifyHand(threeTwo, { wingRule: 'pairs_only' }).type, 'TRIPLE_PAIR');
  assert.equal(classifyHand(planeSingles, { wingRule: 'pairs_only' }), null);
  assert.equal(classifyHand(planeSingles, { wingRule: 'classic' }).type, 'AIRPLANE_SINGLES');
  assert.equal(classifyHand(planePairs, { wingRule: 'pairs_only' }).type, 'AIRPLANE_PAIRS');

  // findBeatingMoves 找到 5 炸和天王炸压 4 炸
  const hand = ['RJ#1', 'RJ#2', 'BJ#1', 'BJ#2', 'S3#1', 'H3#1', 'C3#1', 'D3#1', 'S3#2'];
  const beats = findBeatingMoves(hand, bomb4A);
  assert.equal(beats.length, 2);
  assert.equal(beats[0].pattern.type, 'BOMB');
  assert.equal(beats[0].pattern.bombSize, 5);
  assert.equal(beats[1].pattern.type, 'ROCKET');
});

test('doudizhu4 round: 25+8 dealing, 4-seat rob/score, 3-pass reset, multi-tier bomb & spring zero-sum', () => {
  const r = new DouDizhu4Round({ dealerSeat: 0, rules: { bidMode: 'rob', baseScore: 2, maxMultiplier: 512, allowDouble: true } });
  assert.equal(r.playerCount, 4);
  assert.equal(r.bottomCards.length, 8);
  assert.deepEqual(r.players.map((p) => p.hand.length), [25, 25, 25, 25]);

  // 隐私校验：底牌与他家手牌隐藏
  const v0 = r.getPlayerView(0);
  assert.equal(v0.bottomCards, null);
  assert.equal(v0.players[1].hand, null);
  assert.equal(r.getAdminView().bottomCards.length, 8);

  // 0 叫地主 -> 1 抢(×2) -> 2 不抢 -> 3 不抢 -> 0 回抢(×4) -> 0 当地主拿 33 张
  assert.equal(r.performAction(0, { type: 'CALL' }).ok, true);
  assert.equal(r.performAction(1, { type: 'ROB' }).ok, true);
  assert.equal(r.performAction(2, { type: 'PASS_BID' }).ok, true);
  assert.equal(r.performAction(3, { type: 'PASS_BID' }).ok, true);
  assert.equal(r.currentTurnSeat, 0);
  assert.equal(r.performAction(0, { type: 'ROB' }).ok, true);
  assert.equal(r.landlordSeat, 0);
  assert.equal(r.players[0].hand.length, 33);
  assert.equal(r.getPublicMultiplier(), 4);
  assert.equal(r.phase, 'DOUBLING');

  // 4 人加倍选择
  assert.equal(r.performAction(0, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.performAction(1, { type: 'DOUBLE' }).ok, true);
  assert.equal(r.performAction(2, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.performAction(3, { type: 'NO_DOUBLE' }).ok, true);
  assert.equal(r.phase, 'PLAYING');

  // 构造 6 炸(×4) + 天王炸(×8) + 春天(×2)
  r.players[0].hand = ['RJ#1', 'RJ#2', 'BJ#1', 'BJ#2', 'S5#1', 'H5#1', 'C5#1', 'D5#1', 'S5#2', 'H5#2'];
  r.players[1].hand = ['S3#1'];
  r.players[2].hand = ['S4#1'];
  r.players[3].hand = ['S6#1'];

  assert.equal(r.performAction(0, { type: 'PLAY', cards: ['S5#1', 'H5#1', 'C5#1', 'D5#1', 'S5#2', 'H5#2'] }).ok, true);
  assert.equal(r.performAction(1, { type: 'PASS' }).ok, true);
  assert.equal(r.performAction(2, { type: 'PASS' }).ok, true);
  assert.equal(r.performAction(3, { type: 'PASS' }).ok, true);
  // 3 家过牌后回到 0 自由领出
  assert.equal(r.currentTurnSeat, 0);
  assert.equal(r.lastPlay, null);
  assert.equal(r.performAction(0, { type: 'PLAY', cards: ['RJ#1', 'RJ#2', 'BJ#1', 'BJ#2'] }).ok, true);

  assert.equal(r.phase, 'FINISHED');
  assert.equal(r.settlement.landlordWon, true);
  assert.equal(r.settlement.springType, 'spring');
  // raw public = rob(4) * 6bomb(4) * rocket(8) * spring(2) = 256
  assert.equal(r.settlement.publicMultiplier, 256);
  // seat 1 doubled -> min(512, 256*2) = 512 -> pays 1024; seats 2 & 3 -> 256 -> pay 512 each; landlord +2048
  assert.deepEqual(r.settlement.deltas, [2048, -1024, -512, -512]);
  assert.equal(r.settlement.deltas.reduce((a, b) => a + b, 0), 0);
});

test('doudizhu4 stress test: 40 full 4-bot rounds across levels and rules with exact zero-sum', () => {
  const v = getVariant('doudizhu4');
  assert.ok(v);
  assert.equal(v.playerCount, 4);
  assert.equal(v.category, 'poker');
  assert.equal(v.tableLayout, 'doudizhu');

  const levels = ['easy', 'normal', 'hard'];
  for (let i = 0; i < 40; i += 1) {
    const rules = sanitizeRules({
      variant: 'doudizhu4',
      bidMode: i % 3 === 0 ? 'score' : 'rob',
      baseScore: [1, 2, 5][i % 3],
      maxMultiplier: [64, 128, 0][i % 3],
      wingRule: i % 2 === 0 ? 'pairs_only' : 'classic',
      allowDouble: i % 2 === 1,
      enableSpring: i % 4 !== 0,
    });
    const round = createRoundForRules(rules, { dealerSeat: i % 4, roundNumber: i + 1 });
    let steps = 0;
    while (round.phase !== 'FINISHED' && steps < 900) {
      const pending = round.getPendingSeats();
      assert.ok(pending.length > 0, `No pending seats at round ${i} step ${steps}`);
      const ok = runAutoStep(round, pending, (s) => levels[(s + i) % 3]);
      assert.equal(ok, true, `AutoStep failed at round ${i} step ${steps}`);
      steps += 1;
    }
    assert.equal(round.phase, 'FINISHED', `Round ${i} did not finish within 900 steps`);
    assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0);
    assert.ok(round.players.some((p) => p.hand.length === 0));
  }
});
