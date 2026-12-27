import {
  RANK_ORDER_DOUDIZHU,
  cardValue,
  isValidCard,
  rankDisplayName,
  sortCards,
} from '../../cards.js';

/**
 * 四人斗地主（两副牌 108 张）牌型识别、大小比较与合法出牌生成器。
 *
 * 与三人斗地主的主要差异：
 *   1. 使用两副牌 108 张（含 2 张小王 + 2 张大王，带 #1/#2 实例后缀以唯一标识）。
 *   2. 对子包含双小王（对小王）与双大王（对大王）；单大王+单小王不构成对子或王炸。
 *   3. 炸弹为 4~8 张同点数牌（不含王）：张数越多越大（8炸 > 7炸 > 6炸 > 5炸 > 4炸），
 *      张数相同时按点数比较（2 > A > K ... > 3）。
 *   4. 天王炸（ROCKET）：四张王（2 大王 + 2 小王），全场最大，压过任何炸弹。
 *   5. 翅膀规则可配：
 *      - wingRule='pairs_only'（标准四人规则，默认）：支持三带二、飞机带对（禁三带一/飞机带单）；
 *      - wingRule='classic'（经典兼容）：同时允许三带一、飞机带单。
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
  BOMB: '炸弹',
  ROCKET: '天王炸',
});

const CANONICAL_PRIORITY = Object.freeze({
  ROCKET: 110,
  BOMB: 100,
  AIRPLANE: 90,
  AIRPLANE_PAIRS: 85,
  AIRPLANE_SINGLES: 80,
  PAIR_STRAIGHT: 75,
  STRAIGHT: 70,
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

/** 根据炸弹/天王炸规格返回翻倍系数（4/5炸×2、6/7炸×4、8炸×8、四王天王炸×8） */
export function bombMultiplierFactor(pattern) {
  if (!pattern) return 1;
  if (pattern.type === 'ROCKET') return 8;
  if (pattern.type === 'BOMB') {
    const size = pattern.bombSize || pattern.length || 4;
    if (size >= 8) return 8;
    if (size >= 6) return 4;
    return 2;
  }
  return 1;
}

/**
 * 枚举一组牌在四人斗地主中的所有合法牌型解释。
 * @param {string[]} cards
 * @param {{ wingRule?: 'pairs_only'|'classic' }} [rules]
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
  const allowSingleWings = (rules.wingRule || 'pairs_only') === 'classic';
  const results = [];

  const push = (type, mainRank, extra = {}) => {
    results.push({
      type,
      name: PATTERN_NAMES[type] || type,
      mainRank,
      highRank: extra.highRank ?? mainRank,
      length: n,
      ...(extra.chainLen ? { chainLen: extra.chainLen } : {}),
      ...(extra.bombSize ? { bombSize: extra.bombSize } : {}),
    });
  };

  if (n === 1) {
    push('SINGLE', ranks[0]);
    return results;
  }

  if (n === 2) {
    if (ranks.length === 1) {
      push('PAIR', ranks[0]);
    }
    return results;
  }

  if (n === 3) {
    if (ranks.length === 1 && ranks[0] <= RANK_TWO) {
      push('TRIPLE', ranks[0]);
    }
    return results;
  }

  // 天王炸：2 大王 + 2 小王
  if (n === 4 && counts.get(RANK_BJ) === 2 && counts.get(RANK_RJ) === 2) {
    push('ROCKET', RANK_RJ, { bombSize: 4 });
    return results;
  }

  // 4~8 张同点数炸弹（不含大小王）
  if (n >= 4 && n <= 8 && ranks.length === 1 && ranks[0] <= RANK_TWO) {
    push('BOMB', ranks[0], { bombSize: n });
    return results;
  }

  // 三带一（仅 classic 兼容模式允许）
  if (n === 4 && allowSingleWings && ranks.length === 2) {
    const tripleRank = ranks.find((r) => r <= RANK_TWO && counts.get(r) === 3);
    if (tripleRank !== undefined) {
      push('TRIPLE_SINGLE', tripleRank);
    }
  }

  // 三带二（标准四人必含）
  if (n === 5 && ranks.length === 2) {
    const tripleRank = ranks.find((r) => r <= RANK_TWO && counts.get(r) === 3);
    const pairRank = ranks.find((r) => counts.get(r) === 2);
    if (tripleRank !== undefined && pairRank !== undefined) {
      push('TRIPLE_PAIR', tripleRank);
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

  // 纯飞机：k >= 2 个连续三张，最高到 A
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

  // 飞机带单翅膀（仅 classic 兼容模式）
  if (allowSingleWings && n >= 8 && n % 4 === 0) {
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

  results.sort((a, b) => {
    const pa = CANONICAL_PRIORITY[a.type] || 0;
    const pb = CANONICAL_PRIORITY[b.type] || 0;
    if (pa !== pb) return pb - pa;
    if (a.type === 'BOMB' && b.type === 'BOMB' && a.bombSize !== b.bombSize) {
      return (b.bombSize || 0) - (a.bombSize || 0);
    }
    return b.mainRank - a.mainRank;
  });

  return results;
}

/** 判断 candidate 能否压过 target（支持 4~8 张炸弹按张数优先比较 + 四王天王炸最大） */
export function canBeat(candidate, target) {
  if (!candidate) return false;
  if (!target) return true;
  if (candidate.type === 'ROCKET') return true;
  if (target.type === 'ROCKET') return false;
  if (candidate.type === 'BOMB') {
    if (target.type !== 'BOMB') return true;
    const ca = candidate.bombSize || candidate.length || 4;
    const cb = target.bombSize || target.length || 4;
    if (ca !== cb) return ca > cb;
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

export function classifyHand(cards, rules = {}, target = null) {
  const candidates = matchPatterns(cards, rules);
  if (candidates.length === 0) return null;
  if (!target) return candidates[0];
  return candidates.find((p) => canBeat(p, target)) || null;
}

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
    case 'BOMB': {
      const sz = pattern.bombSize || pattern.length || 4;
      return `${sz}张炸弹（${main}）`;
    }
    case 'ROCKET':
      return '天王炸（四王）';
    default:
      return pattern.name || pattern.type;
  }
}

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

