import {
  RANK_ORDER_DOUDIZHU,
  cardValue,
  isValidCard,
  rankDisplayName,
  sortCards,
} from '../../cards.js';

/**
 * 经典斗地主牌型识别、大小比较与提示/合法出牌生成器。
 *
 * 点数权重（RANK_ORDER_DOUDIZHU）：
 *   3..10 -> 3..10, J=11, Q=12, K=13, A=14, 2=15, 小王(BJ)=16, 大王(RJ)=17
 * 顺子 / 连对 / 飞机主体最高只能到 A（14），不含 2 和大小王。
 */

export const STRAIGHT_MAX_RANK = 14; // A
export const RANK_TWO = 15;
export const RANK_BJ = 16;
export const RANK_RJ = 17;

export const PATTERN_NAMES = Object.freeze({
  SINGLE: '单张',
  PAIR: '对子',
  TRIPLE: '三张',
  TRIPLE_SINGLE: '三带一',
  TRIPLE_PAIR: '三带二',
  STRAIGHT: '顺子',
  PAIR_STRAIGHT: '连对',
  AIRPLANE: '飞机',
  AIRPLANE_SINGLES: '飞机带单',
  AIRPLANE_PAIRS: '飞机带对',
  FOUR_TWO_SINGLES: '四带二',
  FOUR_TWO_PAIRS: '四带两对',
  BOMB: '炸弹',
  ROCKET: '王炸',
});

/** 自由领出时若同一组牌有多种合法解释，按此优先级选最自然的主牌型 */
const CANONICAL_PRIORITY = Object.freeze({
  ROCKET: 100,
  BOMB: 95,
  AIRPLANE: 90,
  AIRPLANE_PAIRS: 85,
  AIRPLANE_SINGLES: 80,
  PAIR_STRAIGHT: 75,
  STRAIGHT: 70,
  FOUR_TWO_PAIRS: 65,
  FOUR_TWO_SINGLES: 60,
  TRIPLE_PAIR: 55,
  TRIPLE_SINGLE: 50,
  TRIPLE: 45,
  PAIR: 40,
  SINGLE: 35,
});

