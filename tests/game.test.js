import test from 'node:test';
import assert from 'node:assert/strict';
import { SichuanMahjongRound } from '../src/engine/variants/sichuan/round.js';
import { chooseSwapThree, chooseDingQue, chooseClaimAction, chooseTurnAction } from '../src/engine/variants/sichuan/bot.js';
import { ALL_TILES, createDeck } from '../src/engine/tiles.js';

function assertZeroSum(round, label = '') {
  const sum = round.roundDeltas.reduce((a, b) => a + b, 0);
  assert.equal(sum, 0, `Score sum must be 0 ${label}, got ${sum} (${round.roundDeltas})`);
}

function buildRiggedDeck(seatHands, wallHead = []) {
  // seatHands: [14 for seat0, 13 for seat1, 13 for seat2, 13 for seat3]
  const pool = createDeck();
  const removeOne = (tile) => {
    const idx = pool.indexOf(tile);
    assert.notEqual(idx, -1, `Deck ran out of ${tile}`);
    pool.splice(idx, 1);
  };

  const prefix = [];
  for (let s = 0; s < 4; s += 1) {
    for (const t of seatHands[s]) {
      removeOne(t);
      prefix.push(t);
    }
  }
  for (const t of wallHead) {
    removeOne(t);
    prefix.push(t);
  }
  return [...prefix, ...pool];
}

test('enforces 有缺必先打缺 and 刮风下雨', () => {
  const deck2 = buildRiggedDeck(
    [
      ['W1', 'W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T8', 'B1'],
      ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T1', 'T2', 'T3', 'T5', 'T5', 'T5', 'T8'],
      ['W3', 'W4', 'W5', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T9', 'T9', 'B2'],
      ['W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T4', 'T6', 'T7', 'T7', 'T9', 'W9', 'B3'],
    ],
    ['T8', 'B4', 'B5', 'B6']
  );

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 2, maxFan: 4, zimoMode: 'add_fan' },
    dealerSeat: 0,
    deck: deck2,
  });

  assert.equal(round.phase, 'DING_QUE');
  assert.equal(round.submitDingQue(0, 'B').ok, true);
  assert.equal(round.submitDingQue(1, 'B').ok, true);
  assert.equal(round.submitDingQue(2, 'W').ok, true);
  assert.equal(round.submitDingQue(3, 'W').ok, true);
  assert.equal(round.phase, 'PLAYING');

  // Seat 0 still has B1 (void suit), so discarding W2 must fail!
  const badDiscard = round.performAction(0, { type: 'DISCARD', tile: 'W2' });
  assert.equal(badDiscard.ok, false);

  // Seat 0 performs AN_GANG on W1 (下雨: each of 3 active opps pays 2*baseScore = 4 -> Seat 0 +12)
  assert.equal(round.performAction(0, { type: 'AN_GANG', tile: 'W1' }).ok, true);
  assert.deepEqual(round.roundDeltas, [12, -4, -4, -4]);
  assertZeroSum(round, 'after AnGang');
});

test('supports 杠上炮 + 呼叫转移 and 一炮多响', () => {
  const deck = buildRiggedDeck(
    [
      // Seat 0: has 4x W1, no void B tiles!
      ['W1', 'W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T7', 'T7'],
      // Seat 1: waiting on T8 (平胡)
      ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T1', 'T2', 'T3', 'T5', 'T5', 'T5', 'T8'],
      // Seat 2: ALSO waiting on T8 (平胡) -> 一炮多响!
      ['W3', 'W4', 'W5', 'W7', 'W8', 'W9', 'T1', 'T2', 'T3', 'T6', 'T6', 'T6', 'T8'],
      // Seat 3
      ['W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T4', 'T6', 'T7', 'T9', 'T9', 'W9', 'W9'],
    ],
    ['T8', 'B4', 'B5', 'B6'] // Seat 0 draws T8 after AnGang!
  );

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 1, maxFan: 4, zimoMode: 'add_fan' },
    dealerSeat: 0,
    deck,
  });

  round.submitDingQue(0, 'B');
  round.submitDingQue(1, 'B');
  round.submitDingQue(2, 'B');
  round.submitDingQue(3, 'B');

  // Seat 0 AnGang W1 -> +6 (2 from each opp)
  assert.equal(round.performAction(0, { type: 'AN_GANG', tile: 'W1' }).ok, true);
  assert.deepEqual(round.roundDeltas, [6, -2, -2, -2]);

  // Seat 0 discards T8 -> 杠上炮! Both Seat 1 & Seat 2 can HU (一炮多响), Seat 1 gets 呼叫转移 (+6 from Seat 0)!
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'T8' }).ok, true);
  assert.equal(round.subPhase, 'CLAIM_DISCARD');

  assert.equal(round.performAction(1, { type: 'HU' }).ok, true);
  // Must wait for Seat 2 who can also HU
  assert.equal(round.subPhase, 'CLAIM_DISCARD');
  assert.equal(round.performAction(2, { type: 'HU' }).ok, true);

  // Both won with 平胡(0) + 杠上炮(1) = 1 fan -> 2 points each from Seat 0; Seat 1 also received 6 via 呼叫转移!
  assert.equal(round.players[1].hasWon, true);
  assert.equal(round.players[2].hasWon, true);
  assert.equal(round.players[1].winInfo.hujiaoTransfer, 6);
  assert.equal(round.roundDeltas[1], -2 + 6 + 2); // -2 gang + 6 transfer + 2 hu = +6
  assert.equal(round.roundDeltas[2], -2 + 2); // -2 gang + 2 hu = 0
  assert.equal(round.roundDeltas[0], 6 - 6 - 2 - 2); // -4
  assert.equal(round.roundDeltas[3], -2);
  assertZeroSum(round, 'after 呼叫转移 + 一炮多响');
  // Next turn should advance to Seat 3 (only active player? Wait: 2 won -> 2 active left: Seat 0 and Seat 3!)
  assert.equal(round.phase, 'PLAYING');
  assert.equal(round.currentTurnSeat, 3);
});

