import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_TILES,
  TILE_SETS,
  createDeck,
  countsFromTiles,
  tileLabel,
  sortHand,
  isHonorTile,
  isFlowerTile,
} from '../src/engine/tiles.js';
import { isStandardHand, isSevenPairs, isThirteenOrphans, enumerateStandardDecompositions } from '../src/engine/hand.js';
import {
  DEFAULT_VARIANT_ID,
  getVariant,
  listPublicVariants,
  sanitizeRules,
  getDefaultRules,
  createRoundForRules,
  registerVariant,
} from '../src/engine/variants/index.js';

const c = (tiles) => countsFromTiles(tiles);

test('tile set: Sichuan deck stays 108, honors/flowers decks are available', () => {
  assert.equal(createDeck().length, 108);
  assert.equal(createDeck(TILE_SETS.SICHUAN).length, 108);
  assert.equal(createDeck(TILE_SETS.WITH_HONORS).length, 136);
  assert.equal(createDeck(TILE_SETS.FULL).length, 144);
  assert.equal(ALL_TILES.length, 42);

  assert.equal(tileLabel('Z1'), '东');
  assert.equal(tileLabel('Z5'), '中');
  assert.equal(tileLabel('H8'), '菊');
  assert.equal(tileLabel('W3'), '三万');
  assert.ok(isHonorTile('Z7'));
  assert.ok(isFlowerTile('H1'));
  assert.ok(!isHonorTile('W1'));

  assert.deepEqual(sortHand(['H1', 'Z2', 'B1', 'W9', 'T5', 'Z1']), ['W9', 'T5', 'B1', 'Z1', 'Z2', 'H1']);
});

