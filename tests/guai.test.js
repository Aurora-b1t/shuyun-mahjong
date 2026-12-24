import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVariant,
  getDefaultRules,
  sanitizeRules,
  createRoundForRules,
  listPublicVariants,
} from '../src/engine/variants/index.js';
import { GuaiMahjongRound, pickGuaiRuleId } from '../src/engine/variants/guai/round.js';
import { GUAI_RULES, GUAI_POOLS, GUAI_RULE_MAP } from '../src/engine/variants/guai/rules.js';
import { SichuanMahjongRound } from '../src/engine/variants/sichuan/round.js';

const NO_CAP = { swapThree: false, baseScore: 1, maxFan: 10, zimoMode: 'add_fan' };

/** 不换三张 + 全部定缺条子，直接进入行牌阶段 */
function playingRound(guaiRuleId, extra = {}) {
  const round = new GuaiMahjongRound({ rules: { ...NO_CAP, ...extra.rules }, dealerSeat: 0, guaiRuleId, ...extra });
  if (round.phase === 'DING_QUE') {
    for (let s = 0; s < 4; s += 1) round.submitDingQue(s, 'B');
  }
  assert.equal(round.phase, 'PLAYING');
  return round;
}

function names(evalRes) {
  return evalRes.patterns.map((p) => p.name);
}

const QIDUI = ['W1', 'W1', 'W2', 'W2', 'W3', 'W3', 'W5', 'W5', 'T7', 'T7', 'T8', 'T8', 'T9', 'T9'];
const PENGPENG = ['W1', 'W1', 'W1', 'W4', 'W4', 'W4', 'T2', 'T2', 'T2', 'T6', 'T6', 'T6', 'T9', 'T9'];
const PINGHU_WITH_W1 = ['W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T2', 'T3', 'T4', 'T8', 'T8'];
const DUANYAO = ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T2', 'T3', 'T4', 'T6', 'T7', 'T8', 'T5', 'T5'];

test('guai: registered as a standalone variant reusing Sichuan rule fields', () => {
  const v = getVariant('guai');
  assert.ok(v);
  assert.equal(v.name, '怪规则麻将');
  assert.equal(v.ruleFields[0].key, 'guaiRule');
  const sichuanKeys = getVariant('sichuan').ruleFields.map((f) => f.key);
  assert.deepEqual(v.ruleFields.slice(1).map((f) => f.key), sichuanKeys);
  // 川麻自身规则字段不受影响
  assert.ok(!sichuanKeys.includes('guaiRule'));

  const pub = listPublicVariants().find((x) => x.id === 'guai');
  assert.equal(pub.tileKinds.length, 27);
  assert.equal(getDefaultRules('guai').guaiRule, 'random');

  const rules = sanitizeRules({ variant: 'guai', guaiRule: 'no_peng', maxFan: 5 });
  assert.equal(rules.guaiRule, 'no_peng');
  assert.equal(rules.maxFan, 5);
  assert.equal(sanitizeRules({ variant: 'guai', guaiRule: 'bogus' }).guaiRule, 'random');
  // 切回川麻时丢弃怪规则字段
  assert.equal(sanitizeRules({ variant: 'sichuan' }, rules).guaiRule, undefined);

  const round = createRoundForRules(rules, { dealerSeat: 1 });
  assert.ok(round instanceof GuaiMahjongRound);
  assert.equal(round.variantId, 'guai');
  assert.equal(round.guaiRule.id, 'no_peng');
  const view = round.getPlayerView(0);
  assert.equal(view.guaiRule.name, '禁碰令');
  assert.ok(view.events.some((e) => e.type === 'GUAI_RULE' && e.id === 'no_peng'));
  assert.equal(round.getAdminView().guaiRule.id, 'no_peng');
});

test('guai: rule picking honours fixed rules and the bonus-only pool', () => {
  for (const r of GUAI_RULES) assert.equal(pickGuaiRuleId(r.id), r.id);
  for (let i = 0; i < 200; i += 1) {
    assert.ok(GUAI_POOLS.random_bonus.includes(pickGuaiRuleId('random_bonus')));
    assert.ok(GUAI_RULE_MAP[pickGuaiRuleId('random')]);
  }
  assert.ok(GUAI_POOLS.random_bonus.every((id) => GUAI_RULE_MAP[id].kind === 'bonus'));
});