function buildRankCounts(cards) {
  const counts = new Map();
  for (const c of cards) {
    const v = cardValue(c, RANK_ORDER_DOUDIZHU);
    if (!v) return null;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return counts;
}

function isConsecutive(sortedRanks) {
  for (let i = 1; i < sortedRanks.length; i += 1) {
    if (sortedRanks[i] !== sortedRanks[i - 1] + 1) return false;
  }
  return true;
}

/**
 * 枚举一组牌所有合法的斗地主牌型解释（解决如 333444555666 既可作 4 联飞机也可作 3 联飞机带单的歧义）。
 * @param {string[]} cards
 * @param {{ allowFourWithTwo?: 'both'|'singles_only'|'none' }} [rules]
 * @returns {Array<{ type: string, name: string, mainRank: number, highRank: number, length: number, chainLen?: number }>}
 */
export function matchPatterns(cards, rules = {}) {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  const seen = new Set();
  for (const c of cards) {
    if (!isValidCard(c) || seen.has(c)) return [];
    seen.add(c);
  }

  const counts = buildRankCounts(cards);
  if (!counts) return [];

  const n = cards.length;
  const ranks = [...counts.keys()].sort((a, b) => a - b);
  const allowFour = rules.allowFourWithTwo ?? 'both';
  const results = [];

  const push = (type, mainRank, extra = {}) => {
    results.push({
      type,
      name: PATTERN_NAMES[type] || type,
      mainRank,
      highRank: extra.highRank ?? mainRank,
      length: n,
      ...(extra.chainLen ? { chainLen: extra.chainLen } : {}),
    });
  };

  if (n === 1) {
    push('SINGLE', ranks[0]);
    return results;
  }

  if (n === 2) {
    if (counts.has(RANK_BJ) && counts.has(RANK_RJ)) {
      push('ROCKET', RANK_RJ);
    } else if (ranks.length === 1) {
      push('PAIR', ranks[0]);
    }
    return results;
  }

  if (n === 3) {
    if (ranks.length === 1) {
      push('TRIPLE', ranks[0]);
    }
    return results;
  }

  if (n === 4) {
    if (ranks.length === 1) {
      push('BOMB', ranks[0]);
    } else if (ranks.length === 2) {
      const tripleRank = ranks.find((r) => counts.get(r) === 3);
      if (tripleRank !== undefined) {
        push('TRIPLE_SINGLE', tripleRank);
      }
    }
    return results;
  }

  if (n === 5) {
    if (ranks.length === 2) {
      const tripleRank = ranks.find((r) => counts.get(r) === 3);
      const pairRank = ranks.find((r) => counts.get(r) === 2);
      if (tripleRank !== undefined && pairRank !== undefined) {
        push('TRIPLE_PAIR', tripleRank);
      }
    }
  }

  // 顺子：5~12 张连续单牌，最高到 A
  if (n >= 5 && n <= 12 && ranks.length === n && ranks[n - 1] <= STRAIGHT_MAX_RANK && isConsecutive(ranks)) {
    push('STRAIGHT', ranks[0], { highRank: ranks[n - 1], chainLen: n });
  }

  // 连对：至少 3 对连续对子，最高到 A
  if (n >= 6 && n % 2 === 0) {
    const k = n / 2;
    if (
      k >= 3 &&
      ranks.length === k &&
      ranks[k - 1] <= STRAIGHT_MAX_RANK &&
      isConsecutive(ranks) &&
      ranks.every((r) => counts.get(r) === 2)
    ) {
      push('PAIR_STRAIGHT', ranks[0], { highRank: ranks[k - 1], chainLen: k });
    }
  }

  // 四带二（两单）：6 张
  if (n === 6 && allowFour !== 'none') {
    const quadRank = ranks.find((r) => counts.get(r) === 4);
    if (quadRank !== undefined) {
      push('FOUR_TWO_SINGLES', quadRank);
    }
  }

  // 四带两对：8 张
  if (n === 8 && allowFour === 'both') {
    for (const q of ranks) {
      if (counts.get(q) !== 4) continue;
      let validPairs = true;
      let pairCount = 0;
      for (const [r, cnt] of counts.entries()) {
        if (r === q) continue;
        if (cnt % 2 !== 0) {
          validPairs = false;
          break;
        }
        pairCount += cnt / 2;
      }
      if (validPairs && pairCount === 2) {
        push('FOUR_TWO_PAIRS', q);
      }
    }
  }

  // 纯飞机（不带翅膀）：至少 2 个连续三张，最高到 A
  if (n >= 6 && n % 3 === 0) {
    const k = n / 3;
    if (
      k >= 2 &&
      ranks.length === k &&
      ranks[k - 1] <= STRAIGHT_MAX_RANK &&
      isConsecutive(ranks) &&
      ranks.every((r) => counts.get(r) === 3)
    ) {
      push('AIRPLANE', ranks[0], { highRank: ranks[k - 1], chainLen: k });
    }
  }

  // 飞机带单翅膀：k 个连续三张（k>=2，<=A） + k 张任意单牌
  if (n >= 8 && n % 4 === 0) {
    const k = n / 4;
    if (k >= 2) {
      const tripleEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && counts.get(r) >= 3);
      for (let i = 0; i <= tripleEligible.length - k; i += 1) {
        const slice = tripleEligible.slice(i, i + k);
        if (isConsecutive(slice)) {
          push('AIRPLANE_SINGLES', slice[0], { highRank: slice[k - 1], chainLen: k });
        }
      }
    }
  }

  // 飞机带对翅膀：k 个连续三张（k>=2，<=A） + k 个对子
  if (n >= 10 && n % 5 === 0) {
    const k = n / 5;
    if (k >= 2) {
      const tripleEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && counts.get(r) >= 3);
      for (let i = 0; i <= tripleEligible.length - k; i += 1) {
        const slice = tripleEligible.slice(i, i + k);
        if (!isConsecutive(slice)) continue;
        const sliceSet = new Set(slice);
        let ok = true;
        let pairs = 0;
        for (const [r, cnt] of counts.entries()) {
          const rem = sliceSet.has(r) ? cnt - 3 : cnt;
          if (rem === 0) continue;
          if (rem % 2 !== 0) {
            ok = false;
            break;
          }
          pairs += rem / 2;
        }
        if (ok && pairs === k) {
          push('AIRPLANE_PAIRS', slice[0], { highRank: slice[k - 1], chainLen: k });
        }
      }
    }
  }

  // 按主牌型优先级与主点数降序排列
  results.sort((a, b) => {
    const pa = CANONICAL_PRIORITY[a.type] || 0;
    const pb = CANONICAL_PRIORITY[b.type] || 0;
    if (pa !== pb) return pb - pa;
    return b.mainRank - a.mainRank;
  });

  return results;
}