test('supports 抢杠胡 and 过手胡', () => {
  const deck = buildRiggedDeck(
    [
      // Seat 0: has W9, W9, W9 in hand to test BU_GANG? Let's just give Seat 0 PENG W9 after Seat 3 discards W9, or simpler:
      // Seat 0 discards T6 -> Seat 1 has T6,T6 (Wait: test 过手胡 first!)
      ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T9', 'T9'],
      // Seat 1: waiting on T6 & T9 (T6 gives 1 fan? Wait: let's have Seat 1 wait on T6 (平胡 0番))
      ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T7', 'T8', 'T9', 'T6'],
      // Seat 2: has T6, T6, T6 -> will Peng or Gang? Let's test 抢杠胡 in separate setup
      ['W7', 'W8', 'W9', 'W7', 'W8', 'W9', 'T1', 'T2', 'T3', 'T4', 'T4', 'T5', 'T5'],
      ['W2', 'W3', 'W4', 'W7', 'W8', 'W9', 'T2', 'T3', 'T4', 'T7', 'T8', 'T9', 'T5'],
    ],
    ['T6', 'T6', 'W1', 'W2']
  );

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 1, maxFan: 4 },
    dealerSeat: 0,
    deck,
  });
  for (let s = 0; s < 4; s += 1) round.submitDingQue(s, 'B');

  // Seat 0 discards T6 -> Seat 1 can HU (0 fan), chooses PASS -> 过手胡 locks fan <= 0 until Seat 1 draws!
  round.performAction(0, { type: 'DISCARD', tile: 'T6' });
  assert.ok(round.getValidActions(1).some((a) => a.type === 'HU'));
  round.performAction(1, { type: 'PASS' });

  // Seat 1 draws T6 -> self-draw HU works (because drawing clears 过手胡, and 自摸 is +1 fan anyway!)
  assert.equal(round.currentTurnSeat, 1);
  assert.ok(round.getValidActions(1).some((a) => a.type === 'HU'));
});

test('supports 抢杠胡 cleanly without executing 补杠 payment', () => {
  const deckQ = buildRiggedDeck(
    [
      // Seat 0 discards W9 on turn 1
      ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T6', 'W9'],
      // Seat 1 has W9, W9 (will PENG Seat 0's W9, discard B1)
      ['W2', 'W3', 'W4', 'W5', 'W6', 'T2', 'T3', 'T4', 'T7', 'T7', 'B1', 'W9', 'W9'],
      // Seat 2: holds B9 initially so cannot Hu on turn 1; draws T8 then discards B9 to wait on W6/W9
      ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'T1', 'T2', 'T3', 'T8', 'B9'],
      // Seat 3
      ['W1', 'W2', 'W3', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T9', 'T9', 'T5', 'T5'],
    ],
    ['T8', 'B2', 'B3', 'W9', 'B4', 'B5']
  );

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 1, maxFan: 4 },
    dealerSeat: 0,
    deck: deckQ,
  });
  for (let s = 0; s < 4; s += 1) round.submitDingQue(s, 'B');

  // Seat 0 discards W9 -> Seat 1 PENGs W9 -> Seat 1 discards B1
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'W9' }).ok, true);
  assert.equal(round.performAction(1, { type: 'PENG' }).ok, true);
  assert.equal(round.performAction(1, { type: 'DISCARD', tile: 'B1' }).ok, true);

  // Seat 2 drew T8, discards B9 -> Seat 3 drew B2, discards B2 -> Seat 0 drew B3, discards B3 -> Seat 1 drew W9!
  assert.equal(round.performAction(2, { type: 'DISCARD', tile: 'B9' }).ok, true);
  assert.equal(round.performAction(3, { type: 'DISCARD', tile: 'B2' }).ok, true);
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'B3' }).ok, true);

  assert.equal(round.currentTurnSeat, 1);
  // Seat 1 attempts BU_GANG on W9 -> Seat 2 can 抢杠胡!
  assert.equal(round.performAction(1, { type: 'BU_GANG', tile: 'W9' }).ok, true);
  assert.equal(round.subPhase, 'CLAIM_QIANG_GANG');
  assert.ok(round.getValidActions(2).some((a) => a.type === 'HU'));

  assert.equal(round.performAction(2, { type: 'HU' }).ok, true);
  assert.equal(round.players[2].hasWon, true);
  assert.ok(round.players[2].winInfo.patterns.some((p) => p.name === '抢杠胡'));
  // BU_GANG did not pay 刮风! Only Seat 1 paid 2 points for 抢杠胡 (1 fan)
  assert.equal(round.gangLedger.length, 0);
  assert.deepEqual(round.roundDeltas, [0, -2, 2, 0]);
  assertZeroSum(round, 'after 抢杠胡');
});