test('guai bonus rules: 七对狂欢 / 碰碰大吉 / 幸运牌 / 断幺九 / 自摸为王', () => {
  const qidui = playingRound('qidui_party');
  assert.ok(names(qidui._evalHu(QIDUI, [], {})).includes('七对狂欢'));
  assert.equal(qidui._evalHu(QIDUI, [], {}).fan, 2 + 2);
  assert.ok(!names(qidui._evalHu(PENGPENG, [], {})).includes('七对狂欢'));

  const peng = playingRound('pengpeng_luck');
  const pengRes = peng._evalHu(PENGPENG, [], {});
  assert.deepEqual(names(pengRes), ['碰碰胡', '碰碰大吉']);
  assert.equal(pengRes.fan, 1 + 2);
  assert.ok(!names(peng._evalHu(PINGHU_WITH_W1, [], {})).includes('碰碰大吉'));

  const lucky = playingRound('lucky_tile', { luckyTile: 'W1' });
  assert.equal(lucky.luckyTile, 'W1');
  assert.match(lucky.getGuaiRuleInfo().desc, /一万/);
  const luckyRes = lucky._evalHu(PINGHU_WITH_W1, [], {});
  assert.ok(names(luckyRes).includes('幸运牌×3'));
  assert.equal(luckyRes.fan, 3);
  // 副露中的幸运牌也计入
  const meldRes = lucky._evalHu(PINGHU_WITH_W1.slice(3), [{ type: 'PENG', tile: 'W1' }], {});
  assert.ok(names(meldRes).includes('幸运牌×3'));
  assert.ok(!names(lucky._evalHu(DUANYAO, [], {})).some((n) => n.startsWith('幸运牌')));

  const dy = playingRound('duanyao');
  assert.ok(names(dy._evalHu(DUANYAO, [], {})).includes('断幺九'));
  assert.ok(!names(dy._evalHu(PINGHU_WITH_W1, [], {})).includes('断幺九'));

  const zm = playingRound('zimo_king');
  assert.deepEqual(names(zm._evalHu(DUANYAO, [], { isZimo: true })), ['平胡', '自摸', '自摸为王']);
  assert.ok(!names(zm._evalHu(DUANYAO, [], { isZimo: false })).includes('自摸为王'));

  // 怪规则加番同样受封顶限制
  const capped = new GuaiMahjongRound({ rules: { ...NO_CAP, maxFan: 3 }, guaiRuleId: 'qidui_party' });
  for (let s = 0; s < 4; s += 1) capped.submitDingQue(s, 'B');
  const cappedRes = capped._evalHu(QIDUI, [], { isZimo: true });
  assert.equal(cappedRes.rawFan, 5);
  assert.equal(cappedRes.fan, 3);
});

test('guai situational rules: 绝地反击 and 一血奖励 only apply while playing', () => {
  const ls = playingRound('last_stand');
  assert.ok(!names(ls._evalHu(DUANYAO, [], {})).includes('绝地反击'));
  ls.wallCursor = ls.deck.length - 16;
  assert.equal(ls.remainingWall, 16);
  assert.ok(names(ls._evalHu(DUANYAO, [], {})).includes('绝地反击'));

  const fb = playingRound('first_blood');
  assert.ok(names(fb._evalHu(DUANYAO, [], {})).includes('一血奖励'));
  fb.winCounter = 1;
  assert.ok(!names(fb._evalHu(DUANYAO, [], {})).includes('一血奖励'));

  // 听牌提示同步体现怪规则番数
  const tingRound = playingRound('duanyao');
  tingRound.players[1].hand = DUANYAO.slice(0, 13);
  const waits = tingRound.getPlayerView(1).currentTingWaits;
  assert.ok(waits.length > 0);
  assert.ok(waits.every((w) => w.patterns.some((p) => p.name === '断幺九')));
});

function setupPengScenario(round) {
  round.players[0].hand = ['W1', 'W1', 'W2', 'W2', 'W3', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'T5', 'T1'];
  round.players[1].hand = ['T5', 'T5', 'W1', 'W4', 'W7', 'T1', 'T4', 'T8', 'T9', 'W9', 'W8', 'T2', 'T3'];
  round.players[2].hand = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'T1', 'T2', 'T3', 'T4'];
  round.players[3].hand = ['W1', 'W1', 'W5', 'W5', 'W9', 'W9', 'T1', 'T1', 'T9', 'T9', 'T7', 'T8', 'W3'];
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'T5' }).ok, true);
}

test('guai twist rules: 禁碰令 removes PENG, 狂风暴雨 doubles gang money', () => {
  // 对照：普通川麻可以碰
  const normal = new SichuanMahjongRound({ rules: NO_CAP, dealerSeat: 0 });
  for (let s = 0; s < 4; s += 1) normal.submitDingQue(s, 'B');
  setupPengScenario(normal);
  assert.ok(normal.getValidActions(1).some((a) => a.type === 'PENG'));

  const noPeng = playingRound('no_peng');
  setupPengScenario(noPeng);
  assert.ok(!noPeng.getValidActions(1).some((a) => a.type === 'PENG'));
  assert.equal(noPeng.subPhase, 'TURN_ACTION');
  assert.equal(noPeng.currentTurnSeat, 1);
  assert.equal(noPeng.performAction(1, { type: 'PENG' }).ok, false);

  const storm = playingRound('gang_storm');
  storm.players[0].hand = ['W1', 'W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T8', 'T9'];
  assert.equal(storm.performAction(0, { type: 'AN_GANG', tile: 'W1' }).ok, true);
  assert.deepEqual(storm.roundDeltas, [12, -4, -4, -4]);
  assert.equal(storm.gangLedger[0].payments[0].amount, 4);
});