/** 判断牌型 candidate 能否压过 target（target 为 null 表示自由领出） */
export function canBeat(candidate, target) {
  if (!candidate) return false;
  if (!target) return true;
  if (candidate.type === 'ROCKET') return true;
  if (target.type === 'ROCKET') return false;
  if (candidate.type === 'BOMB') {
    if (target.type !== 'BOMB') return true;
    return candidate.mainRank > target.mainRank;
  }
  if (target.type === 'BOMB') return false;
  return (
    candidate.type === target.type &&
    candidate.length === target.length &&
    (candidate.chainLen || 0) === (target.chainLen || 0) &&
    candidate.mainRank > target.mainRank
  );
}

/**
 * 识别一组牌的最佳合法牌型；若传入 target，优先返回能压过 target 的合法解释。
 * @param {string[]} cards
 * @param {Object} [rules]
 * @param {Object|null} [target]
 */
export function classifyHand(cards, rules = {}, target = null) {
  const candidates = matchPatterns(cards, rules);
  if (candidates.length === 0) return null;
  if (!target) return candidates[0];
  return candidates.find((p) => canBeat(p, target)) || null;
}

/** 生成用于界面提示或语音播报的简明中文牌型描述 */
export function describePattern(pattern) {
  if (!pattern) return '';
  const main = rankDisplayName(pattern.mainRank);
  const high = rankDisplayName(pattern.highRank ?? pattern.mainRank);
  switch (pattern.type) {
    case 'SINGLE':
      return main;
    case 'PAIR':
      return `对${main}`;
    case 'TRIPLE':
      return `三个${main}`;
    case 'TRIPLE_SINGLE':
      return `三带一（${main}）`;
    case 'TRIPLE_PAIR':
      return `三带二（${main}）`;
    case 'STRAIGHT':
      return `顺子（${main}~${high}）`;
    case 'PAIR_STRAIGHT':
      return `连对（${main}~${high}）`;
    case 'AIRPLANE':
      return `飞机（${main}~${high}）`;
    case 'AIRPLANE_SINGLES':
      return `飞机带单（${main}~${high}）`;
    case 'AIRPLANE_PAIRS':
      return `飞机带对（${main}~${high}）`;
    case 'FOUR_TWO_SINGLES':
      return `四带二（${main}）`;
    case 'FOUR_TWO_PAIRS':
      return `四带两对（${main}）`;
    case 'BOMB':
      return `炸弹（${main}）`;
    case 'ROCKET':
      return '王炸';
    default:
      return pattern.name || pattern.type;
  }
}

/** 按点数分组手牌（点数升序），便于枚举合法压牌组合 */
export function groupHandByRank(hand) {
  const byRank = new Map();
  for (const c of sortCards(hand, { descending: false })) {
    const v = cardValue(c, RANK_ORDER_DOUDIZHU);
    if (!v) continue;
    if (!byRank.has(v)) byRank.set(v, []);
    byRank.get(v).push(c);
  }
  return byRank;
}