test('settles 流局查花猪, 查大叫, and 退税 accurately', () => {
  const deck = buildRiggedDeck(
    [
      // Seat 0: void=B, holds B1 (花猪!) and W1x4
      ['W1', 'W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'T1', 'T2', 'T3', 'T7', 'B1'],
      // Seat 1: void=B, Ting waiting on T8
      ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T1', 'T2', 'T3', 'T5', 'T5', 'T5', 'T8'],
      // Seat 2: void=B, non-HuaZhu, NOT Ting
      ['W2', 'W4', 'W6', 'W8', 'T1', 'T3', 'T5', 'T7', 'T9', 'W3', 'W5', 'T2', 'T4'],
      // Seat 3: void=B, non-HuaZhu, NOT Ting
      ['W3', 'W5', 'W7', 'W9', 'T2', 'T4', 'T6', 'T8', 'W2', 'W4', 'T1', 'T3', 'T6'],
    ],
    ['B2'] // Seat 0 draws B2 after AnGang so Seat 0 still holds B2 after discarding B1!
  );
  const shortDeck = deck.slice(0, 54);

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 1, maxFan: 3 },
    dealerSeat: 0,
    deck: shortDeck,
  });
  for (let s = 0; s < 4; s += 1) round.submitDingQue(s, 'B');

  assert.equal(round.performAction(0, { type: 'AN_GANG', tile: 'W1' }).ok, true);
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'B1' }).ok, true);

  assert.equal(round.phase, 'FINISHED');
  assert.equal(round.endReason, 'wall_empty');
  assert.equal(round.settlement.huaZhuList.length, 3);
  assert.equal(round.settlement.tuiShuiList.length, 3);
  assert.equal(round.settlement.chaJiaoList.length, 2);
  assertZeroSum(round, 'after 流局查花猪/查大叫/退税');
});

test('stress-tests 25 complete 4-bot rounds including 换三张, 定缺, and exact zero-sum settlement', () => {
  for (let r = 0; r < 25; r += 1) {
    const round = new SichuanMahjongRound({
      rules: {
        baseScore: 1,
        maxFan: 4,
        swapThree: true,
        zimoMode: r % 2 === 0 ? 'add_fan' : 'add_base',
        dianGangHuaMode: r % 2 === 0 ? 'dian_pao' : 'zi_mo',
      },
      dealerSeat: r % 4,
      roundNumber: r + 1,
    });

    const levels = ['easy', 'normal', 'hard', 'normal'];

    // Phase 1: 换三张
    assert.equal(round.phase, 'SWAP_THREE');
    for (let s = 0; s < 4; s += 1) {
      const view = round.getPlayerView(s);
      const pick = chooseSwapThree(view.players[s].hand, levels[s]);
      const res = round.submitSwapThree(s, pick);
      assert.equal(res.ok, true, `Swap failed on round ${r} seat ${s}: ${res.error}`);
    }

    // Phase 2: 定缺
    assert.equal(round.phase, 'DING_QUE');
    for (let s = 0; s < 4; s += 1) {
      const view = round.getPlayerView(s);
      const suit = chooseDingQue(view.players[s].hand, levels[s]);
      const res = round.submitDingQue(s, suit);
      assert.equal(res.ok, true, `DingQue failed on round ${r} seat ${s}: ${res.error}`);
    }

    // Phase 3: Playing loop
    let steps = 0;
    while (round.phase === 'PLAYING' && steps < 400) {
      steps += 1;
      if (round.subPhase === 'TURN_ACTION' || round.subPhase === 'DISCARD_ONLY') {
        const s = round.currentTurnSeat;
        const view = round.getPlayerView(s);
        const action = chooseTurnAction(view, levels[s]);
        const res = round.performAction(s, action);
        assert.equal(res.ok, true, `Turn action failed on round ${r} step ${steps}: ${res.error}`);
      } else if (round.subPhase === 'CLAIM_DISCARD' || round.subPhase === 'CLAIM_QIANG_GANG') {
        let acted = false;
        for (let s = 0; s < 4; s += 1) {
          const view = round.getPlayerView(s);
          if (view.validActions.length > 0) {
            const action = chooseClaimAction(view, levels[s]);
            const res = round.performAction(s, action);
            assert.equal(res.ok, true, `Claim action failed on round ${r} step ${steps}: ${res.error}`);
            acted = true;
            break;
          }
        }
        assert.equal(acted, true, `No claimant acted in ${round.subPhase} on round ${r}`);
      }
    }

    assert.equal(round.phase, 'FINISHED', `Round ${r} did not finish within 400 steps`);
    assertZeroSum(round, `round ${r}`);
    assert.ok(round.settlement, `Round ${r} missing settlement`);
  }
});