function pickCheapestSingleWings(byRank, excludeSet, countNeeded) {
  const pool = [];
  for (const preferredSize of [1, 2, 3]) {
    for (const [r, cards] of byRank.entries()) {
      if (excludeSet.has(r) || cards.length !== preferredSize) continue;
      for (const c of cards) pool.push({ r, c });
    }
  }
  // 兜底：若实在不够再从 >=4 的组里拆
  if (pool.length < countNeeded) {
    for (const [r, cards] of byRank.entries()) {
      if (excludeSet.has(r) || cards.length < 4) continue;
      for (const c of cards) pool.push({ r, c });
    }
  }
  if (pool.length < countNeeded) return null;
  const nonJokers = pool.filter((x) => x.r < RANK_BJ);
  const jokers = pool.filter((x) => x.r >= RANK_BJ);
  return [...nonJokers, ...jokers].slice(0, countNeeded).map((x) => x.c);
}

function pickCheapestPairWings(byRank, excludeSet, pairsNeeded) {
  const chosen = [];
  for (const preferredSize of [2, 3]) {
    for (const [r, cards] of byRank.entries()) {
      if (excludeSet.has(r) || r >= RANK_BJ || cards.length !== preferredSize) continue;
      const takePairs = Math.min(Math.floor(cards.length / 2), pairsNeeded - chosen.length);
      for (let i = 0; i < takePairs; i += 1) {
        chosen.push(cards.slice(i * 2, i * 2 + 2));
        if (chosen.length === pairsNeeded) break;
      }
      if (chosen.length === pairsNeeded) break;
    }
    if (chosen.length === pairsNeeded) break;
  }
  // 如仍不足，考虑对小王/对大王（非天王炸时）
  if (chosen.length < pairsNeeded) {
    const hasFourJokers = (byRank.get(RANK_BJ)?.length || 0) === 2 && (byRank.get(RANK_RJ)?.length || 0) === 2;
    if (!hasFourJokers) {
      for (const jr of [RANK_BJ, RANK_RJ]) {
        if (excludeSet.has(jr)) continue;
        const cards = byRank.get(jr) || [];
        if (cards.length === 2 && chosen.length < pairsNeeded) {
          chosen.push(cards.slice(0, 2));
        }
      }
    }
  }
  if (chosen.length < pairsNeeded) return null;
  return chosen.flat();
}