/** 从剩余手牌中挑选 k 张最便宜的单牌翅膀（优先不拆对/三/炸弹） */
function pickCheapestSingleWings(byRank, excludeSet, countNeeded) {
  const pool = [];
  // 按牌张数 1 -> 2 -> 3 -> 4，点数从小到大，尽量避免拆王/炸弹
  for (const preferredSize of [1, 2, 3, 4]) {
    for (const [r, cards] of byRank.entries()) {
      if (excludeSet.has(r)) continue;
      if (cards.length !== preferredSize) continue;
      for (const c of cards) {
        pool.push({ r, c, preferredSize });
      }
    }
  }
  if (pool.length < countNeeded) return null;
  // 若可选单牌里同时避开大小王，尽量往后放
  const nonJokers = pool.filter((x) => x.r < RANK_BJ);
  const jokers = pool.filter((x) => x.r >= RANK_BJ);
  const ordered = [...nonJokers, ...jokers];
  return ordered.slice(0, countNeeded).map((x) => x.c);
}

/** 从剩余手牌中挑选 k 个最便宜的对子翅膀（优先纯对子，其次拆三张，不拆炸弹） */
function pickCheapestPairWings(byRank, excludeSet, pairsNeeded) {
  const chosen = [];
  for (const preferredSize of [2, 3, 4]) {
    for (const [r, cards] of byRank.entries()) {
      if (excludeSet.has(r) || r >= RANK_BJ) continue;
      if (cards.length !== preferredSize) continue;
      const takePairs = Math.min(Math.floor(cards.length / 2), pairsNeeded - chosen.length);
      for (let i = 0; i < takePairs; i += 1) {
        chosen.push(cards.slice(i * 2, i * 2 + 2));
        if (chosen.length === pairsNeeded) break;
      }
      if (chosen.length === pairsNeeded) break;
    }
    if (chosen.length === pairsNeeded) break;
  }
  if (chosen.length < pairsNeeded) return null;
  return chosen.flat();
}

/**
 * 找出手牌中所有能压过 target 的代表性合法出牌（按非炸弹从小到大 -> 炸弹从小到大 -> 王炸排序）。
 * 用于玩家「提示」按钮与人机出牌决策。
 *
 * @param {string[]} hand
 * @param {Object|null} target
 * @param {Object} [rules]
 * @returns {Array<{ cards: string[], pattern: Object }>}
 */