test('hand: honors form triplets/pairs but never sequences', () => {
  // 东东东 南南 + 123万 456筒 789条
  const ok = ['Z1', 'Z1', 'Z1', 'Z2', 'Z2', 'W1', 'W2', 'W3', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9'];
  assert.ok(isStandardHand(c(ok)));
  // 东南西 不是顺子
  const bad = ['Z1', 'Z2', 'Z3', 'Z5', 'Z5', 'W1', 'W2', 'W3', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9'];
  assert.ok(!isStandardHand(c(bad)));
  // 8-9-1 跨越花色边界也不是顺子
  const wrap = ['W8', 'W9', 'T1', 'Z5', 'Z5', 'W1', 'W2', 'W3', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9'];
  assert.ok(!isStandardHand(c(wrap)));
  // 字牌刻子不会和下一种字牌误连
  const decomps = enumerateStandardDecompositions(c(ok));
  assert.ok(decomps.length >= 1);
  assert.ok(decomps.every((d) => d.sets.every((s) => s.type === 'KE' || s.tiles[0] < 27)));
});

test('hand: wildcard (癞子) support for standard hand and seven pairs', () => {
  // 13 张 + 1 癞子：缺 W3 的 123万
  const hand13 = ['W1', 'W2', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9', 'Z1', 'Z1', 'Z1', 'Z2', 'Z2'];
  assert.ok(isStandardHand(c(hand13), 0, { wild: 1 }));
  // 89 + 癞子 = 789
  const edge = ['W8', 'W9', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9', 'Z1', 'Z1', 'Z1', 'Z2', 'Z2'];
  assert.ok(isStandardHand(c(edge), 0, { wild: 1 }));
  // 两张癞子作将
  const wildPair = ['W1', 'W2', 'W3', 'T4', 'T5', 'T6', 'B7', 'B8', 'B9', 'Z1', 'Z1', 'Z1'];
  assert.ok(isStandardHand(c(wildPair), 0, { wild: 2 }));
  // 不可能的牌型即使有癞子也不能胡
  const junk = ['W1', 'W4', 'W7', 'T1', 'T4', 'T7', 'B1', 'B4', 'B7', 'Z1', 'Z2', 'Z3', 'Z4'];
  assert.ok(!isStandardHand(c(junk), 0, { wild: 1 }));
  // 副露后剩 2 组 + 将
  assert.ok(isStandardHand(c(['W1', 'W2', 'W3', 'Z5', 'Z5', 'Z5', 'B9', 'B9']), 2));

  const pairs = ['W1', 'W1', 'W2', 'W2', 'T3', 'T3', 'T4', 'T4', 'B5', 'B5', 'Z1', 'Z1', 'Z7'];
  assert.ok(isSevenPairs(c(pairs), { wild: 1 }));
  assert.ok(!isSevenPairs(c(pairs)));
  const four = ['W1', 'W1', 'W1', 'W1', 'T3', 'T3', 'T4', 'T4', 'B5', 'B5', 'Z1', 'Z1', 'Z7', 'Z7'];
  assert.ok(isSevenPairs(c(four)));
  assert.ok(!isSevenPairs(c(four), { allowFour: false }));
});

test('hand: thirteen orphans (十三幺)', () => {
  const orphans = ['W1', 'W9', 'T1', 'T9', 'B1', 'B9', 'Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'];
  assert.ok(isThirteenOrphans(c([...orphans, 'Z7'])));
  assert.ok(!isThirteenOrphans(c([...orphans, 'W5'])));
  // 缺一种用癞子补
  assert.ok(isThirteenOrphans(c([...orphans.slice(1), 'Z7']), { wild: 1 }));
});

test('variant registry: sichuan is registered and exposes public metadata', () => {
  assert.equal(DEFAULT_VARIANT_ID, 'sichuan');
  const v = getVariant('sichuan');
  assert.ok(v);
  assert.equal(v.playerCount, 4);

  const pub = listPublicVariants();
  const sc = pub.find((x) => x.id === 'sichuan');
  assert.ok(sc);
  assert.equal(sc.tileKinds.length, 27);
  assert.ok(sc.ruleFields.some((f) => f.key === 'swapThree'));
  assert.equal(typeof sc.createRound, 'undefined');
  assert.deepEqual(sc.defaultRules, getDefaultRules('sichuan'));

  const round = createRoundForRules(sanitizeRules({ swapThree: false }), { dealerSeat: 1 });
  assert.equal(round.variantId, 'sichuan');
  assert.equal(round.phase, 'DING_QUE');
  assert.deepEqual(round.getPendingSeats(), [0, 1, 2, 3]);

  assert.throws(() => registerVariant({ ...v }), /已存在/);
  assert.throws(() => registerVariant({ id: 'broken' }), /缺少/);
});

test('sanitizeRules: validates per variant schema and keeps legacy rules working', () => {
  const defaults = sanitizeRules();
  assert.deepEqual(defaults, {
    variant: 'sichuan',
    baseScore: 1,
    maxFan: 4,
    swapThree: true,
    zimoMode: 'add_fan',
    dianGangHuaMode: 'dian_pao',
    totalRounds: 8,
    turnTimeoutSec: 30,
  });

  // 旧数据没有 variant 字段 → 视为四川麻将
  const legacy = sanitizeRules({}, { baseScore: 5, maxFan: 6, swapThree: false, totalRounds: 4 });
  assert.equal(legacy.variant, 'sichuan');
  assert.equal(legacy.baseScore, 5);
  assert.equal(legacy.maxFan, 6);
  assert.equal(legacy.swapThree, false);
  assert.equal(legacy.totalRounds, 4);

  // 越界与非法值
  const clamped = sanitizeRules({ baseScore: 999, maxFan: -3, zimoMode: 'bogus', turnTimeoutSec: 0, junk: 1 });
  assert.equal(clamped.baseScore, 100);
  assert.equal(clamped.maxFan, 1);
  assert.equal(clamped.zimoMode, 'add_fan');
  assert.equal(clamped.turnTimeoutSec, 0);
  assert.equal('junk' in clamped, false);

  // 封顶上限校验（川麻 / 武汉）
  assert.equal(sanitizeRules({ maxFan: 20 }).maxFan, 20);
  assert.equal(sanitizeRules({ maxFan: 99 }).maxFan, 20);
  assert.equal(sanitizeRules({ variant: 'wuhan', capMultiplier: 2000 }).capMultiplier, 2000);
  assert.equal(sanitizeRules({ variant: 'wuhan', capMultiplier: 9999 }).capMultiplier, 2000);

  // 未知玩法回退到默认玩法
  assert.equal(sanitizeRules({ variant: 'not-exist' }).variant, 'sichuan');
  // 字符串布尔值
  assert.equal(sanitizeRules({ swapThree: 'false' }).swapThree, false);

  // 经典斗地主玩法元数据与规则校验
  const ddz = listPublicVariants().find((x) => x.id === 'doudizhu');
  assert.ok(ddz);
  assert.equal(ddz.category, 'poker');
  assert.equal(ddz.tableLayout, 'doudizhu');
  assert.equal(ddz.playerCount, 3);
  assert.equal(ddz.cardCodes.length, 54);
  assert.equal(ddz.tileKinds, null);
  const ddzRules = sanitizeRules({ variant: 'doudizhu', maxMultiplier: 9999, allowDouble: 'true' });
  assert.equal(ddzRules.variant, 'doudizhu');
  assert.equal(ddzRules.maxMultiplier, 1024);
  assert.equal(ddzRules.allowDouble, true);

  // 四人斗地主 / 德州扑克 / 唬牌 玩法元数据与规则校验
  const ddz4 = listPublicVariants().find((x) => x.id === 'doudizhu4');
  assert.ok(ddz4);
  assert.equal(ddz4.category, 'poker');
  assert.equal(ddz4.tableLayout, 'doudizhu');
  assert.equal(ddz4.playerCount, 4);
  assert.equal(sanitizeRules({ variant: 'doudizhu4', wingRule: 'classic', maxMultiplier: 9999 }).maxMultiplier, 2048);

  const ddz4Ally = listPublicVariants().find((x) => x.id === 'doudizhu4_ally');
  assert.ok(ddz4Ally);
  assert.equal(ddz4Ally.category, 'poker');
  assert.equal(ddz4Ally.tableLayout, 'doudizhu');
  assert.equal(ddz4Ally.playerCount, 4);
  assert.equal(ddz4Ally.cardCodes.length, 54);
  assert.equal(sanitizeRules({ variant: 'doudizhu4_ally', allowSoloCall: 'false' }).allowSoloCall, false);

  const th = listPublicVariants().find((x) => x.id === 'texasholdem');
  assert.ok(th);
  assert.equal(th.category, 'poker');
  assert.equal(th.tableLayout, 'texasholdem');
  assert.equal(th.playerCount, 6);
  assert.equal(th.configurableSeats, true);
  assert.equal(th.cardCodes.length, 52);
  const thRules = sanitizeRules({ variant: 'texasholdem', seatCount: 2, smallBlind: 10, ante: 'true' });
  assert.equal(thRules.seatCount, 2);
  assert.equal(thRules.smallBlind, 10);
  assert.equal(thRules.ante, true);

  const hp = listPublicVariants().find((x) => x.id === 'hupai');
  assert.ok(hp);
  assert.equal(hp.category, 'poker');
  assert.equal(hp.tableLayout, 'hupai');
  assert.equal(hp.playerCount, 4);
  assert.equal(hp.configurableSeats, true);
  const hpRules = sanitizeRules({ variant: 'hupai', seatCount: 6, deckMode: 'standard_52', maxPlayCount: 6 });
  assert.equal(hpRules.seatCount, 6);
  assert.equal(hpRules.deckMode, 'standard_52');
  assert.equal(hpRules.maxPlayCount, 6);
});
