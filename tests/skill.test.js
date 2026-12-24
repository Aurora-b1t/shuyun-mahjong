import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVariant,
  getDefaultRules,
  sanitizeRules,
  createRoundForRules,
  listPublicVariants,
} from '../src/engine/variants/index.js';
import { SkillMahjongRound } from '../src/engine/variants/skill/round.js';
import { SKILLS, SKILL_POOLS, dealSkillsForRound } from '../src/engine/variants/skill/skills.js';

const BASE = { swapThree: false, baseScore: 2, maxFan: 4, zimoMode: 'add_fan' };

function playingRound(fixedSkillHands, extraRules = {}) {
  const round = new SkillMahjongRound({
    rules: { ...BASE, ...extraRules },
    dealerSeat: 0,
    fixedSkillHands,
  });
  for (let s = 0; s < 4; s += 1) {
    assert.equal(round.submitDingQue(s, 'B').ok, true);
  }
  assert.equal(round.phase, 'PLAYING');
  return round;
}

function totalTileCount(round) {
  let n = round.remainingWall + round.claimedHuTiles.length;
  for (const p of round.players) {
    n += p.hand.length + p.discards.length;
    for (const m of p.melds) n += m.type === 'PENG' ? 3 : 4;
  }
  return n;
}

function assertValidHandSizes(round) {
  for (const p of round.players) {
    if (p.hasWon) continue;
    const total = p.hand.length + p.melds.length * 3;
    const expected = p.seat === round.currentTurnSeat && round.subPhase === 'TURN_ACTION' ? 14 : 13;
    assert.equal(total, expected, `seat ${p.seat} invalid hand+meld total ${total} (expected ${expected})`);
  }
}

test('skill: variant registration, rule schema, and cross-variant isolation', () => {
  const v = getVariant('skill');
  assert.ok(v);
  assert.equal(v.name, '技能麻将');
  assert.equal(v.ruleFields[0].key, 'skillsPerPlayer');
  assert.equal(v.ruleFields[1].key, 'skillPool');
  const sichuanKeys = getVariant('sichuan').ruleFields.map((f) => f.key);
  assert.deepEqual(v.ruleFields.slice(2).map((f) => f.key), sichuanKeys);
  assert.ok(!sichuanKeys.includes('skillsPerPlayer'));

  const pub = listPublicVariants().find((x) => x.id === 'skill');
  assert.equal(pub.tileKinds.length, 27);
  assert.equal(getDefaultRules('skill').skillsPerPlayer, 3);
  assert.equal(getDefaultRules('skill').skillPool, 'all');

  const rules = sanitizeRules({ variant: 'skill', skillsPerPlayer: 99, skillPool: 'nasty', baseScore: 5 });
  assert.equal(rules.skillsPerPlayer, 5);
  assert.equal(rules.skillPool, 'nasty');
  assert.equal(rules.baseScore, 5);
  assert.equal(sanitizeRules({ variant: 'skill', skillsPerPlayer: 0, skillPool: 'bogus' }).skillsPerPlayer, 2);
  assert.equal(sanitizeRules({ variant: 'skill', skillPool: 'bogus' }).skillPool, 'all');
  assert.equal(sanitizeRules({ variant: 'sichuan' }, rules).skillsPerPlayer, undefined);

  const r = createRoundForRules(rules, { dealerSeat: 2 });
  assert.ok(r instanceof SkillMahjongRound);
  assert.equal(r.variantId, 'skill');
  assert.equal(r.skills.every((h) => h.length === 5), true);
});

test('skill: deal pools respect counts, uniqueness, and reflect shield caps', () => {
  for (let i = 0; i < 60; i += 1) {
    const allHand = dealSkillsForRound(4, 'all');
    for (const h of allHand) {
      assert.equal(h.length, 4);
      assert.equal(new Set(h.map((x) => x.skillId)).size, 4);
      assert.ok(h.filter((x) => x.skillId === 'reflect_shield').length <= 1);
    }

    const nastyHand = dealSkillsForRound(5, 'nasty');
    for (const h of nastyHand) {
      assert.equal(h.length, 5);
      assert.equal(new Set(h.map((x) => x.skillId)).size, 5);
      assert.ok(h.every((x) => SKILL_POOLS.nasty.ids.includes(x.skillId)));
      assert.ok(h.filter((x) => x.skillId === 'reflect_shield').length <= 1);
    }

    const chaosHand = dealSkillsForRound(5, 'chaos');
    for (const h of chaosHand) {
      assert.equal(h.length, 5);
      assert.ok(h.filter((x) => x.skillId === 'reflect_shield').length <= 2);
    }
  }
  assert.equal(SKILLS.length, 14);
});