export function findBeatingMoves(hand, target, rules = {}) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  if (!target) return findLeadSuggestions(hand, rules);
  if (target.type === 'ROCKET') return [];

  const byRank = groupHandByRank(hand);
  const ranks = [...byRank.keys()].sort((a, b) => a - b);
  const moves = [];
  const seenKeys = new Set();

  const addMove = (cards) => {
    const sorted = sortCards(cards, { descending: true });
    const key = sorted.join(',');
    if (seenKeys.has(key)) return;
    const pat = classifyHand(sorted, rules, target);
    if (!pat) return;
    seenKeys.add(key);
    moves.push({ cards: sorted, pattern: pat });
  };

  // 1. 同牌型常规压制（非炸弹）
  if (target.type === 'SINGLE') {
    // 优先不拆对/三/炸弹的纯单牌，再考虑拆牌
    const singles = ranks.filter((r) => r > target.mainRank && byRank.get(r).length === 1);
    const split = ranks.filter((r) => r > target.mainRank && byRank.get(r).length > 1 && byRank.get(r).length < 4);
    for (const r of [...singles, ...split]) {
      addMove([byRank.get(r)[0]]);
    }
  } else if (target.type === 'PAIR') {
    const purePairs = ranks.filter((r) => r > target.mainRank && byRank.get(r).length === 2);
    const splitPairs = ranks.filter((r) => r > target.mainRank && byRank.get(r).length === 3);
    for (const r of [...purePairs, ...splitPairs]) {
      addMove(byRank.get(r).slice(0, 2));
    }
  } else if (target.type === 'TRIPLE') {
    for (const r of ranks) {
      if (r > target.mainRank && byRank.get(r).length >= 3 && byRank.get(r).length < 4) {
        addMove(byRank.get(r).slice(0, 3));
      }
    }
  } else if (target.type === 'TRIPLE_SINGLE') {
    for (const r of ranks) {
      if (r > target.mainRank && byRank.get(r).length === 3) {
        const wing = pickCheapestSingleWings(byRank, new Set([r]), 1);
        if (wing) addMove([...byRank.get(r).slice(0, 3), ...wing]);
      }
    }
  } else if (target.type === 'TRIPLE_PAIR') {
    for (const r of ranks) {
      if (r > target.mainRank && byRank.get(r).length === 3) {
        const wing = pickCheapestPairWings(byRank, new Set([r]), 1);
        if (wing) addMove([...byRank.get(r).slice(0, 3), ...wing]);
      }
    }
  } else if (target.type === 'STRAIGHT') {
    const len = target.length;
    for (let start = target.mainRank + 1; start + len - 1 <= STRAIGHT_MAX_RANK; start += 1) {
      const seq = [];
      let ok = true;
      for (let r = start; r < start + len; r += 1) {
        if (!byRank.has(r)) {
          ok = false;
          break;
        }
        seq.push(byRank.get(r)[0]);
      }
      if (ok) addMove(seq);
    }
  } else if (target.type === 'PAIR_STRAIGHT') {
    const k = target.chainLen;
    for (let start = target.mainRank + 1; start + k - 1 <= STRAIGHT_MAX_RANK; start += 1) {
      const seq = [];
      let ok = true;
      for (let r = start; r < start + k; r += 1) {
        if ((byRank.get(r)?.length || 0) < 2) {
          ok = false;
          break;
        }
        seq.push(...byRank.get(r).slice(0, 2));
      }
      if (ok) addMove(seq);
    }
  } else if (target.type === 'AIRPLANE' || target.type === 'AIRPLANE_SINGLES' || target.type === 'AIRPLANE_PAIRS') {
    const k = target.chainLen;
    for (let start = target.mainRank + 1; start + k - 1 <= STRAIGHT_MAX_RANK; start += 1) {
      const body = [];
      const bodyRanks = new Set();
      let ok = true;
      for (let r = start; r < start + k; r += 1) {
        if ((byRank.get(r)?.length || 0) < 3) {
          ok = false;
          break;
        }
        body.push(...byRank.get(r).slice(0, 3));
        bodyRanks.add(r);
      }
      if (!ok) continue;
      if (target.type === 'AIRPLANE') {
        addMove(body);
      } else if (target.type === 'AIRPLANE_SINGLES') {
        const wings = pickCheapestSingleWings(byRank, bodyRanks, k);
        if (wings) addMove([...body, ...wings]);
      } else {
        const wings = pickCheapestPairWings(byRank, bodyRanks, k);
        if (wings) addMove([...body, ...wings]);
      }
    }
  } else if (target.type === 'FOUR_TWO_SINGLES' && rules.allowFourWithTwo !== 'none') {
    for (const r of ranks) {
      if (r > target.mainRank && byRank.get(r).length === 4) {
        const wings = pickCheapestSingleWings(byRank, new Set([r]), 2);
        if (wings) addMove([...byRank.get(r), ...wings]);
      }
    }
  } else if (target.type === 'FOUR_TWO_PAIRS' && rules.allowFourWithTwo === 'both') {
    for (const r of ranks) {
      if (r > target.mainRank && byRank.get(r).length === 4) {
        const wings = pickCheapestPairWings(byRank, new Set([r]), 2);
        if (wings) addMove([...byRank.get(r), ...wings]);
      }
    }
  }

  // 2. 若手牌仅剩炸弹需拆牌压单/对时也补充兜底（仅当该炸弹压不住或不拆时——下面直接给完整炸弹）
  for (const r of ranks) {
    if (byRank.get(r).length === 4) {
      if (target.type !== 'BOMB' || r > target.mainRank) {
        addMove(byRank.get(r));
      }
    }
  }

  // 3. 王炸
  if (byRank.has(RANK_BJ) && byRank.has(RANK_RJ)) {
    addMove([byRank.get(RANK_RJ)[0], byRank.get(RANK_BJ)[0]]);
  }

  return moves;
}

