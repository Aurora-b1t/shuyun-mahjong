import { RANK_ORDER_ACE_HIGH, cardSuit, cardValue } from '../../cards.js';
import { HAND_CATEGORY, evaluateBestHand } from './evaluator.js';

/**
 * 无限注德州扑克智能人机决策（萌新 / 老手 / 雀神）。
 *
 * 结合翻前起手牌评分（类 Chen Formula）、翻后成牌强度 + 同花/顺子听牌潜力、
 * 底池赔率（Pot Odds）以及难度档位进行过牌、跟注、价值加注、适度诈唬与弃牌决策。
 */

function evaluatePreflopScore(holeCards) {
  const v1 = cardValue(holeCards[0], RANK_ORDER_ACE_HIGH);
  const v2 = cardValue(holeCards[1], RANK_ORDER_ACE_HIGH);
  const high = Math.max(v1, v2);
  const low = Math.min(v1, v2);
  const suited = cardSuit(holeCards[0]) === cardSuit(holeCards[1]);

  // 标准化到 0.0 ~ 1.0 强度区间
  if (high === low) {
    // AA=0.98, KK=0.94, QQ=0.89, JJ=0.84, 10-10=0.79 ... 22=0.55
    return Math.min(0.99, 0.49 + (high - 2) * 0.041);
  }

  let score = 0.16 + (high - 2) * 0.032 + (low - 2) * 0.018;
  if (suited) score += 0.075;
  const gap = high - low;
  if (gap === 1) score += 0.045;
  else if (gap === 2) score += 0.02;
  else if (gap >= 4) score -= 0.04;
  if (high === 14 && low >= 10) score += 0.08;
  return Math.max(0.08, Math.min(0.92, score));
}

function estimateDrawBonus(allCards) {
  if (allCards.length >= 7) return 0; // 河牌已无听牌
  let bonus = 0;

  // 同花听牌（4 张同花）
  const suitCounts = new Map();
  for (const c of allCards) {
    const s = cardSuit(c);
    suitCounts.set(s, (suitCounts.get(s) || 0) + 1);
  }
  for (const cnt of suitCounts.values()) {
    if (cnt === 4) {
      bonus += allCards.length === 5 ? 0.16 : 0.09;
      break;
    }
  }

  // 两头顺听牌（4 张连续点数）
  const uniq = [...new Set(allCards.map((c) => cardValue(c, RANK_ORDER_ACE_HIGH)))].sort((a, b) => a - b);
  if (uniq.includes(14)) uniq.unshift(1);
  for (let i = 0; i <= uniq.length - 4; i += 1) {
    if (uniq[i + 3] - uniq[i] === 3) {
      bonus += allCards.length === 5 ? 0.12 : 0.07;
      break;
    }
  }
  return Math.min(0.24, bonus);
}

function evaluatePostflopStrength(holeCards, communityCards) {
  const all = [...holeCards, ...communityCards];
  const ev = evaluateBestHand(all);
  if (!ev) return 0.3;

  // 检测是否仅仅用到公共牌对子（踢脚弱）
  const boardEval = communityCards.length >= 5 ? evaluateBestHand(communityCards) : null;
  let base;
  switch (ev.category) {
    case HAND_CATEGORY.ROYAL_FLUSH:
      base = 1.0;
      break;
    case HAND_CATEGORY.STRAIGHT_FLUSH:
      base = 0.99;
      break;
    case HAND_CATEGORY.FOUR_OF_A_KIND:
      base = 0.97;
      break;
    case HAND_CATEGORY.FULL_HOUSE:
      base = 0.93;
      break;
    case HAND_CATEGORY.FLUSH:
      base = 0.85 + ((ev.tiebreakers[0] || 10) - 7) * 0.008;
      break;
    case HAND_CATEGORY.STRAIGHT:
      base = 0.8 + ((ev.tiebreakers[0] || 9) - 5) * 0.008;
      break;
    case HAND_CATEGORY.THREE_OF_A_KIND:
      base = 0.74 + ((ev.tiebreakers[0] || 8) - 2) * 0.007;
      break;
    case HAND_CATEGORY.TWO_PAIR:
      base = 0.64 + ((ev.tiebreakers[0] || 8) - 2) * 0.008;
      break;
    case HAND_CATEGORY.ONE_PAIR: {
      const pairRank = ev.tiebreakers[0] || 7;
      const maxBoard = Math.max(...communityCards.map((c) => cardValue(c, RANK_ORDER_ACE_HIGH)));
      // 顶对/超对强，底对偏弱
      base = pairRank >= maxBoard ? 0.56 : 0.41 + (pairRank / 14) * 0.08;
      break;
    }
    default: {
      const high = ev.tiebreakers[0] || 7;
      base = 0.14 + (high / 14) * 0.14;
      break;
    }
  }

  // 如果 5 张公共牌本身就已经构成了同样牌型（纯拼踢脚），强度打折
  if (boardEval && boardEval.category === ev.category && ev.category <= HAND_CATEGORY.TWO_PAIR) {
    base *= 0.72;
  }

  return Math.max(0.05, Math.min(0.99, base + estimateDrawBonus(all)));
}

