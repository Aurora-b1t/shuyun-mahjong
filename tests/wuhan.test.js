import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeck, TILE_SETS } from '../src/engine/tiles.js';
import {
  HONGZHONG,
  computeLaiziFromPizi,
  evaluateHu,
  calculateHuPayments,
} from '../src/engine/variants/wuhan/scoring.js';
import { WuhanMahjongRound } from '../src/engine/variants/wuhan/round.js';
import { runAutoStep } from '../src/engine/variants/wuhan/bot.js';
import { getVariant, sanitizeRules, createRoundForRules } from '../src/engine/variants/index.js';

function padDeck(prefix, count = 136) {
  const pool = createDeck(TILE_SETS.WITH_HONORS);
  for (const t of prefix) {
    const idx = pool.indexOf(t);
    if (idx !== -1) pool.splice(idx, 1);
  }
  return [...prefix, ...pool].slice(0, count);
}

test('wuhan: computeLaiziFromPizi handles suits, winds, and skips hongzhong', () => {
  assert.equal(computeLaiziFromPizi('W1'), 'W2');
  assert.equal(computeLaiziFromPizi('W9'), 'W1');
  assert.equal(computeLaiziFromPizi('T8'), 'T9');
  assert.equal(computeLaiziFromPizi('B9'), 'B1');
  assert.equal(computeLaiziFromPizi('Z1'), 'Z2');
  assert.equal(computeLaiziFromPizi('Z4'), 'Z1');
  assert.equal(computeLaiziFromPizi('Z5'), 'Z6');
  assert.equal(computeLaiziFromPizi('Z6'), 'Z7');
  assert.equal(computeLaiziFromPizi('Z7'), 'Z6');
});

test('wuhan scoring: forbids Z5/pizi, enforces 开口 and 258 pair on 屁胡, picks 硬胡 vs 软胡', () => {
  const ctxBase = { piziTile: 'W1', laiziTile: 'W2' };
  const pengT3 = [{ type: 'PENG', tile: 'T3', fromSeat: 1 }];

  // 1. 含红中或皮子禁止胡牌
  const withHz = evaluateHu(
    ['Z5', 'W3', 'W4', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'W5', 'W5'],
    pengT3,
    ctxBase
  );
  assert.equal(withHz.valid, false);
  const withPizi = evaluateHu(
    ['W1', 'W3', 'W4', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'W5', 'W5'],
    pengT3,
    ctxBase
  );
  assert.equal(withPizi.valid, false);

  // 2. 未开口不能胡非七对
  const closedPiHu = evaluateHu(
    ['W3', 'W4', 'W5', 'T3', 'T3', 'T3', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'W8', 'W8'],
    [],
    ctxBase
  );
  assert.equal(closedPiHu.valid, false);
  const closedOkWhenDisabled = evaluateHu(
    ['W3', 'W4', 'W5', 'T3', 'T3', 'T3', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'W8', 'W8'],
    [],
    { ...ctxBase, rules: { mustKaiKou: false } }
  );
  assert.equal(closedOkWhenDisabled.valid, true);

  // 3. 屁胡需 2/5/8 作将
  const non258 = evaluateHu(
    ['W3', 'W4', 'W5', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'T1', 'T1'],
    pengT3,
    ctxBase
  );
  assert.equal(non258.valid, false);

  // 4. 硬胡优先：W2 自然成 W2-W3-W4 顺子
  const hardHand = evaluateHu(
    ['W2', 'W3', 'W4', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'W5', 'W5'],
    pengT3,
    ctxBase
  );
  assert.equal(hardHand.valid, true);
  assert.equal(hardHand.isHard, true);
  assert.equal(hardHand.isDaHu, false);
  // 屁胡(0) + 硬胡(1) + 开口番(1) = 2番
  assert.equal(hardHand.fan, 2);

  // 5. 软胡：W2 充当万能牌补 B7-B8-B9
  const softHand = evaluateHu(
    ['W8', 'W8', 'W8', 'T4', 'T5', 'T6', 'B7', 'B8', 'W2', 'W5', 'W5'],
    pengT3,
    {
      ...ctxBase,
      bonusGangs: [
        { type: 'HONGZHONG_GANG', tile: HONGZHONG },
        { type: 'PIZI_GANG', tile: 'W1' },
        { type: 'LAIZI_GANG', tile: 'W2' },
      ],
    }
  );
  assert.equal(softHand.valid, true);
  assert.equal(softHand.isHard, false);
  // 屁胡(0) + 开口(1) + 红中杠(1) + 皮子杠(1) + 赖子杠(2) = 5番
  assert.equal(softHand.fan, 5);
});

