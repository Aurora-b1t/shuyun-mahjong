import {
  RANK_ORDER_ACE_HIGH,
  aceHighRankName,
  cardSuit,
  cardValue,
  sortCards,
} from '../../cards.js';

/**
 * 德州扑克 5~7 张牌精准牌力评估器。
 *
 * 牌型等级（category 0~9，越大越强）：
 *   9: 皇家同花顺 (ROYAL_FLUSH)
 *   8: 同花顺     (STRAIGHT_FLUSH)
 *   7: 四条       (FOUR_OF_A_KIND)
 *   6: 葫芦       (FULL_HOUSE)
 *   5: 同花       (FLUSH)
 *   4: 顺子       (STRAIGHT)
 *   3: 三条       (THREE_OF_A_KIND)
 *   2: 两对       (TWO_PAIR)
 *   1: 一对       (ONE_PAIR)
 *   0: 高牌       (HIGH_CARD)
 */

export const HAND_CATEGORY = Object.freeze({
  HIGH_CARD: 0,
  ONE_PAIR: 1,
  TWO_PAIR: 2,
  THREE_OF_A_KIND: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  FOUR_OF_A_KIND: 7,
  STRAIGHT_FLUSH: 8,
  ROYAL_FLUSH: 9,
});

export const HAND_CATEGORY_NAMES = Object.freeze({
  0: '高牌',
  1: '一对',
  2: '两对',
  3: '三条',
  4: '顺子',
  5: '同花',
  6: '葫芦',
  7: '四条',
  8: '同花顺',
  9: '皇家同花顺',
});

export const HAND_CATEGORY_TYPES = Object.freeze({
  0: 'HIGH_CARD',
  1: 'ONE_PAIR',
  2: 'TWO_PAIR',
  3: 'THREE_OF_A_KIND',
  4: 'STRAIGHT',
  5: 'FLUSH',
  6: 'FULL_HOUSE',
  7: 'FOUR_OF_A_KIND',
  8: 'STRAIGHT_FLUSH',
  9: 'ROYAL_FLUSH',
});

/** 比较两个评估结果：>0 表示 a 更大，0 表示平局，<0 表示 b 更大 */
export function compareEvaluated(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  if (a.category !== b.category) return a.category - b.category;
  const len = Math.max(a.tiebreakers.length, b.tiebreakers.length);
  for (let i = 0; i < len; i += 1) {
    const va = a.tiebreakers[i] ?? 0;
    const vb = b.tiebreakers[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

/** 评估恰好 5 张牌的精确牌力 */
export function evaluateFiveCards(cards) {
  const parsed = cards.map((code) => ({
    code,
    suit: cardSuit(code),
    val: cardValue(code, RANK_ORDER_ACE_HIGH),
  }));
  parsed.sort((a, b) => b.val - a.val);

  const vals = parsed.map((c) => c.val);
  const isFlush = parsed.every((c) => c.suit === parsed[0].suit);

  // 统计各点数频次
  const counts = new Map();
  for (const v of vals) {
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const groups = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return b[0] - a[0];
  });

  // 顺子判定（含 A-2-3-4-5 最小顺子）
  let straightHigh = 0;
  if (groups.length === 5) {
    if (vals[0] - vals[4] === 4) {
      straightHigh = vals[0];
    } else if (vals[0] === 14 && vals[1] === 5 && vals[2] === 4 && vals[3] === 3 && vals[4] === 2) {
      straightHigh = 5;
    }
  }

  let category;
  let tiebreakers;

  if (isFlush && straightHigh > 0) {
    category = straightHigh === 14 ? HAND_CATEGORY.ROYAL_FLUSH : HAND_CATEGORY.STRAIGHT_FLUSH;
    tiebreakers = [straightHigh];
  } else if (groups[0][1] === 4) {
    category = HAND_CATEGORY.FOUR_OF_A_KIND;
    tiebreakers = [groups[0][0], groups[1][0]];
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = HAND_CATEGORY.FULL_HOUSE;
    tiebreakers = [groups[0][0], groups[1][0]];
  } else if (isFlush) {
    category = HAND_CATEGORY.FLUSH;
    tiebreakers = vals;
  } else if (straightHigh > 0) {
    category = HAND_CATEGORY.STRAIGHT;
    tiebreakers = [straightHigh];
  } else if (groups[0][1] === 3) {
    category = HAND_CATEGORY.THREE_OF_A_KIND;
    tiebreakers = [groups[0][0], groups[1][0], groups[2][0]];
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = HAND_CATEGORY.TWO_PAIR;
    tiebreakers = [groups[0][0], groups[1][0], groups[2][0]];
  } else if (groups[0][1] === 2) {
    category = HAND_CATEGORY.ONE_PAIR;
    tiebreakers = [groups[0][0], groups[1][0], groups[2][0], groups[3][0]];
  } else {
    category = HAND_CATEGORY.HIGH_CARD;
    tiebreakers = vals;
  }

  // 按牌型主次顺序排列最佳 5 张（便于前端高亮展示）
  let orderedFive;
  if (straightHigh === 5) {
    orderedFive = [...parsed.filter((c) => c.val !== 14), ...parsed.filter((c) => c.val === 14)].map((c) => c.code);
  } else {
    const groupOrder = new Map(groups.map(([val], idx) => [val, idx]));
    orderedFive = [...parsed]
      .sort((a, b) => {
        const ga = groupOrder.get(a.val);
        const gb = groupOrder.get(b.val);
        if (ga !== gb) return ga - gb;
        return b.val - a.val;
      })
      .map((c) => c.code);
  }

  const result = {
    category,
    type: HAND_CATEGORY_TYPES[category],
    name: HAND_CATEGORY_NAMES[category],
    tiebreakers,
    bestFive: orderedFive,
  };
  result.description = describeEvaluatedHand(result);
  return result;
}

/** 从 5~7 张牌（或更多）中找出最强 5 张组合 */
export function evaluateBestHand(cards) {
  if (!Array.isArray(cards) || cards.length < 5) return null;
  if (cards.length === 5) return evaluateFiveCards(cards);

  const n = cards.length;
  let best = null;
  for (let i = 0; i < n - 4; i += 1) {
    for (let j = i + 1; j < n - 3; j += 1) {
      for (let k = j + 1; k < n - 2; k += 1) {
        for (let l = k + 1; l < n - 1; l += 1) {
          for (let m = l + 1; m < n; m += 1) {
            const ev = evaluateFiveCards([cards[i], cards[j], cards[k], cards[l], cards[m]]);
            if (!best || compareEvaluated(ev, best) > 0) {
              best = ev;
            }
          }
        }
      }
    }
  }
  return best;
}

/** 翻牌前 2 张底牌提示描述 */
export function describeHoleCards(holeCards) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) return '';
  const sorted = sortCards(holeCards, { rankOrder: RANK_ORDER_ACE_HIGH, descending: true });
  const v1 = cardValue(sorted[0], RANK_ORDER_ACE_HIGH);
  const v2 = cardValue(sorted[1], RANK_ORDER_ACE_HIGH);
  const r1 = aceHighRankName(v1);
  const r2 = aceHighRankName(v2);
  if (v1 === v2) return `口袋对子（${r1}${r1}）`;
  const suited = cardSuit(sorted[0]) === cardSuit(sorted[1]);
  const gap = v1 - v2;
  if (suited && (gap === 1 || (v1 === 14 && v2 === 2))) return `同花连张（${r1}${r2}s）`;
  if (suited) return `同花底牌（${r1}${r2}s）`;
  if (gap === 1 || (v1 === 14 && v2 === 2)) return `连张底牌（${r1}${r2}o）`;
  return `高牌底牌（${r1}${r2}o）`;
}