function clampRaise(target, ctx) {
  const snapped = Math.max(ctx.minRaiseTo, Math.min(ctx.maxRaiseTo, Math.round(target)));
  // 取整到小盲或大盲粒度，下注更自然
  const unit = Math.max(1, Math.floor(ctx.bigBlind / 2));
  const rounded = Math.round(snapped / unit) * unit;
  return Math.max(ctx.minRaiseTo, Math.min(ctx.maxRaiseTo, rounded));
}

export function chooseAction(round, seat, level = 'normal') {
  const p = round.players[seat];
  const ctx = round.getBettingContextForSeat(seat);
  if (!p || !ctx) return { type: 'FOLD' };

  const rawStrength =
    round.communityCards.length >= 3
      ? evaluatePostflopStrength(p.hand, round.communityCards)
      : evaluatePreflopScore(p.hand);

  const noiseScale = level === 'easy' ? 0.22 : level === 'normal' ? 0.1 : 0.05;
  const strength = Math.max(0.02, Math.min(0.99, rawStrength + (Math.random() - 0.5) * noiseScale));

  const potAfterCall = Math.max(1, ctx.pot + ctx.callAmount);
  const potOdds = ctx.callAmount / potAfterCall;
  const pressureRatio = ctx.callAmount / Math.max(1, ctx.stack);

  // 1. 可以免费过牌（toCall === 0）
  if (ctx.canCheck) {
    if (ctx.canRaise) {
      // 强牌价值下注
      if (strength >= 0.78) {
        const betSize = ctx.currentBet + Math.max(ctx.bigBlind * 2, Math.round(ctx.pot * (0.55 + Math.random() * 0.35)));
        if (strength >= 0.93 && ctx.pot >= ctx.stack * 0.65) {
          return { type: 'ALL_IN' };
        }
        return { type: 'RAISE', amount: clampRaise(betSize, ctx) };
      }
      if (strength >= 0.62 && Math.random() < (level === 'hard' ? 0.68 : 0.5)) {
        const betSize = ctx.currentBet + Math.max(ctx.bigBlind, Math.round(ctx.pot * 0.5));
        return { type: 'RAISE', amount: clampRaise(betSize, ctx) };
      }
      // 雀神偶尔用低胜率牌半诈唬/偷池
      if (level === 'hard' && strength < 0.35 && Math.random() < 0.14) {
        const bluffSize = ctx.currentBet + Math.max(ctx.bigBlind * 2, Math.round(ctx.pot * 0.55));
        return { type: 'RAISE', amount: clampRaise(bluffSize, ctx) };
      }
    }
    return { type: 'CHECK' };
  }

  // 2. 面对下注（toCall > 0）
  // 超强牌果断再加注或全下
  if (ctx.canRaise && strength >= 0.84) {
    if (strength >= 0.92 && (ctx.pot >= ctx.stack * 0.55 || Math.random() < 0.35)) {
      return { type: 'ALL_IN' };
    }
    if (Math.random() < (level === 'easy' ? 0.45 : 0.72)) {
      const raiseTo = ctx.currentBet + Math.max(ctx.bigBlind * 2, Math.round(ctx.pot * 0.75));
      return { type: 'RAISE', amount: clampRaise(raiseTo, ctx) };
    }
    return { type: 'CALL' };
  }

  // 中等偏强牌：结合底池赔率决定跟注或小加注
  const callThreshold =
    level === 'easy'
      ? potOdds * 0.85 + 0.08
      : level === 'normal'
        ? potOdds * 1.1 + 0.12
        : potOdds * 1.2 + 0.14;

  // 面对巨额 All-in 压力时更谨慎
  const riskPenalty = pressureRatio > 0.5 ? 0.12 : pressureRatio > 0.25 ? 0.05 : 0;

  if (strength >= callThreshold + riskPenalty) {
    if (ctx.canRaise && strength >= 0.72 && Math.random() < 0.28) {
      const raiseTo = ctx.currentBet + Math.max(ctx.bigBlind * 2, Math.round(ctx.pot * 0.55));
      return { type: 'RAISE', amount: clampRaise(raiseTo, ctx) };
    }
    return { type: 'CALL' };
  }

  // 极便宜的补盲/跟注（<= 1BB 且手牌不太烂）倾向跟看翻牌
  if (round.phase === 'PREFLOP' && ctx.callAmount <= ctx.bigBlind && strength >= 0.32) {
    return { type: 'CALL' };
  }

  return { type: 'FOLD' };
}

export function runAutoStep(round, targetSeats, levelOf) {
  if (!round || round.phase === 'FINISHED') return false;
  const seat = round.currentTurnSeat;
  if (seat === null || !targetSeats.includes(seat)) return false;

  const action = chooseAction(round, seat, levelOf(seat));
  const res = round.performAction(seat, action);
  if (res.ok) return true;

  // 安全兜底：能过牌则过牌，否则跟注或弃牌
  const ctx = round.getBettingContextForSeat(seat);
  const fallback = ctx?.canCheck ? { type: 'CHECK' } : { type: 'FOLD' };
  return Boolean(round.performAction(seat, fallback).ok);
}
