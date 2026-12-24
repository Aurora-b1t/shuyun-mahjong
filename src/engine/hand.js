/**
 * 通用手牌分析（与具体玩法无关）。
 *
 * 所有函数都基于 counts 数组（见 tiles.js 的 countsFromTiles，按牌 id 索引）。
 * - 字牌（id 27..33）只能组成刻子 / 对子，不能组成顺子。
 * - 花牌（id >= 34）不参与任何组合，调用方应先把花牌移出手牌。
 * - `wild` 为万能牌（癞子 / 混子）的数量：调用方先把癞子从 counts 中扣掉，再把张数传进来。
 *   若某玩法的癞子在「还原」时也可以当本身使用，调用方可以分别尝试两种 counts。
 */
import { HAND_KIND_COUNT, isSuitId, isTerminalOrHonorId } from './tiles.js';

function firstNonZero(counts) {
  for (let i = 0; i < HAND_KIND_COUNT; i += 1) {
    if (counts[i] > 0) return i;
  }
  return -1;
}

function totalOf(counts) {
  let n = 0;
  for (let i = 0; i < HAND_KIND_COUNT; i += 1) n += counts[i];
  return n;
}

/** 能否从 id 开始组成顺子（id 是数牌且点数 <= 7） */
function canStartSequence(id) {
  return isSuitId(id) && id % 9 <= 6;
}

/**
 * counts（会被临时修改，返回前复原）能否恰好拆成 setsNeeded 组面子。
 * @param {Int8Array} counts
 * @param {number} setsNeeded
 * @param {number} wild 可用癞子数
 * @param {boolean} allowSequences 是否允许顺子
 */
export function canFormSets(counts, setsNeeded, wild = 0, allowSequences = true) {
  const first = firstNonZero(counts);
  if (first === -1) {
    // 剩下的癞子自己组成刻子
    return wild === setsNeeded * 3;
  }
  if (setsNeeded <= 0) return false;

  const c = counts[first];

  // 刻子（可用 0..2 张癞子补齐）
  for (let use = Math.min(c, 3); use >= 1; use -= 1) {
    const need = 3 - use;
    if (need > wild) continue;
    counts[first] -= use;
    const ok = canFormSets(counts, setsNeeded - 1, wild - need, allowSequences);
    counts[first] += use;
    if (ok) return true;
  }

  if (!allowSequences || !isSuitId(first)) return false;
  const rank = (first % 9) + 1;

  // 顺子：first, first+1, first+2（缺的用癞子补）
  if (rank <= 7) {
    const has1 = counts[first + 1] > 0;
    const has2 = counts[first + 2] > 0;
    const need = (has1 ? 0 : 1) + (has2 ? 0 : 1);
    // need === 2 的情况等价于「first + 2 张癞子」，已在刻子分支覆盖
    if (need < 2 && need <= wild) {
      counts[first] -= 1;
      if (has1) counts[first + 1] -= 1;
      if (has2) counts[first + 2] -= 1;
      const ok = canFormSets(counts, setsNeeded - 1, wild - need, allowSequences);
      counts[first] += 1;
      if (has1) counts[first + 1] += 1;
      if (has2) counts[first + 2] += 1;
      if (ok) return true;
    }
  } else if (rank === 8 && wild >= 1 && counts[first + 1] > 0) {
    // 7(癞子) 8 9
    counts[first] -= 1;
    counts[first + 1] -= 1;
    const ok = canFormSets(counts, setsNeeded - 1, wild - 1, allowSequences);
    counts[first] += 1;
    counts[first + 1] += 1;
    if (ok) return true;
  }

  return false;
}

/**
 * 标准胡牌型：(4 - meldCount) 组面子 + 1 对将。
 * @param {Int8Array} counts 手牌（不含副露、不含癞子）
 * @param {number} meldCount 已副露的组数
 * @param {{ wild?: number, allowSequences?: boolean }} [options]
 */