/**
 * 找出手牌中能压过 target 的代表性合法出牌（常规牌从小到大 -> 炸弹按张数与点数从小到大 -> 天王炸）。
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

  // 1. 同牌型常规压制（优先不拆 4+ 炸弹）
  if (target.type === 'SINGLE') {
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
      if (r <= RANK_TWO && r > target.mainRank && byRank.get(r).length === 3) {
        addMove(byRank.get(r).slice(0, 3));
      }
    }
  } else if (target.type === 'TRIPLE_SINGLE' && rules.wingRule === 'classic') {
    for (const r of ranks) {
      if (r <= RANK_TWO && r > target.mainRank && byRank.get(r).length === 3) {
        const wing = pickCheapestSingleWings(byRank, new Set([r]), 1);
        if (wing) addMove([...byRank.get(r).slice(0, 3), ...wing]);
      }
    }
  } else if (target.type === 'TRIPLE_PAIR') {
    for (const r of ranks) {
      if (r <= RANK_TWO && r > target.mainRank && byRank.get(r).length === 3) {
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
        if (!byRank.has(r) || byRank.get(r).length >= 4) {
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
        const cnt = byRank.get(r)?.length || 0;
        if (cnt < 2 || cnt >= 4) {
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
        const cnt = byRank.get(r)?.length || 0;
        if (cnt < 3 || cnt >= 4) {
          ok = false;
          break;
        }
        body.push(...byRank.get(r).slice(0, 3));
        bodyRanks.add(r);
      }
      if (!ok) continue;
      if (target.type === 'AIRPLANE') {
        addMove(body);
      } else if (target.type === 'AIRPLANE_SINGLES' && rules.wingRule === 'classic') {
        const wings = pickCheapestSingleWings(byRank, bodyRanks, k);
        if (wings) addMove([...body, ...wings]);
      } else if (target.type === 'AIRPLANE_PAIRS') {
        const wings = pickCheapestPairWings(byRank, bodyRanks, k);
        if (wings) addMove([...body, ...wings]);
      }
    }
  }

  // 2. 4~8 张炸弹（按张数从小到大，张数同按点数从小到大）
  const bombCandidates = [];
  for (const r of ranks) {
    if (r > RANK_TWO) continue;
    const arr = byRank.get(r);
    if (arr.length < 4) continue;
    const fullLen = arr.length;
    if (target.type !== 'BOMB') {
      bombCandidates.push({ size: fullLen, rank: r, cards: arr });
    } else {
      const tSize = target.bombSize || target.length || 4;
      if (fullLen > tSize || (fullLen === tSize && r > target.mainRank)) {
        bombCandidates.push({ size: fullLen, rank: r, cards: arr });
      }
    }
  }
  bombCandidates.sort((a, b) => (a.size !== b.size ? a.size - b.size : a.rank - b.rank));
  for (const b of bombCandidates) {
    addMove(b.cards);
  }

  // 3. 四王天王炸
  if ((byRank.get(RANK_BJ)?.length || 0) === 2 && (byRank.get(RANK_RJ)?.length || 0) === 2) {
    addMove([...byRank.get(RANK_RJ), ...byRank.get(RANK_BJ)]);
  }

  return moves;
}

/** 自由领出推荐（供提示按钮与人机候选） */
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

  // 顺子
  const straightEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length < 4);
  for (let i = 0; i < straightEligible.length; i += 1) {
    let j = i;
    while (j + 1 < straightEligible.length && straightEligible[j + 1] === straightEligible[j] + 1) j += 1;
    if (j - i + 1 >= 5) {
      add(straightEligible.slice(i, j + 1).map((r) => byRank.get(r)[0]));
    }
    i = j;
  }

  // 连对
  const pairEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length >= 2 && byRank.get(r).length < 4);
  for (let i = 0; i < pairEligible.length; i += 1) {
    let j = i;
    while (j + 1 < pairEligible.length && pairEligible[j + 1] === pairEligible[j] + 1) j += 1;
    if (j - i + 1 >= 3) {
      add(pairEligible.slice(i, j + 1).flatMap((r) => byRank.get(r).slice(0, 2)));
    }
    i = j;
  }

  // 飞机
  const tripleEligible = ranks.filter((r) => r <= STRAIGHT_MAX_RANK && byRank.get(r).length === 3);
  for (let i = 0; i < tripleEligible.length; i += 1) {
    let j = i;
    while (j + 1 < tripleEligible.length && tripleEligible[j + 1] === tripleEligible[j] + 1) j += 1;
    const k = j - i + 1;
    if (k >= 2) {
      const bodyRanks = tripleEligible.slice(i, j + 1);
      const body = bodyRanks.flatMap((r) => byRank.get(r));
      const bodySet = new Set(bodyRanks);
      const pw = pickCheapestPairWings(byRank, bodySet, k);
      if (pw) add([...body, ...pw]);
      if (rules.wingRule === 'classic') {
        const sw = pickCheapestSingleWings(byRank, bodySet, k);
        if (sw) add([...body, ...sw]);
      }
      add(body);
    }
    i = j;
  }

  // 三带二 / 三带一 / 纯三张
  for (const r of ranks) {
    if (r <= RANK_TWO && byRank.get(r).length === 3) {
      const pw = pickCheapestPairWings(byRank, new Set([r]), 1);
      if (pw) add([...byRank.get(r), ...pw]);
      if (rules.wingRule === 'classic') {
        const sw = pickCheapestSingleWings(byRank, new Set([r]), 1);
        if (sw) add([...byRank.get(r), ...sw]);
      }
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

  // 兜底：若全手都是炸弹，给出最小炸弹
  if (moves.length === 0) {
    for (const r of ranks) {
      if (r <= RANK_TWO && byRank.get(r).length >= 4) {
        add(byRank.get(r));
        break;
      }
    }
  }
  if (moves.length === 0) {
    add([sortedHand[sortedHand.length - 1]]);
  }

  return moves.slice(0, 14);
}