test('guai twist rules: 封顶抬高 raises cap, 命运定缺 assigns void suits automatically', () => {
  const sky = new GuaiMahjongRound({ rules: { ...NO_CAP, maxFan: 4 }, guaiRuleId: 'sky_high' });
  assert.equal(sky.rules.maxFan, 6);
  assert.match(sky.getGuaiRuleInfo().desc, /6 番/);
  assert.equal(sky.getPlayerView(0).rules.maxFan, 6);

  const fateNoSwap = new GuaiMahjongRound({ rules: NO_CAP, guaiRuleId: 'fate_que', fateSuits: ['W', 'T', 'B', 'W'] });
  assert.equal(fateNoSwap.phase, 'PLAYING');
  assert.deepEqual(fateNoSwap.players.map((p) => p.voidSuit), ['W', 'T', 'B', 'W']);
  assert.deepEqual(fateNoSwap.getPendingSeats(), [0]);

  const fateSwap = new GuaiMahjongRound({ rules: { ...NO_CAP, swapThree: true }, guaiRuleId: 'fate_que' });
  assert.equal(fateSwap.phase, 'SWAP_THREE');
  getVariant('guai').runAutoStep(fateSwap, [0, 1, 2, 3], () => 'normal');
  assert.equal(fateSwap.phase, 'PLAYING');
  assert.ok(fateSwap.players.every((p, s) => p.voidSuit === fateSwap.fateSuits[s]));

  // 无效 fateSuits（空数组、长度不足、含非法花色）应回退为随机合法花色，不能卡死在 DING_QUE
  for (const bad of [[], ['W', 'T'], ['W', 'T', 'B', 'X']]) {
    const r = new GuaiMahjongRound({ rules: NO_CAP, guaiRuleId: 'fate_que', fateSuits: bad });
    assert.equal(r.phase, 'PLAYING');
    assert.equal(r.fateSuits.length, 4);
    assert.ok(r.players.every((p) => ['W', 'T', 'B'].includes(p.voidSuit)));
  }

  // 封顶上限调大至 20，sky_high 在 20 番基础上抬高到 22 番且分值为安全整数
  assert.equal(sanitizeRules({ variant: 'guai', maxFan: 20 }).maxFan, 20);
  assert.equal(sanitizeRules({ variant: 'guai', maxFan: 50 }).maxFan, 20);
  const skyMax = new GuaiMahjongRound({ rules: { ...NO_CAP, baseScore: 100, maxFan: 20 }, guaiRuleId: 'sky_high' });
  assert.equal(skyMax.rules.maxFan, 22);
  assert.match(skyMax.getGuaiRuleInfo().desc, /22 番/);
  for (let s = 0; s < 4; s += 1) skyMax.submitDingQue(s, 'B');
  const scoreRes = skyMax._evalHu(QIDUI, [], { isZimo: true });
  assert.ok(Number.isSafeInteger(scoreRes.score) && scoreRes.score > 0);
  assert.equal(100 * (2 ** 22), 419430400);
  assert.ok(Number.isSafeInteger(100 * (2 ** 22)));
});

test('guai settlement: carries the rule info and a note; abort also annotates', () => {
  const round = playingRound('zimo_king');
  const settlement = round.abortRound();
  assert.equal(settlement.guaiRule.id, 'zimo_king');
  assert.match(settlement.notes[0], /自摸为王/);
  // 重复 abort 不会重复添加说明
  round.abortRound();
  assert.equal(round.settlement.notes.length, 1);
});

test('guai: every rule survives full 4-bot rounds with exact zero-sum settlement', () => {
  const v = getVariant('guai');
  for (const rule of GUAI_RULES) {
    for (let i = 0; i < 4; i += 1) {
      const rules = sanitizeRules({ variant: 'guai', guaiRule: rule.id, swapThree: i % 2 === 0 });
      const round = createRoundForRules(rules, { dealerSeat: i % 4 });
      let guard = 0;
      while (round.phase !== 'FINISHED' && guard < 3000) {
        guard += 1;
        const mutated = v.runAutoStep(round, round.getPendingSeats(), () => (i % 2 ? 'hard' : 'normal'));
        assert.ok(mutated, `${rule.id}: bot got stuck at ${round.phase}/${round.subPhase}`);
      }
      assert.equal(round.phase, 'FINISHED', `${rule.id}: round did not finish`);
      assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0, `${rule.id}: not zero-sum`);
      assert.equal(round.settlement.guaiRule.id, rule.id);
      if (rule.id === 'no_peng') {
        assert.ok(round.players.every((p) => p.melds.every((m) => m.type !== 'PENG' && m.type !== 'BU_GANG')));
      }
    }
  }
});