export function isStandardHand(counts, meldCount = 0, options = {}) {
  const wild = Number(options.wild) || 0;
  const allowSequences = options.allowSequences !== false;
  const setsNeeded = 4 - meldCount;
  if (setsNeeded < 0) return false;
  if (totalOf(counts) + wild !== setsNeeded * 3 + 2) return false;

  const work = Int8Array.from(counts);

  // 两张癞子作将
  if (wild >= 2 && canFormSets(work, setsNeeded, wild - 2, allowSequences)) return true;

  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    const c = work[id];
    if (c === 0) continue;
    if (c >= 2) {
      work[id] -= 2;
      const ok = canFormSets(work, setsNeeded, wild, allowSequences);
      work[id] += 2;
      if (ok) return true;
    }
    if (wild >= 1) {
      work[id] -= 1;
      const ok = canFormSets(work, setsNeeded, wild - 1, allowSequences);
      work[id] += 1;
      if (ok) return true;
    }
  }
  return false;
}

/**
 * 七对（门清 14 张）。
 * @param {Int8Array} counts
 * @param {{ wild?: number, allowFour?: boolean }} [options]
 *   allowFour: 4 张相同是否可算作两对（川麻龙七对 = true；部分玩法不允许）
 */
export function isSevenPairs(counts, options = {}) {
  const wild = Number(options.wild) || 0;
  const allowFour = options.allowFour !== false;
  if (totalOf(counts) + wild !== 14) return false;

  let singles = 0;
  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    const c = counts[id];
    if (c === 0) continue;
    if (!allowFour && c > 2) return false;
    singles += c % 2;
  }
  return singles <= wild && (wild - singles) % 2 === 0;
}

/** 十三幺（国士无双）：13 种幺九字牌各 1 张，其中一种成对。 */
export function isThirteenOrphans(counts, options = {}) {
  const wild = Number(options.wild) || 0;
  if (totalOf(counts) + wild !== 14) return false;
  let pairs = 0;
  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    const c = counts[id];
    if (c === 0) continue;
    if (!isTerminalOrHonorId(id) || c > 2) return false;
    if (c === 2) pairs += 1;
  }
  // 总张数固定为 14，缺的种类数与癞子数自然匹配，只需保证最多一对
  return pairs <= 1;
}

function collectSetDecompositions(counts, remainingSets, currentSets, out, allowSequences) {
  if (remainingSets === 0) {
    if (firstNonZero(counts) === -1) out.push([...currentSets]);
    return;
  }
  const first = firstNonZero(counts);
  if (first === -1) return;

  if (counts[first] >= 3) {
    counts[first] -= 3;
    currentSets.push({ type: 'KE', tiles: [first, first, first] });
    collectSetDecompositions(counts, remainingSets - 1, currentSets, out, allowSequences);
    currentSets.pop();
    counts[first] += 3;
  }

  if (allowSequences && canStartSequence(first) && counts[first + 1] > 0 && counts[first + 2] > 0) {
    counts[first] -= 1;
    counts[first + 1] -= 1;
    counts[first + 2] -= 1;
    currentSets.push({ type: 'SHUN', tiles: [first, first + 1, first + 2] });
    collectSetDecompositions(counts, remainingSets - 1, currentSets, out, allowSequences);
    currentSets.pop();
    counts[first] += 1;
    counts[first + 1] += 1;
    counts[first + 2] += 1;
  }
}

/**
 * 枚举标准胡牌型的全部拆法（不支持癞子），供番型计算使用。
 * @returns {{ pair: number, sets: { type: 'KE' | 'SHUN', tiles: number[] }[] }[]}
 */
export function enumerateStandardDecompositions(counts, meldCount = 0, options = {}) {
  const allowSequences = options.allowSequences !== false;
  const setsNeeded = 4 - meldCount;
  const result = [];
  if (setsNeeded < 0 || totalOf(counts) !== setsNeeded * 3 + 2) return result;

  const work = Int8Array.from(counts);
  for (let pair = 0; pair < HAND_KIND_COUNT; pair += 1) {
    if (work[pair] < 2) continue;
    work[pair] -= 2;
    const decomps = [];
    collectSetDecompositions(work, setsNeeded, [], decomps, allowSequences);
    work[pair] += 2;
    for (const sets of decomps) result.push({ pair, sets });
  }
  return result;
}