test('wuhan scoring: 清一色, 碰碰胡, 将一色, 风一色, 七对/豪华七对, 全求人, 情境大胡', () => {
  const ctx = { piziTile: 'Z6', laiziTile: 'Z7' };

  // 清一色（吃副露 + 非258将）
  const qys = evaluateHu(
    ['W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'W3', 'W4', 'W5', 'W1', 'W1'],
    [{ type: 'CHI', tile: 'W1', tiles: ['W1', 'W2', 'W3'], fromSeat: 3 }],
    ctx
  );
  assert.equal(qys.valid, true);
  assert.ok(qys.patterns.some((p) => p.name === '清一色'));

  // 碰碰胡（非258将）
  const pph = evaluateHu(
    ['W1', 'W1', 'W1', 'B9', 'B9', 'B9', 'Z1', 'Z1', 'Z1', 'T4', 'T4'],
    [{ type: 'PENG', tile: 'T3', fromSeat: 1 }],
    ctx
  );
  assert.equal(pph.valid, true);
  assert.ok(pph.patterns.some((p) => p.name === '碰碰胡'));

  // 将一色（乱将，无需成顺成刻）
  const jys = evaluateHu(
    ['W2', 'W5', 'W5', 'W8', 'T2', 'T5', 'T8', 'B2', 'B5', 'B8', 'B8'],
    [{ type: 'PENG', tile: 'W2', fromSeat: 1 }],
    ctx
  );
  assert.equal(jys.valid, true);
  assert.ok(jys.patterns.some((p) => p.name === '将一色'));

  // 风一色（乱风，含软风一色）
  const fys = evaluateHu(
    ['Z1', 'Z2', 'Z2', 'Z3', 'Z3', 'Z4', 'Z4', 'Z6', 'Z7', 'Z1', 'Z2'],
    [{ type: 'PENG', tile: 'Z1', fromSeat: 2 }],
    { piziTile: 'W1', laiziTile: 'W2' }
  );
  assert.equal(fys.valid, true);
  assert.ok(fys.patterns.some((p) => p.name === '风一色'));

  // 门清七对 & 硬豪华七对
  const qidui = evaluateHu(
    ['W1', 'W1', 'W3', 'W3', 'T4', 'T4', 'T6', 'T6', 'B2', 'B2', 'Z1', 'Z1', 'Z7', 'B9'],
    [],
    ctx
  );
  assert.equal(qidui.valid, true);
  assert.equal(qidui.isHard, false);
  assert.ok(qidui.patterns.some((p) => p.name === '七对'));

  const luxQidui = evaluateHu(
    ['W1', 'W1', 'W1', 'W1', 'T4', 'T4', 'T6', 'T6', 'B2', 'B2', 'Z1', 'Z1', 'B9', 'B9'],
    [],
    ctx
  );
  assert.equal(luxQidui.valid, true);
  assert.equal(luxQidui.isHard, true);
  assert.ok(luxQidui.patterns.some((p) => p.name === '豪华七对' && p.fan === 3));

  // 全求人（4 开口副露 + 接炮）
  const qqr = evaluateHu(
    ['W1', 'W1'],
    [
      { type: 'CHI', tile: 'W1', tiles: ['W1', 'W2', 'W3'], fromSeat: 3 },
      { type: 'PENG', tile: 'T4', fromSeat: 1 },
      { type: 'MING_GANG', tile: 'B6', fromSeat: 2 },
      { type: 'CHI', tile: 'T7', tiles: ['T7', 'T8', 'T9'], fromSeat: 3 },
    ],
    { ...ctx, isZimo: false, rules: { fanMode: 'koukou' } }
  );
  assert.equal(qqr.valid, true);
  assert.ok(qqr.patterns.some((p) => p.name === '全求人'));
  assert.ok(qqr.patterns.some((p) => p.name === '口口番×4' && p.fan === 4));

  // 杠上开花 / 抢杠胡 / 海底捞月（均为大胡，不限 258 将）
  for (const flag of ['isGangShangHua', 'isQiangGang', 'isHaiDiLaoYue']) {
    const res = evaluateHu(
      ['W3', 'W4', 'W5', 'B4', 'B5', 'B6', 'Z1', 'Z1', 'Z1', 'T1', 'T1'],
      [{ type: 'PENG', tile: 'T3', fromSeat: 1 }],
      { ...ctx, [flag]: true }
    );
    assert.equal(res.valid, true);
    assert.equal(res.isDaHu, true);
  }
});

test('wuhan settlement: independent per-loser fan, 金顶, 抢杠包胡, 三口承包', () => {
  const players = [
    { seat: 0, melds: [{ type: 'PENG', tile: 'T3', fromSeat: 1 }], bonusGangs: [] },
    { seat: 1, melds: [], bonusGangs: [] },
    {
      seat: 2,
      melds: [{ type: 'CHI', tile: 'W1', tiles: ['W1', 'W2', 'W3'], fromSeat: 1 }],
      bonusGangs: [{ type: 'HONGZHONG_GANG', tile: 'Z5' }],
    },
    { seat: 3, melds: [], bonusGangs: [{ type: 'LAIZI_GANG', tile: 'W2' }] },
  ];

  // 基础胜家 3 番（如 屁胡 + 硬胡 + 自摸 + 开口 = 3）
  const baseEval = { fan: 3, mainPatterns: [{ name: '屁胡', fan: 0 }] };
  const pay1 = calculateHuPayments({
    winnerSeat: 0,
    fromSeat: 1,
    isZimo: false,
    isQiangGang: false,
    huEval: baseEval,
    players,
    rules: { baseScore: 1, fanMode: 'kaikou', capMultiplier: 40 },
  });
  // Seat 1 点炮 +1 => 4番 => 16
  // Seat 2 开口 +1, 红中杠 +1 => 5番 => 32
  // Seat 3 赖子杠 +2 => 5番 => 32
  assert.equal(pay1.isJinDing, false);
  assert.deepEqual(
    pay1.payments.map((p) => [p.fromSeat, p.amount]),
    [
      [1, 16],
      [2, 32],
      [3, 32],
    ]
  );

  // 金顶：三家均达 40 封顶 -> 按 40 * 1.25 = 50 结算
  const bigEval = { fan: 6, mainPatterns: [{ name: '清一色', fan: 2 }] };
  const jinDing = calculateHuPayments({
    winnerSeat: 0,
    fromSeat: 0,
    isZimo: true,
    isQiangGang: false,
    huEval: bigEval,
    players,
    rules: { baseScore: 1, capMultiplier: 40, enableJinDing: true },
  });
  assert.equal(jinDing.isJinDing, true);
  assert.equal(jinDing.totalGain, 150);

  // 抢杠包胡：fromSeat = 2 独自赔付全部
  const qiang = calculateHuPayments({
    winnerSeat: 0,
    fromSeat: 2,
    isZimo: false,
    isQiangGang: true,
    huEval: { fan: 4, mainPatterns: [{ name: '抢杠胡', fan: 2 }] },
    players,
    rules: { baseScore: 1, capMultiplier: 40, enableBaoHu: true },
  });
  assert.equal(qiang.baoSeat, 2);
  assert.equal(qiang.baoReason, '抢杠包胡');
  assert.equal(qiang.payments.length, 1);
  assert.equal(qiang.payments[0].fromSeat, 2);
  assert.equal(qiang.payments[0].amount, qiang.totalGain);

  // 三口承包：seat 3 喂了清一色胜家 3 口
  const fedPlayers = [
    {
      seat: 0,
      melds: [
        { type: 'CHI', tile: 'W1', tiles: ['W1', 'W2', 'W3'], fromSeat: 3 },
        { type: 'PENG', tile: 'W5', fromSeat: 3 },
        { type: 'PENG', tile: 'W8', fromSeat: 3 },
      ],
      bonusGangs: [],
    },
    { seat: 1, melds: [], bonusGangs: [] },
    { seat: 2, melds: [], bonusGangs: [] },
    { seat: 3, melds: [], bonusGangs: [] },
  ];
  const bao = calculateHuPayments({
    winnerSeat: 0,
    fromSeat: 1,
    isZimo: false,
    isQiangGang: false,
    huEval: { fan: 4, mainPatterns: [{ name: '清一色', fan: 2 }] },
    players: fedPlayers,
    rules: { baseScore: 1, capMultiplier: 40, enableBaoHu: true },
  });
  assert.equal(bao.baoSeat, 3);
  assert.equal(bao.baoReason, '三口承包');
  assert.equal(bao.payments.length, 1);
  assert.equal(bao.payments[0].fromSeat, 3);
});

test('wuhan round: 红中杠/皮子杠/赖子杠, 吃碰优先级, 抢杠胡, 流局连庄', () => {
  // 1. 特殊牌不可直接打出，且红中杠后摸新牌
  const s0 = ['Z5', 'W1', 'W2', 'W3', 'W4', 'T1', 'T2', 'T3', 'B1', 'B2', 'B3', 'Z1', 'Z1', 'Z2'];
  const s1 = ['W4', 'W6', 'T4', 'T5', 'T6', 'B4', 'B5', 'B6', 'Z2', 'Z2', 'Z3', 'Z3', 'Z4'];
  const s2 = ['W3', 'W3', 'T7', 'T8', 'T9', 'B7', 'B8', 'B9', 'Z4', 'Z4', 'Z6', 'Z6', 'Z7'];
  const s3 = ['W7', 'W8', 'W9', 'T1', 'T1', 'B1', 'B1', 'Z1', 'Z3', 'Z6', 'Z7', 'T2', 'B2'];
  // 翻 W1 为皮子 -> W2 为赖子；第 1 张摸 T9
  const deck = padDeck([...s0, ...s1, ...s2, ...s3, 'T9']);
  const round = new WuhanMahjongRound({ deck, piziTile: 'W1', dealerSeat: 0 });
  assert.equal(round.laiziTile, 'W2');

  // 无法直接打出红中、皮子、赖子
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'Z5' }).ok, false);
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'W1' }).ok, false);
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'W2' }).ok, false);

  // 红中杠 -> 补摸 T9
  assert.equal(round.performAction(0, { type: 'HONGZHONG_GANG', tile: 'Z5' }).ok, true);
  assert.equal(round.players[0].bonusGangs.length, 1);
  assert.equal(round.players[0].hand.length, 14);
  assert.equal(round.players[0].lastDrawnTile, 'T9');

  // 皮子杠 & 赖子杠
  assert.equal(round.performAction(0, { type: 'PIZI_GANG', tile: 'W1' }).ok, true);
  assert.equal(round.performAction(0, { type: 'LAIZI_GANG', tile: 'W2' }).ok, true);
  assert.equal(round.players[0].bonusGangs.length, 3);

  // 2. 吃碰优先级：seat 0 打 W3 -> seat 1 可吃(W4,W6? 不，W4-W5? 仅测试用W3/W4/W5)，改测 seat 0 打 W5 -> seat 1 吃(W4,W6) vs seat 2 碰(W5,W5)
  const c0 = ['W5', 'W7', 'W8', 'W9', 'T1', 'T2', 'T3', 'B1', 'B2', 'B3', 'Z1', 'Z1', 'Z2', 'Z3'];
  const c1 = ['W4', 'W6', 'W7', 'T4', 'T5', 'T6', 'B4', 'B5', 'B6', 'Z2', 'Z2', 'Z3', 'Z4'];
  const c2 = ['W5', 'W5', 'T7', 'T8', 'T9', 'B7', 'B8', 'B9', 'Z4', 'Z4', 'Z6', 'Z6', 'Z7'];
  const c3 = ['W1', 'W2', 'W3', 'T1', 'T1', 'B1', 'B1', 'Z1', 'Z3', 'Z6', 'Z7', 'T2', 'B2'];
  const round2 = new WuhanMahjongRound({ deck: padDeck([...c0, ...c1, ...c2, ...c3, 'B9']), piziTile: 'T9', dealerSeat: 0 });
  assert.equal(round2.performAction(0, { type: 'DISCARD', tile: 'W5' }).ok, true);
  assert.equal(round2.subPhase, 'CLAIM_DISCARD');
  assert.ok(round2.getValidActions(1).some((a) => a.type === 'CHI'));
  assert.ok(round2.getValidActions(2).some((a) => a.type === 'PENG'));
  // 只有下家 seat 1 可吃，seat 3 不可吃
  assert.equal(round2.getValidActions(3).some((a) => a.type === 'CHI'), false);

  // seat 1 选吃，seat 2 选碰 -> 碰优先于吃
  assert.equal(round2.performAction(1, { type: 'CHI', useTiles: ['W4', 'W6'] }).ok, true);
  assert.equal(round2.performAction(2, { type: 'PENG' }).ok, true);
  assert.equal(round2.currentTurnSeat, 2);
  assert.equal(round2.subPhase, 'DISCARD_ONLY');
  assert.equal(round2.players[2].melds[0].type, 'PENG');

  // 3. 荒庄流局（只留 0 张牌墙）：连庄且 0 分变化
  const shortDeck = [...c0, ...c1, ...c2, ...c3]; // 14+13*3 = 53张
  const round3 = new WuhanMahjongRound({ deck: shortDeck, piziTile: 'T9', dealerSeat: 2 });
  assert.equal(round3.remainingWall, 0);
  // c0 分给了庄家 seat 2（含 Z3，不含 B9）
  assert.equal(round3.performAction(2, { type: 'DISCARD', tile: 'B9' }).ok, false);
  assert.equal(round3.performAction(2, { type: 'DISCARD', tile: 'Z3' }).ok, true);
  assert.equal(round3.phase, 'FINISHED');
  assert.equal(round3.endReason, 'wall_empty');
  assert.equal(round3.nextDealerSeat, 2);
  assert.deepEqual(round3.roundDeltas, [0, 0, 0, 0]);
});

