import test from 'node:test';
import assert from 'node:assert/strict';
import { countsFromTiles } from '../src/engine/tiles.js';
import { canHu, evaluateHu, getTingOptions, getDiscardTingHints } from '../src/engine/variants/sichuan/scoring.js';

const defaultRules = { baseScore: 1, maxFan: 4, zimoMode: 'add_fan' };

test('rejects winning hand containing void suit tiles', () => {
  const hand = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T5', 'T5', 'B7', 'B8', 'B9'];
  assert.equal(canHu(countsFromTiles(hand), 0, 'B'), false);
  const res = evaluateHu(hand, [], { voidSuit: 'B', rules: defaultRules });
  assert.equal(res.valid, false);
});

test('scores 平胡, 自摸, 清一色, 碰碰胡, 带根, 七对, 龙七对', () => {
  // 平胡 (0番, 点炮)
  const pingHu = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T7', 'T8', 'T9', 'T5', 'T5'];
  const rPing = evaluateHu(pingHu, [], { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rPing.valid, true);
  assert.equal(rPing.fan, 0);
  assert.equal(rPing.score, 1);

  // 自摸加番 (+1番)
  const rZimo = evaluateHu(pingHu, [], { voidSuit: 'B', isZimo: true, rules: defaultRules });
  assert.equal(rZimo.fan, 1);
  assert.equal(rZimo.score, 2);

  // 自摸加底 (+1底分)
  const rZimoBase = evaluateHu(pingHu, [], {
    voidSuit: 'B',
    isZimo: true,
    rules: { baseScore: 2, maxFan: 4, zimoMode: 'add_base' },
  });
  assert.equal(rZimoBase.fan, 0);
  assert.equal(rZimoBase.score, 4); // 2 * 2^0 + 2

  // 清一色 (+2番) + 带根 (+1番) = 3番 -> 8分
  const qysGen = ['W1', 'W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'W2', 'W2'];
  const rQys = evaluateHu(qysGen, [], { voidSuit: 'T', isZimo: false, rules: defaultRules });
  assert.equal(rQys.valid, true);
  assert.equal(rQys.fan, 3);
  assert.equal(rQys.score, 8);
  assert.ok(rQys.patterns.some((p) => p.name === '清一色'));
  assert.ok(rQys.patterns.some((p) => p.name.includes('带根')));

  // 碰碰胡 (+1番) + 明杠自带1根 (+1番) = 2番
  const pengPeng = ['W1', 'W1', 'W1', 'W4', 'W4', 'W4', 'T9', 'T9', 'T9', 'T6', 'T6'];
  const melds = [{ type: 'MING_GANG', tile: 'T2', fromSeat: 1 }];
  const rPeng = evaluateHu(pengPeng, melds, { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rPeng.valid, true);
  assert.equal(rPeng.fan, 2);
  assert.ok(rPeng.patterns.some((p) => p.name === '碰碰胡'));
  assert.ok(rPeng.patterns.some((p) => p.name === '带根'));

  // 龙七对 (3番)
  const long7 = ['W2', 'W2', 'W2', 'W2', 'W5', 'W5', 'T3', 'T3', 'T7', 'T7', 'T8', 'T8', 'T9', 'T9'];
  const rLong7 = evaluateHu(long7, [], { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rLong7.valid, true);
  assert.equal(rLong7.fan, 3);
  assert.ok(rLong7.patterns.some((p) => p.name === '龙七对'));
});

test('scores 将对, 将七对, 金钩钓, 全幺九, and chooses highest-fan decomposition', () => {
  // 将对 (+3番, does not double-count 碰碰胡)
  const jiangDui = ['W2', 'W2', 'W2', 'W5', 'W5', 'W5', 'T8', 'T8', 'T8', 'T5', 'T5'];
  const rJiang = evaluateHu(jiangDui, [{ type: 'PENG', tile: 'T2', fromSeat: 2 }], {
    voidSuit: 'B',
    isZimo: false,
    rules: defaultRules,
  });
  assert.equal(rJiang.valid, true);
  assert.equal(rJiang.fan, 3);
  assert.ok(rJiang.patterns.some((p) => p.name === '将对'));
  assert.ok(!rJiang.patterns.some((p) => p.name === '碰碰胡'));

  // 将七对 (+3番)
  const jiang7 = ['W2', 'W2', 'W5', 'W5', 'W8', 'W8', 'T2', 'T2', 'T5', 'T5', 'T8', 'T8', 'W2', 'W2'];
  const rJiang7 = evaluateHu(jiang7, [], { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rJiang7.valid, true);
  assert.equal(rJiang7.rawFan, 4); // 将七对 (3) + 带根 (1)
  assert.equal(rJiang7.fan, 4);

  // 金钩钓 (+1) + 碰碰胡 (+1) = 2 base (+ 1 根 if gang)
  const jgd = ['T3', 'T3'];
  const fourPengs = [
    { type: 'PENG', tile: 'W1', fromSeat: 1 },
    { type: 'PENG', tile: 'W4', fromSeat: 2 },
    { type: 'PENG', tile: 'T6', fromSeat: 3 },
    { type: 'PENG', tile: 'T9', fromSeat: 1 },
  ];
  const rJgd = evaluateHu(jgd, fourPengs, { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rJgd.valid, true);
  assert.equal(rJgd.fan, 2);
  assert.ok(rJgd.patterns.some((p) => p.name === '金钩钓'));
  assert.ok(rJgd.patterns.some((p) => p.name === '碰碰胡'));

  // 全幺九 (+2番)
  const yaoJiu = ['W1', 'W2', 'W3', 'W7', 'W8', 'W9', 'T1', 'T2', 'T3', 'T9', 'T9', 'T9', 'W1', 'W1'];
  const rYao = evaluateHu(yaoJiu, [], { voidSuit: 'B', isZimo: false, rules: defaultRules });
  assert.equal(rYao.valid, true);
  assert.equal(rYao.fan, 2);
  assert.ok(rYao.patterns.some((p) => p.name === '全幺九'));
});

test('computes Ting waits and discard Ting hints accurately', () => {
  const hand13 = ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9'];
  const waits = getTingOptions(hand13, [], 'B', null, defaultRules);
  // Waiting on T6 and T9 (and T3? Let's check: T3,4,5,6,7,8,9 + T6 => T3,4,5 + T6,7,8 + T6,9? No: T3,4,5 + T6,6 + T7,8,9! + T9 => T3,4,5 + T6,7,8 + T9,9! + T3 => T3,3 + T4,5,6 + T7,8,9!)
  const waitTiles = waits.map((w) => w.tile);
  assert.deepEqual(waitTiles, ['T3', 'T6', 'T9']);

  const hand14 = [...hand13, 'B1'];
  const hints = getDiscardTingHints(hand14, [], 'B', null, defaultRules);
  // Because B1 is void suit, only B1 is a legal discard
  assert.deepEqual(Object.keys(hints), ['B1']);
  assert.deepEqual(
    hints.B1.map((w) => w.tile),
    ['T3', 'T6', 'T9']
  );
});