test('skill: nasty single-target skills & reflect shield mechanics', () => {
  // 1. 强行改缺 + 限制每回合 1 张 + 掀桌明牌隐私与自动到期
  const r1 = playingRound([['force_reque', 'expose_hand'], ['steal_skill'], [], []]);
  r1.players[1].hand = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'T1', 'T2', 'T3', 'T4', 'T5'];
  const instForce = r1.skills[0][0].instanceId;
  const instExpose = r1.skills[0][1].instanceId;
  // 被动与非自己回合限制
  assert.equal(r1.performAction(1, { type: 'CAST_SKILL', instanceId: r1.skills[1][0].instanceId, targetSeat: 0 }).ok, false);
  // 成功释放强行改缺
  assert.equal(r1.performAction(0, { type: 'CAST_SKILL', instanceId: instForce, targetSeat: 1 }).ok, true);
  assert.equal(r1.players[1].voidSuit, 'W');
  // 同一回合不可再释放第二张
  assert.equal(r1.performAction(0, { type: 'CAST_SKILL', instanceId: instExpose, targetSeat: 1 }).ok, false);
  // 隐私校验：座位 0 绝不能看到座位 1 的具体技能
  const v0 = r1.getPlayerView(0);
  assert.equal(v0.players[1].skillCount, 1);
  assert.equal(v0.players[1].skills, undefined);
  assert.equal(v0.players[1].hand, null);
  assert.equal(r1.getAdminView().players[1].skills[0].skillId, 'steal_skill');

  // 2. 掀桌明牌：全桌可见，且座位 1 打出 2 张牌后自动盖回
  const r2 = playingRound([['expose_hand'], [], [], []]);
  assert.equal(r2.performAction(0, { type: 'CAST_SKILL', instanceId: r2.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.ok(Array.isArray(r2.getPlayerView(2).players[1].hand));
  assert.equal(r2.debuffs[1].exposedTurns, 2);
  r2._onAfterDiscard(1, r2.players[1].hand[0]);
  assert.equal(r2.debuffs[1].exposedTurns, 1);
  r2._onAfterDiscard(1, r2.players[1].hand[0]);
  assert.equal(r2.debuffs[1].exposedTurns, 0);
  assert.equal(r2.getPlayerView(2).players[1].hand, null);

  // 3. 顺手牵羊（不改变总张数与手牌数）
  const r3 = playingRound([['steal_swap'], [], [], []]);
  const beforeCount = totalTileCount(r3);
  r3.players[0].hand = ['B9', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'T1', 'T2', 'T3', 'T4', 'T5'];
  r3.players[1].hand = ['W9', 'W9', 'W9', 'T1', 'T2', 'T3', 'T6', 'T7', 'T8', 'W2', 'W4', 'W6', 'T9'];
  assert.equal(
    r3.performAction(0, { type: 'CAST_SKILL', instanceId: r3.skills[0][0].instanceId, targetSeat: 1, giveTile: 'B9' }).ok,
    true
  );
  assert.equal(totalTileCount(r3), beforeCount);
  assertValidHandSizes(r3);
  assert.ok(r3.players[1].hand.includes('B9'));
  assert.ok(r3.players[0].hand.includes('W9'));
  assert.ok(r3.privateNotes[0].text.includes('顺手牵羊成功'));
  assert.ok(r3.privateNotes[1].text.includes('你被顺手牵羊了'));

  // 4. 手滑魔咒：下次轮到座位 1 摸牌时立刻自动打出一张牌
  const r4 = playingRound([['blind_discard'], [], [], []]);
  assert.equal(r4.performAction(0, { type: 'CAST_SKILL', instanceId: r4.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(r4.debuffs[1].blindDiscard, true);
  const d0 = r4.getValidDiscards(0)[0];
  assert.equal(r4.performAction(0, { type: 'DISCARD', tile: d0 }).ok, true);
  if (r4.subPhase === 'CLAIM_DISCARD') {
    for (const s of r4.getPendingSeats()) r4.performAction(s, { type: 'PASS' });
  }
  assert.equal(r4.debuffs[1].blindDiscard, false);
  assert.ok(r4.players[1].discards.length >= 1);

  // 5. 冰封跳过：下次轮到座位 1 时直接跳过至座位 2
  const r5 = playingRound([['freeze_turn'], [], [], []]);
  assert.equal(r5.performAction(0, { type: 'CAST_SKILL', instanceId: r5.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(r5._findNextTurnSeat(0), 2);
  assert.equal(r5.debuffs[1].frozenTurns, 0);

  // 6. 封口禁令：禁碰禁杠
  const r6 = playingRound([['seal_melds'], [], [], []]);
  r6.players[0].hand = ['W1', 'W1', 'W2', 'W2', 'W3', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'T5', 'T1'];
  r6.players[1].hand = ['T5', 'T5', 'T5', 'W1', 'W4', 'W7', 'T1', 'T4', 'T8', 'T9', 'W9', 'W8', 'T2'];
  assert.equal(r6.performAction(0, { type: 'CAST_SKILL', instanceId: r6.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(r6.performAction(0, { type: 'DISCARD', tile: 'T5' }).ok, true);
  assert.ok(!r6.getValidActions(1).some((a) => a.type === 'PENG' || a.type === 'MING_GANG'));

  // 7. 破产通缉：胡牌赔付翻倍
  const r7 = playingRound([['bounty_mark'], [], [], []]);
  assert.equal(r7.performAction(0, { type: 'CAST_SKILL', instanceId: r7.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(r7._huPaymentAmount(1, 0, 16), 32);
  assert.equal(r7._huPaymentAmount(2, 0, 16), 16);

  // 8. 顺手摸技
  const r8 = playingRound([['steal_skill'], ['fan_boost'], [], []]);
  assert.equal(r8.performAction(0, { type: 'CAST_SKILL', instanceId: r8.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(r8.skills[1].length, 0);
  assert.equal(r8.skills[0].length, 1);
  assert.equal(r8.skills[0][0].skillId, 'fan_boost');
});

test('skill: reflect shield bounces nasty skills back to caster (including blind_discard & seal_melds)', () => {
  // 不可主动释放被动反弹符
  const rPassive = playingRound([['reflect_shield'], [], [], []]);
  assert.equal(rPassive.performAction(0, { type: 'CAST_SKILL', instanceId: rPassive.skills[0][0].instanceId }).ok, false);

  // 反弹破产通缉
  const rBounty = playingRound([['bounty_mark'], ['reflect_shield'], [], []]);
  assert.equal(rBounty.performAction(0, { type: 'CAST_SKILL', instanceId: rBounty.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(rBounty.skills[1].length, 0);
  assert.equal(rBounty.debuffs[1].bounty, false);
  assert.equal(rBounty.debuffs[0].bounty, true);

  // 反弹封口禁令：给施法者加 3，确保本回合打完牌后仍有完整 2 回合
  const rSeal = playingRound([['seal_melds'], ['reflect_shield'], [], []]);
  assert.equal(rSeal.performAction(0, { type: 'CAST_SKILL', instanceId: rSeal.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(rSeal.debuffs[0].sealTurns, 3);
  rSeal.performAction(0, { type: 'DISCARD', tile: rSeal.getValidDiscards(0)[0] });
  assert.equal(rSeal.debuffs[0].sealTurns, 2);

  // 反弹手滑魔咒：当场随机打出施法者的牌并结束其回合
  const rBlind = playingRound([['blind_discard'], ['reflect_shield'], [], []]);
  assert.equal(rBlind.performAction(0, { type: 'CAST_SKILL', instanceId: rBlind.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(rBlind.players[0].discards.length, 1);
  assert.equal(rBlind.debuffs[1].blindDiscard, false);

  // 反弹顺手摸技：原目标反偷施法者剩余技能
  const rSteal = playingRound([['steal_skill', 'god_draw'], ['reflect_shield'], [], []]);
  assert.equal(rSteal.performAction(0, { type: 'CAST_SKILL', instanceId: rSteal.skills[0][0].instanceId, targetSeat: 1 }).ok, true);
  assert.equal(rSteal.skills[0].length, 0);
  assert.equal(rSteal.skills[1].length, 1);
  assert.equal(rSteal.skills[1][0].skillId, 'god_draw');
});

test('skill: chaos & buff skills (chaos_shuffle, extort_tax, reverse_order, god_draw, fan_boost)', () => {
  // 乾坤搅局：牌数守恒
  const rShuffle = playingRound([['chaos_shuffle'], [], [], []]);
  const before = totalTileCount(rShuffle);
  assert.equal(rShuffle.performAction(0, { type: 'CAST_SKILL', instanceId: rShuffle.skills[0][0].instanceId }).ok, true);
  assert.equal(totalTileCount(rShuffle), before);
  assertValidHandSizes(rShuffle);

  // 强收保护费：严格零和
  const rTax = playingRound([['extort_tax'], [], [], []], { baseScore: 3 });
  assert.equal(rTax.performAction(0, { type: 'CAST_SKILL', instanceId: rTax.skills[0][0].instanceId }).ok, true);
  assert.deepEqual(rTax.roundDeltas, [18, -6, -6, -6]);

  // 逆转乾坤：逆时针 ↔ 顺时针
  const rRev = playingRound([['reverse_order'], [], [], []]);
  assert.equal(rRev.turnDirection, 1);
  assert.equal(rRev.performAction(0, { type: 'CAST_SKILL', instanceId: rRev.skills[0][0].instanceId }).ok, true);
  assert.equal(rRev.turnDirection, -1);
  assert.equal(rRev._findNextTurnSeat(0), 3);

  // 钦点神抽：能立刻胡牌时必定抽中胡牌
  const rGod = playingRound([['god_draw'], [], [], []]);
  rGod.players[0].hand = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T6', 'T7', 'T8', 'T5', 'B9'];
  rGod.deck[rGod.wallCursor] = 'T9';
  rGod.deck[rGod.wallCursor + 1] = 'T5';
  const wallBefore = rGod.remainingWall;
  const totalBefore = totalTileCount(rGod);
  assert.equal(
    rGod.performAction(0, { type: 'CAST_SKILL', instanceId: rGod.skills[0][0].instanceId, giveTile: 'B9' }).ok,
    true
  );
  assert.equal(rGod.remainingWall, wallBefore);
  assert.equal(totalTileCount(rGod), totalBefore);
  assert.ok(rGod.getValidActions(0).some((a) => a.type === 'HU'));

  // 狂暴加倍：胡牌 +2 番且个人封顶同步 +2，且结算备注不重复
  const rBoost = playingRound([['fan_boost'], [], [], []], { maxFan: 4 });
  assert.equal(rBoost.performAction(0, { type: 'CAST_SKILL', instanceId: rBoost.skills[0][0].instanceId }).ok, true);
  assert.equal(rBoost._rulesForSeat(0).maxFan, 6);
  assert.equal(rBoost._rulesForSeat(1).maxFan, 4);
  const res = rBoost._evalHu(
    ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T6', 'T7', 'T8', 'T5', 'T5'],
    [],
    { voidSuit: 'B', isZimo: true },
    0
  );
  assert.ok(res.patterns.some((p) => p.name === '狂暴+2番' && p.skill));
  assert.equal(res.fan, 3);
  rBoost.abortRound();
  const noteCount = rBoost.settlement.notes.length;
  rBoost.abortRound();
  assert.equal(rBoost.settlement.notes.length, noteCount);
});

test('skill: stress-tests 40 full 4-bot rounds across all pools with zero-sum & conservation', () => {
  const v = getVariant('skill');
  const pools = ['all', 'nasty', 'chaos'];
  let totalSkillCasts = 0;

  for (let i = 0; i < 40; i += 1) {
    const rules = sanitizeRules({
      variant: 'skill',
      skillPool: pools[i % pools.length],
      skillsPerPlayer: 2 + (i % 4),
      swapThree: i % 2 === 0,
      baseScore: 1 + (i % 3),
    });
    const round = createRoundForRules(rules, { dealerSeat: i % 4 });
    let guard = 0;
    while (round.phase !== 'FINISHED' && guard < 3500) {
      guard += 1;
      const mutated = v.runAutoStep(round, round.getPendingSeats(), () => (i % 3 === 0 ? 'hard' : i % 3 === 1 ? 'normal' : 'easy'));
      assert.ok(mutated, `round ${i} (${rules.skillPool}): bot got stuck at ${round.phase}/${round.subPhase}`);
      assert.equal(totalTileCount(round), 108, `round ${i}: tile count drifted`);
    }
    assert.equal(round.phase, 'FINISHED', `round ${i}: did not finish`);
    assert.equal(round.settlement.deltas.reduce((a, b) => a + b, 0), 0, `round ${i}: not zero-sum`);
    assert.ok(round.settlement.skillSummary, `round ${i}: missing skillSummary`);
    totalSkillCasts += round.settlement.skillSummary.castCount;
  }

  assert.ok(totalSkillCasts > 40, `expected frequent skill usage across 40 rounds, got ${totalSkillCasts}`);
});