test('wuhan round: 抢杠胡 triggers 抢杠包胡 and finishes round immediately', () => {
  const s0 = ['W9', 'W9', 'W9', 'T1', 'T2', 'T3', 'B1', 'B2', 'B3', 'Z1', 'Z1', 'Z2', 'Z3', 'Z4'];
  const s1 = ['W4', 'W6', 'W7', 'W8', 'T4', 'T5', 'T6', 'B4', 'B5', 'B6', 'W2', 'W2', 'Z6'];
  const s2 = ['T7', 'T8', 'T9', 'B7', 'B8', 'B9', 'Z1', 'Z2', 'Z3', 'Z4', 'Z6', 'Z6', 'Z7'];
  const s3 = ['W1', 'W2', 'W3', 'T1', 'T1', 'B1', 'B1', 'Z1', 'Z3', 'Z6', 'Z7', 'T2', 'B2'];
  const round = new WuhanMahjongRound({
    deck: padDeck([...s0, ...s1, ...s2, ...s3]),
    piziTile: 'T9',
    dealerSeat: 0,
  });

  // 给 seat 0 一个已碰 W5，手里摸到 W5；给 seat 1 听 W5 且已开口
  round.players[0].melds = [{ type: 'PENG', tile: 'W5', fromSeat: 3 }];
  round.players[0].hand = ['W5', 'T1', 'T2', 'T3', 'B1', 'B2', 'B3', 'Z1', 'Z1', 'Z2', 'Z3'];
  round.players[1].melds = [{ type: 'PENG', tile: 'B4', fromSeat: 2 }];
  round.players[1].hand = ['W4', 'W6', 'T4', 'T5', 'T6', 'Z2', 'Z2', 'Z2', 'W2', 'W2'];

  assert.equal(round.performAction(0, { type: 'BU_GANG', tile: 'W5' }).ok, true);
  assert.equal(round.subPhase, 'CLAIM_QIANG_GANG');
  assert.ok(round.getValidActions(1).some((a) => a.type === 'HU'));

  assert.equal(round.performAction(1, { type: 'HU' }).ok, true);
  assert.equal(round.phase, 'FINISHED');
  assert.equal(round.players[1].winInfo.isQiangGang, true);
  assert.equal(round.players[1].winInfo.baoSeat, 0);
  assert.equal(round.settlement.baoInfo.baoSeat, 0);
  // 抢杠包胡：seat 0 独赔，seat 2/3 不赔，总和严格为 0
  assert.equal(round.roundDeltas[2], 0);
  assert.equal(round.roundDeltas[3], 0);
  assert.equal(round.roundDeltas.reduce((a, b) => a + b, 0), 0);
});

test('wuhan: stress-tests 25 complete 4-bot rounds with exact zero-sum settlement', () => {
  assert.ok(getVariant('wuhan'));
  const rules = sanitizeRules({ variant: 'wuhan', fanMode: 'koukou' });
  const levels = ['easy', 'normal', 'hard', 'normal'];

  for (let i = 0; i < 25; i += 1) {
    const round = createRoundForRules(rules, { dealerSeat: i % 4, roundNumber: i + 1 });
    let guard = 0;
    while (round.phase !== 'FINISHED') {
      guard += 1;
      assert.ok(guard < 500, `Round ${i + 1} exceeded step limit`);
      const pending = round.getPendingSeats();
      assert.ok(pending.length > 0, `Round ${i + 1} has no pending seats`);
      const mutated = runAutoStep(round, pending, (s) => levels[s]);
      assert.equal(mutated, true, `Round ${i + 1} stalled at ${round.phase}/${round.subPhase}`);
    }
    const sum = round.settlement.deltas.reduce((a, b) => a + b, 0);
    assert.equal(sum, 0, `Round ${i + 1} not zero-sum: ${round.settlement.deltas}`);
  }
});