/**
 * 自由领出时生成若干推荐出牌（供「提示」按钮循环切换）。
 * 若整手牌本身就是一手合法牌型，排第一位（一把走完！）。
 */
export function findLeadSuggestions(hand, rules = {}) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  const sortedHand = sortCards(hand, { descending: true });
  const moves = [];
  const seen = new Set();

  const add = (cards) => {
    const s = sortCards(cards, { descending: true });
    const k = s.join(',');
    if (seen.has(k)) return;
    const pat = classifyHand(s, rules, null);
    if (!pat) return;
    seen.add(k);
    moves.push({ cards: s, pattern: pat });
  };

  // 一把出完
  const whole = classifyHand(sortedHand, rules, null);
  if (whole) add(sortedHand);

  const byRank = groupHandByRank(hand);
  const ranks = [...byRank.keys()].sort((a, b) => a - b);

  // 找最长顺子（优先低起点）
  const straightEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length < 4);
  for (let i = 0; i < straightEligible.length; i += 1) {
    let j = i;
    while (j + 1 < straightEligible.length && straightEligible[j + 1] === straightEligible[j] + 1) {
      j += 1;
    }
    const runLen = j - i + 1;
    if (runLen >= 5) {
      add(straightEligible.slice(i, j + 1).map((r) => byRank.get(r)[0]));
    }
    i = j;
  }

  // 连对
  const pairEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length >= 2 && byRank.get(r).length < 4);
  for (let i = 0; i < pairEligible.length; i += 1) {
    let j = i;
    while (j + 1 < pairEligible.length && pairEligible[j + 1] === pairEligible[j] + 1) {
      j += 1;
    }
    if (j - i + 1 >= 3) {
      add(pairEligible.slice(i, j + 1).flatMap((r) => byRank.get(r).slice(0, 2)));
    }
    i = j;
  }

  // 飞机
  const tripleEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length === 3);
  for (let i = 0; i < tripleEligible.length; i += 1) {
    let j = i;
    while (j + 1 < tripleEligible.length && tripleEligible[j + 1] === tripleEligible[j] + 1) {
      j += 1;
    }
    const k = j - i + 1;
    if (k >= 2) {
      const bodyRanks = tripleEligible.slice(i, j + 1);
      const body = bodyRanks.flatMap((r) => byRank.get(r));
      const bodySet = new Set(bodyRanks);
      const sw = pickCheapestSingleWings(byRank, bodySet, k);
      if (sw) add([...body, ...sw]);
      const pw = pickCheapestPairWings(byRank, bodySet, k);
      if (pw) add([...body, ...pw]);
      add(body);
    }
    i = j;
  }

  // 三带一 / 三带二 / 纯三张（最小的三张）
  for (const r of ranks) {
    if (byRank.get(r).length === 3) {
      const sw = pickCheapestSingleWings(byRank, new Set([r]), 1);
      if (sw) add([...byRank.get(r), ...sw]);
      const pw = pickCheapestPairWings(byRank, new Set([r]), 1);
      if (pw) add([...byRank.get(r), ...pw]);
      add(byRank.get(r));
      break;
    }
  }

  // 最小对子
  for (const r of ranks) {
    if (byRank.get(r).length === 2) {
      add(byRank.get(r));
      break;
    }
  }

  // 最小单张
  for (const r of ranks) {
    if (byRank.get(r).length === 1) {
      add([byRank.get(r)[0]]);
      break;
    }
  }

  // 兜底：最小一张牌（如全手炸弹）
  if (moves.length === 0) {
    add([sortedHand[sortedHand.length - 1]]);
  }

  return moves.slice(0, 12);
}