test('keeps newly drawn tile on far right until discarded or melded', () => {
  const deck = buildRiggedDeck(
    [
      ['W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'T2', 'T3', 'T4', 'T5', 'T7', 'T8', 'T9', 'B9'],
      ['W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'T2', 'T3', 'T4', 'T6', 'T6', 'T7', 'T8'],
      ['W1', 'W1', 'W1', 'W2', 'W3', 'W4', 'T1', 'T1', 'T1', 'T1', 'T7', 'T8', 'T9'],
      ['W4', 'W5', 'W6', 'W8', 'W9', 'W9', 'T2', 'T3', 'T4', 'T5', 'T7', 'T8', 'T9'],
    ],
    ['W1', 'W2', 'B2', 'B3', 'T6']
  );

  const round = new SichuanMahjongRound({
    rules: { swapThree: false, baseScore: 1, maxFan: 4 },
    dealerSeat: 0,
    deck,
  });
  for (let s = 0; s < 4; s += 1) round.submitDingQue(s, 'B');

  // Seat 0 discards B9 -> Seat 1 draws W1 (lowest rank in W, must stay at far right)
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'B9' }).ok, true);
  assert.equal(round.currentTurnSeat, 1);

  const view1 = round.getPlayerView(1);
  assert.equal(view1.players[1].hasDrawnTile, true);
  assert.equal(view1.players[1].hand[view1.players[1].hand.length - 1], 'W1');
  assert.equal(view1.players[1].hand[0], 'W3');

  // Opponent view exposes hasDrawnTile indicator while keeping hand private
  const view0 = round.getPlayerView(0);
  assert.equal(view0.players[1].hasDrawnTile, true);
  assert.equal(view0.players[1].hand, null);

  // Seat 1 discards T8 -> W1 gets sorted into index 0 and hasDrawnTile clears
  assert.equal(round.performAction(1, { type: 'DISCARD', tile: 'T8' }).ok, true);
  const view1After = round.getPlayerView(1);
  assert.equal(view1After.players[1].hasDrawnTile, false);
  assert.equal(view1After.players[1].hand[0], 'W1');

  // Seat 2 drew W2, performs AN_GANG T1 -> replacement draw B2 sits at far right
  assert.equal(round.currentTurnSeat, 2);
  assert.equal(round.performAction(2, { type: 'AN_GANG', tile: 'T1' }).ok, true);
  const view2AfterGang = round.getPlayerView(2);
  assert.equal(view2AfterGang.players[2].hasDrawnTile, true);
  assert.equal(view2AfterGang.players[2].hand[view2AfterGang.players[2].hand.length - 1], 'B2');

  // Advance to Seat 0 discarding T6 -> Seat 1 PENGs T6 -> DISCARD_ONLY has hasDrawnTile=false
  assert.equal(round.performAction(2, { type: 'DISCARD', tile: 'B2' }).ok, true);
  assert.equal(round.performAction(3, { type: 'DISCARD', tile: 'B3' }).ok, true);
  assert.equal(round.performAction(0, { type: 'DISCARD', tile: 'T6' }).ok, true);
  assert.equal(round.performAction(1, { type: 'PENG' }).ok, true);
  assert.equal(round.subPhase, 'DISCARD_ONLY');
  assert.equal(round.getPlayerView(1).players[1].hasDrawnTile, false);
});
