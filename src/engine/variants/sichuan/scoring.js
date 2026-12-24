import {
  SUITS,
  SUIT_ID_COUNT,
  TILE_SETS,
  codeToId,
  countsFromTiles,
  isSuitId,
  isTerminalId,
  tileKindsOfSet,
  tileSuit,
} from '../../tiles.js';
import { enumerateStandardDecompositions, isSevenPairs, isStandardHand } from '../../hand.js';

/** 四川麻将可能出现的全部牌种（听牌枚举用） */
const SICHUAN_TILE_KINDS = tileKindsOfSet(TILE_SETS.SICHUAN);

function isSuit258(id) {
  if (!isSuitId(id)) return false;
  const rank = (id % 9) + 1;
  return rank === 2 || rank === 5 || rank === 8;
}

const isRank1Or9 = isTerminalId;

function suitIndexOfId(id) {
  return Math.floor(id / 9);
}

function hasVoidTiles(handTiles, melds, voidSuit) {
  if (!voidSuit) return false;
  for (const t of handTiles) {
    if (tileSuit(t) === voidSuit) return true;
  }
  for (const m of melds) {
    if (tileSuit(m.tile) === voidSuit) return true;
  }
  return false;
}

function hasVoidInCounts(counts, melds, voidSuit) {
  if (!voidSuit) return false;
  const suitIdx = SUITS.indexOf(voidSuit);
  if (suitIdx === -1) return false;
  const suitStart = suitIdx * 9;
  for (let i = suitStart; i < suitStart + 9; i += 1) {
    if (counts[i] > 0) return true;
  }
  for (const m of melds) {
    if (tileSuit(m.tile) === voidSuit) return true;
  }
  return false;
}

function checkSevenPairsCounts(counts) {
  // 川麻七对：4 张相同可算两对（龙七对）
  return isSevenPairs(counts, { allowFour: true });
}

export function canHu(counts, meldCount = 0, voidSuit = null, melds = []) {
  if (hasVoidInCounts(counts, melds, voidSuit)) {
    return false;
  }
  if (meldCount === 0 && checkSevenPairsCounts(counts)) {
    return true;
  }
  return isStandardHand(counts, meldCount);
}

function buildContextPatterns(context, rules) {
  const bonus = [];
  if (context.isTianHu) {
    bonus.push({ name: '天胡', fan: 3 });
  } else if (context.isDiHu) {
    bonus.push({ name: '地胡', fan: 2 });
  }

  if (context.isZimo && rules.zimoMode === 'add_fan') {
    bonus.push({ name: '自摸', fan: 1 });
  }
  if (context.isGangShangHua) {
    bonus.push({ name: '杠上开花', fan: 1 });
  }
  if (context.isGangShangPao) {
    bonus.push({ name: '杠上炮', fan: 1 });
  }
  if (context.isQiangGang) {
    bonus.push({ name: '抢杠胡', fan: 1 });
  }
  if (context.isHaiDiLaoYue) {
    bonus.push({ name: '海底捞月', fan: 1 });
  }
  if (context.isHaiDiPao) {
    bonus.push({ name: '海底炮', fan: 1 });
  }
  return bonus;
}

function finalizeResult(basePatterns, context, rules, shape = {}) {
  const bonusPatterns = buildContextPatterns(context, rules);
  const patterns = [...basePatterns, ...bonusPatterns];
  // 扩展钩子：派生玩法（如怪规则麻将）可按牌型追加番型；只加番，不改变能否胡牌
  if (typeof context.extraPatterns === 'function') {
    const extra = context.extraPatterns({ ...shape, patterns: [...patterns], context });
    if (Array.isArray(extra)) patterns.push(...extra.filter((p) => p && p.name && Number.isFinite(p.fan)));
  }
  const rawFan = patterns.reduce((sum, p) => sum + p.fan, 0);
  const maxFan = Number(rules.maxFan) > 0 ? Number(rules.maxFan) : Infinity;
  const fan = Math.min(rawFan, maxFan);
  const baseScore = Number(rules.baseScore) > 0 ? Number(rules.baseScore) : 1;
  let score = baseScore * (2 ** fan);
  if (context.isZimo && rules.zimoMode === 'add_base') {
    score += baseScore;
  }
  return {
    valid: true,
    patterns,
    rawFan,
    fan,
    score,
    capped: rawFan > fan,
  };
}