/** 评估底牌+公共牌：不足 5 张时返回翻牌前起手牌分类，否则返回最强 5 张牌型 */
export function evaluateHoleOrBestHand(holeCards, communityCards = []) {
  if (
    Array.isArray(holeCards) &&
    Array.isArray(communityCards) &&
    holeCards.length + communityCards.length >= 5
  ) {
    return evaluateBestHand([...holeCards, ...communityCards]);
  }
  if (Array.isArray(holeCards) && holeCards.length >= 2) {
    const sorted = sortCards(holeCards, { rankOrder: RANK_ORDER_ACE_HIGH, descending: true });
    const v1 = cardValue(sorted[0], RANK_ORDER_ACE_HIGH);
    const v2 = cardValue(sorted[1], RANK_ORDER_ACE_HIGH);
    const suited = cardSuit(sorted[0]) === cardSuit(sorted[1]);
    const gap = v1 - v2;
    const isConnected = gap === 1 || (v1 === 14 && v2 === 2);
    const name =
      v1 === v2
        ? '口袋对子'
        : suited && isConnected
          ? '同花连张'
          : suited
            ? '同花底牌'
            : isConnected
              ? '连张底牌'
              : '高牌底牌';
    return {
      category: v1 === v2 ? HAND_CATEGORY.ONE_PAIR : HAND_CATEGORY.HIGH_CARD,
      type: 'PREFLOP_HOLE',
      name,
      tiebreakers: [v1, v2],
      bestFive: sorted,
      description: describeHoleCards(sorted),
      isPreflop: true,
    };
  }
  return null;
}

export function describeEvaluatedHand(ev) {
  if (!ev) return '';
  const tb = ev.tiebreakers || [];
  const rn = (v) => aceHighRankName(v);
  switch (ev.category) {
    case HAND_CATEGORY.ROYAL_FLUSH:
      return '皇家同花顺！';
    case HAND_CATEGORY.STRAIGHT_FLUSH:
      return `同花顺（${rn(tb[0])}高）`;
    case HAND_CATEGORY.FOUR_OF_A_KIND:
      return `四条（${rn(tb[0])}）`;
    case HAND_CATEGORY.FULL_HOUSE:
      return `葫芦（${rn(tb[0])}带${rn(tb[1])}）`;
    case HAND_CATEGORY.FLUSH:
      return `同花（${rn(tb[0])}高）`;
    case HAND_CATEGORY.STRAIGHT:
      return `顺子（${rn(tb[0])}高）`;
    case HAND_CATEGORY.THREE_OF_A_KIND:
      return `三条（${rn(tb[0])}）`;
    case HAND_CATEGORY.TWO_PAIR:
      return `两对（${rn(tb[0])}与${rn(tb[1])}）`;
    case HAND_CATEGORY.ONE_PAIR:
      return `一对（${rn(tb[0])}）`;
    case HAND_CATEGORY.HIGH_CARD:
      return `高牌（${rn(tb[0])}）`;
    default:
      return ev.name || '';
  }
}