export function evaluateHu(handTiles, melds = [], context = {}) {
  const rules = {
    baseScore: 1,
    maxFan: 4,
    zimoMode: 'add_fan',
    ...(context.rules || {}),
  };

  if (handTiles.length + melds.length * 3 !== 14) {
    return { valid: false, reason: '牌数不足14张' };
  }
  if (hasVoidTiles(handTiles, melds, context.voidSuit)) {
    return { valid: false, reason: '未打缺门，不能胡牌' };
  }

  const handCounts = countsFromTiles(handTiles);
  const allCounts = Int8Array.from(handCounts);
  const meldSets = [];

  for (const meld of melds) {
    const id = codeToId(meld.tile);
    if (id < 0) return { valid: false, reason: '无效副露' };
    const count = meld.type === 'PENG' ? 3 : 4;
    allCounts[id] += count;
    meldSets.push({ type: 'KE', tiles: [id, id, id], isMeld: true });
  }

  let genCount = 0;
  let suitMask = 0;
  let all258 = true;

  for (let i = 0; i < SUIT_ID_COUNT; i += 1) {
    const c = allCounts[i];
    if (c === 0) continue;
    if (c === 4) genCount += 1;
    suitMask |= 1 << suitIndexOfId(i);
    if (!isSuit258(i)) all258 = false;
  }

  const isQingYiSe = suitMask === 1 || suitMask === 2 || suitMask === 4;
  let best = null;

  // 1. Check Seven Pairs
  if (melds.length === 0 && checkSevenPairsCounts(handCounts)) {
    const patterns = [];
    if (isQingYiSe) {
      patterns.push({ name: '清一色', fan: 2 });
    }
    if (all258) {
      patterns.push({ name: '将七对', fan: 3 });
      if (genCount > 0) {
        patterns.push({ name: genCount > 1 ? `带根×${genCount}` : '带根', fan: genCount });
      }
    } else if (genCount === 0) {
      patterns.push({ name: '七对', fan: 2 });
    } else if (genCount === 1) {
      patterns.push({ name: '龙七对', fan: 3 });
    } else if (genCount === 2) {
      patterns.push({ name: '双龙七对', fan: 4 });
    } else {
      patterns.push({ name: '龙七对', fan: 2 + genCount });
    }
    best = finalizeResult(patterns, context, rules, { isSevenPairs: true, allCounts, melds });
  }

  // 2. Check Standard Decompositions (4 sets + 1 pair)
  const isJinGouDiao = melds.length === 4;

  for (const { pair: pairId, sets: concealedSets } of enumerateStandardDecompositions(handCounts, melds.length)) {
    const fullSets = [...concealedSets, ...meldSets];
    const allKe = fullSets.every((s) => s.type === 'KE');
    const isYaoJiu =
      isRank1Or9(pairId) &&
      fullSets.every((s) => s.tiles.some((tid) => isRank1Or9(tid)));

    const patterns = [];
    let hasMainPattern = false;

    if (isQingYiSe) {
      patterns.push({ name: '清一色', fan: 2 });
      hasMainPattern = true;
    }

    if (allKe && all258) {
      patterns.push({ name: '将对', fan: 3 });
      hasMainPattern = true;
    } else if (allKe) {
      patterns.push({ name: '碰碰胡', fan: 1 });
      hasMainPattern = true;
    }

    if (isJinGouDiao) {
      patterns.push({ name: '金钩钓', fan: 1 });
      hasMainPattern = true;
    }

    if (isYaoJiu) {
      patterns.push({ name: '全幺九', fan: 2 });
      hasMainPattern = true;
    }

    if (!hasMainPattern) {
      patterns.push({ name: '平胡', fan: 0 });
    }

    if (genCount > 0) {
      patterns.push({ name: genCount > 1 ? `带根×${genCount}` : '带根', fan: genCount });
    }

    const candidate = finalizeResult(patterns, context, rules, { isSevenPairs: false, allKe, allCounts, melds });
    if (
      !best ||
      candidate.rawFan > best.rawFan ||
      (candidate.rawFan === best.rawFan && candidate.score > best.score)
    ) {
      best = candidate;
    }
  }

  return best || { valid: false, reason: '未构成有效胡牌牌型' };
}

/**
 * @param {Object} [extraContext] 额外传给 evaluateHu 的上下文（例如派生玩法的 extraPatterns 钩子）
 */
export function getTingOptions(handTiles13, melds = [], voidSuit = null, visibleCounts = null, rules = {}, extraContext = {}) {
  if (handTiles13.length + melds.length * 3 !== 13) return [];
  if (hasVoidTiles(handTiles13, melds, voidSuit)) return [];

  const selfCounts = countsFromTiles(handTiles13);
  for (const m of melds) {
    const id = codeToId(m.tile);
    if (id >= 0) selfCounts[id] += m.type === 'PENG' ? 3 : 4;
  }

  const waits = [];
  for (const code of SICHUAN_TILE_KINDS) {
    const id = codeToId(code);
    if (voidSuit && tileSuit(code) === voidSuit) continue;
    // Cannot wait on a 5th copy of a tile you already hold all 4 of
    if (selfCounts[id] >= 4) continue;

    const testHand = [...handTiles13, code];
    const evalRes = evaluateHu(testHand, melds, { ...extraContext, voidSuit, rules });
    if (evalRes.valid) {
      const used = visibleCounts ? visibleCounts[id] : selfCounts[id];
      const remaining = Math.max(0, 4 - used);
      waits.push({
        tile: code,
        fan: evalRes.fan,
        rawFan: evalRes.rawFan,
        score: evalRes.score,
        patterns: evalRes.patterns,
        remaining,
      });
    }
  }

  return waits;
}

export function getDiscardTingHints(handTiles14, melds = [], voidSuit = null, visibleCounts = null, rules = {}, extraContext = {}) {
  if (handTiles14.length + melds.length * 3 !== 14) return {};

  const hasVoid = voidSuit ? handTiles14.some((t) => tileSuit(t) === voidSuit) : false;
  const seen = new Set();
  const hints = {};

  for (let i = 0; i < handTiles14.length; i += 1) {
    const tile = handTiles14[i];
    if (seen.has(tile)) continue;
    seen.add(tile);

    if (hasVoid && tileSuit(tile) !== voidSuit) {
      continue;
    }

    const remaining13 = [...handTiles14.slice(0, i), ...handTiles14.slice(i + 1)];
    const waits = getTingOptions(remaining13, melds, voidSuit, visibleCounts, rules, extraContext);
    if (waits.length > 0) {
      hints[tile] = waits;
    }
  }

  return hints;
}
