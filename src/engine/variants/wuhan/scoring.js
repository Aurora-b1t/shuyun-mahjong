import {
  TILE_SETS,
  codeToId,
  countsFromTiles,
  isHonorId,
  isSuitId,
  tileKindsOfSet,
  tileRank,
  tileSuit,
} from '../../tiles.js';
import { canFormSets, isSevenPairs, isStandardHand } from '../../hand.js';

export const HONGZHONG = 'Z5';

const WUHAN_TILE_KINDS = tileKindsOfSet(TILE_SETS.WITH_HONORS);
const PAIR_258_IDS = ['W2', 'W5', 'W8', 'T2', 'T5', 'T8', 'B2', 'B5', 'B8'].map(codeToId);
const PAIR_258_ID_SET = new Set(PAIR_258_IDS);

const SUIT_INDEX = { W: 0, T: 1, B: 2 };

export const DEFAULT_WUHAN_RULES = {
  baseScore: 1,
  fanMode: 'kaikou', // 'kaikou' | 'koukou'
  capMultiplier: 40,
  enableJinDing: true,
  mustKaiKou: true,
  enableBaoHu: true,
  totalRounds: 8,
  turnTimeoutSec: 30,
};

/**
 * 根据翻出的皮子计算赖子：
 * - 数牌 W/T/B：+1（9 循环到 1）
 * - 风牌：东->南->西->北->东
 * - 箭牌：跳过红中(Z5)，中->发、发->白、白->发
 */
export function computeLaiziFromPizi(piziTile) {
  if (typeof piziTile !== 'string' || piziTile.length < 2) return null;
  const s = tileSuit(piziTile);
  const r = tileRank(piziTile);
  if (s === 'W' || s === 'T' || s === 'B') {
    if (r < 1 || r > 9) return null;
    return `${s}${r < 9 ? r + 1 : 1}`;
  }
  if (s === 'Z') {
    if (r >= 1 && r <= 4) return `Z${r < 4 ? r + 1 : 1}`;
    if (r === 5) return 'Z6';
    if (r === 6) return 'Z7';
    if (r === 7) return 'Z6';
  }
  return null;
}

export function isSpecialGangTile(tile, piziTile, laiziTile) {
  if (tile === HONGZHONG) return 'HONGZHONG_GANG';
  if (piziTile && tile === piziTile && piziTile !== HONGZHONG) return 'PIZI_GANG';
  if (laiziTile && tile === laiziTile) return 'LAIZI_GANG';
  return null;
}

export function isKaiKouMeld(meld) {
  return ['CHI', 'PENG', 'MING_GANG', 'BU_GANG'].includes(meld?.type);
}

export function countKaiKou(melds = []) {
  let count = 0;
  for (const m of melds) {
    if (isKaiKouMeld(m)) count += 1;
  }
  return count;
}

export function calcGangBreakdown(bonusGangs = [], melds = []) {
  let hzCount = 0;
  let pzCount = 0;
  let lzCount = 0;
  for (const g of bonusGangs) {
    if (g.type === 'HONGZHONG_GANG') hzCount += 1;
    else if (g.type === 'PIZI_GANG') pzCount += 1;
    else if (g.type === 'LAIZI_GANG') lzCount += 1;
  }

  let mingCount = 0;
  let anCount = 0;
  for (const m of melds) {
    if (m.type === 'MING_GANG' || m.type === 'BU_GANG') mingCount += 1;
    else if (m.type === 'AN_GANG') anCount += 1;
  }

  const patterns = [];
  if (hzCount > 0) patterns.push({ name: hzCount > 1 ? `红中杠×${hzCount}` : '红中杠', fan: hzCount });
  if (pzCount > 0) patterns.push({ name: pzCount > 1 ? `皮子杠×${pzCount}` : '皮子杠', fan: pzCount });
  if (lzCount > 0) patterns.push({ name: lzCount > 1 ? `赖子杠×${lzCount}` : '赖子杠', fan: lzCount * 2 });
  if (mingCount > 0) patterns.push({ name: mingCount > 1 ? `明杠×${mingCount}` : '明杠', fan: mingCount });
  if (anCount > 0) patterns.push({ name: anCount > 1 ? `暗杠×${anCount}` : '暗杠', fan: anCount * 2 });

  const totalFan = patterns.reduce((sum, p) => sum + p.fan, 0);
  return { totalFan, patterns };
}

function getMeldTileCodes(meld) {
  if (Array.isArray(meld.tiles) && meld.tiles.length > 0) {
    return meld.tiles;
  }
  const count = meld.type === 'PENG' ? 3 : 4;
  return Array.from({ length: count }, () => meld.tile);
}

/** 2、5、8 作将的标准胡牌型 */
export function isStandardHand258(counts, meldCount = 0, wild = 0) {
  const setsNeeded = 4 - meldCount;
  if (setsNeeded < 0) return false;
  let total = 0;
  for (let i = 0; i < counts.length; i += 1) total += counts[i];
  if (total + wild !== setsNeeded * 3 + 2) return false;

  const work = Int8Array.from(counts);
  if (wild >= 2 && canFormSets(work, setsNeeded, wild - 2, true)) {
    return true;
  }

  for (const pairId of PAIR_258_IDS) {
    const c = work[pairId];
    if (c >= 2) {
      work[pairId] -= 2;
      const ok = canFormSets(work, setsNeeded, wild, true);
      work[pairId] += 2;
      if (ok) return true;
    }
    if (c >= 1 && wild >= 1) {
      work[pairId] -= 1;
      const ok = canFormSets(work, setsNeeded, wild - 1, true);
      work[pairId] += 1;
      if (ok) return true;
    }
  }
  return false;
}

function evaluateCandidate({
  evalHandTiles,
  wild,
  isHard,
  melds,
  meldIdsList,
  hasChiMeld,
  kaiKouCount,
  piziTile,
  context,
  rules,
  capScore,
}) {
  const nonWildCounts = countsFromTiles(evalHandTiles);
  const meldCount = melds.length;

  // 收集全部非赖子牌（手牌 + 副露）
  let allHonor = true;
  let all258 = true;
  let hasAnySuit = false;
  let hasAnyHonor = false;
  let suitMask = 0;
  let checkedCount = 0;
  let hasForbiddenSpecialInTiles = false;

  const inspectId = (id, code) => {
    checkedCount += 1;
    if (code === HONGZHONG || (piziTile && code === piziTile && piziTile !== HONGZHONG)) {
      hasForbiddenSpecialInTiles = true;
    }
    if (isHonorId(id)) {
      hasAnyHonor = true;
      all258 = false;
    } else if (isSuitId(id)) {
      hasAnySuit = true;
      allHonor = false;
      const s = Math.floor(id / 9);
      suitMask |= 1 << s;
      if (!PAIR_258_ID_SET.has(id)) all258 = false;
    } else {
      allHonor = false;
      all258 = false;
    }
  };

  for (const t of evalHandTiles) {
    const id = codeToId(t);
    if (id < 0) return null;
    inspectId(id, t);
  }
  for (const ids of meldIdsList) {
    for (const { id, code } of ids) {
      inspectId(id, code);
    }
  }

  const isFengYiSe =
    checkedCount > 0 && !hasChiMeld && allHonor && !hasAnySuit && !hasForbiddenSpecialInTiles;
  const isJiangYiSe = checkedCount > 0 && !hasChiMeld && all258 && !hasAnyHonor;
  const isSevenPairsMatch =
    meldCount === 0 && isSevenPairs(nonWildCounts, { wild, allowFour: true });
  const isPengPengHu =
    !hasChiMeld && isStandardHand(nonWildCounts, meldCount, { wild, allowSequences: false });
  const isStandardAny = isStandardHand(nonWildCounts, meldCount, { wild, allowSequences: true });
  const isStandard258 = isStandardHand258(nonWildCounts, meldCount, wild);
  const canFormAnyShape = isStandardAny || isSevenPairsMatch || isFengYiSe || isJiangYiSe;

  if (!canFormAnyShape) return null;

  // 开口限制：未开口仅放行七对（当 mustKaiKou 开启时）
  if (rules.mustKaiKou !== false && kaiKouCount === 0 && !isSevenPairsMatch) {
    return null;
  }

  const isQingYiSe =
    !hasAnyHonor &&
    hasAnySuit &&
    (suitMask === 1 || suitMask === 2 || suitMask === 4) &&
    (isStandardAny || isSevenPairsMatch);

  const isQuanQiuRen =
    !context.isZimo &&
    meldCount === 4 &&
    melds.every(isKaiKouMeld) &&
    isStandardAny;

  const mainPatterns = [];
  if (isQingYiSe) mainPatterns.push({ name: '清一色', fan: 2 });
  if (isFengYiSe) mainPatterns.push({ name: '风一色', fan: 2 });
  if (isJiangYiSe) mainPatterns.push({ name: '将一色', fan: 2 });
  if (isPengPengHu) mainPatterns.push({ name: '碰碰胡', fan: 2 });
  if (isSevenPairsMatch) {
    const hasFourInHand = isHard && nonWildCounts.some((c) => c === 4);
    mainPatterns.push(
      hasFourInHand ? { name: '豪华七对', fan: 3 } : { name: '七对', fan: 2 }
    );
  }
  if (isQuanQiuRen) mainPatterns.push({ name: '全求人', fan: 2 });
  if (context.isGangShangHua) mainPatterns.push({ name: '杠上开花', fan: 2 });
  if (context.isQiangGang) mainPatterns.push({ name: '抢杠胡', fan: 2 });
  if (context.isHaiDiLaoYue) mainPatterns.push({ name: '海底捞月', fan: 2 });

  const isDaHu = mainPatterns.length > 0;
  if (!isDaHu) {
    if (!isStandard258) return null;
    mainPatterns.push({ name: '屁胡', fan: 0 });
  }

  const extraPatterns = [];
  if (isHard) {
    extraPatterns.push({ name: '硬胡', fan: 1 });
  }
  if (context.isZimo) {
    extraPatterns.push({ name: '自摸', fan: 1 });
  }
  if (kaiKouCount > 0) {
    if (rules.fanMode === 'koukou') {
      extraPatterns.push({
        name: kaiKouCount > 1 ? `口口番×${kaiKouCount}` : '口口番',
        fan: kaiKouCount,
      });
    } else {
      extraPatterns.push({ name: '开口番', fan: 1 });
    }
  }

  const gangBreakdown = calcGangBreakdown(context.bonusGangs || [], melds);
  extraPatterns.push(...gangBreakdown.patterns);

  const patterns = [...mainPatterns, ...extraPatterns];
  const fan = patterns.reduce((sum, p) => sum + p.fan, 0);
  const baseScore = Number(rules.baseScore) > 0 ? Number(rules.baseScore) : 1;
  const score = Math.min(capScore, baseScore * (2 ** fan));

  return {
    valid: true,
    isDaHu,
    isHard,
    patterns,
    mainPatterns,
    fan,
    score,
    capScore,
  };
}

export function evaluateHu(handTiles, melds = [], context = {}) {
  const rules = {
    ...DEFAULT_WUHAN_RULES,
    ...(context.rules || {}),
  };
  const baseScore = Number(rules.baseScore) > 0 ? Number(rules.baseScore) : 1;
  const capMultiplier = Number(rules.capMultiplier) > 0 ? Number(rules.capMultiplier) : 40;
  const capScore = baseScore * capMultiplier;

  if (!Array.isArray(handTiles) || handTiles.length + melds.length * 3 !== 14) {
    return { valid: false, reason: '牌数不足14张' };
  }

  const piziTile = context.piziTile || null;
  const laiziTile = context.laiziTile || (piziTile ? computeLaiziFromPizi(piziTile) : null);

  if (handTiles.includes(HONGZHONG)) {
    return { valid: false, reason: '手中有红中，需杠出后才可胡牌' };
  }
  if (piziTile && piziTile !== HONGZHONG && handTiles.includes(piziTile)) {
    return { valid: false, reason: '手中有皮子，需杠出后才可胡牌' };
  }

  const meldIdsList = [];
  for (const meld of melds) {
    const codes = getMeldTileCodes(meld);
    const parsed = [];
    for (const code of codes) {
      const id = codeToId(code);
      if (id < 0) return { valid: false, reason: '无效副露' };
      parsed.push({ id, code });
    }
    meldIdsList.push(parsed);
  }

  const hasChiMeld = melds.some((m) => m.type === 'CHI');
  const kaiKouCount = countKaiKou(melds);
  const laiziCount = laiziTile ? handTiles.filter((t) => t === laiziTile).length : 0;

  const candidates = [
    evaluateCandidate({
      evalHandTiles: handTiles,
      wild: 0,
      isHard: true,
      melds,
      meldIdsList,
      hasChiMeld,
      kaiKouCount,
      piziTile,
      context,
      rules,
      capScore,
    }),
  ];

  if (laiziCount > 0) {
    candidates.push(
      evaluateCandidate({
        evalHandTiles: handTiles.filter((t) => t !== laiziTile),
        wild: laiziCount,
        isHard: false,
        melds,
        meldIdsList,
        hasChiMeld,
        kaiKouCount,
        piziTile,
        context,
        rules,
        capScore,
      })
    );
  }

  let best = null;
  for (const c of candidates) {
    if (!c) continue;
    if (
      !best ||
      c.fan > best.fan ||
      (c.fan === best.fan && c.isHard && !best.isHard)
    ) {
      best = c;
    }
  }

  if (best) return best;

  if (rules.mustKaiKou !== false && kaiKouCount === 0) {
    return { valid: false, reason: '未开口，仅七对可门清胡牌' };
  }
  return { valid: false, reason: '未构成有效胡牌牌型（屁胡需2、5、8作将）' };
}

const BAO_PATTERN_NAMES = new Set(['清一色', '风一色', '将一色', '全求人']);

/**
 * 武汉麻将胡牌三家独立算番结算 + 金顶 + 承包（抢杠包胡 / 三口承包）。
 */
export function calculateHuPayments({
  winnerSeat,
  fromSeat,
  isZimo,
  isQiangGang,
  huEval,
  players,
  rules: rawRules = {},
}) {
  const rules = { ...DEFAULT_WUHAN_RULES, ...rawRules };
  const baseScore = Number(rules.baseScore) > 0 ? Number(rules.baseScore) : 1;
  const capMultiplier = Number(rules.capMultiplier) > 0 ? Number(rules.capMultiplier) : 40;
  const capScore = baseScore * capMultiplier;
  const fanMode = rules.fanMode === 'koukou' ? 'koukou' : 'kaikou';

  const breakdown = [];
  for (const loser of players) {
    if (!loser || loser.seat === winnerSeat) continue;
    const loserKaiKou = countKaiKou(loser.melds || []);
    const loserKaiKouFan = loserKaiKou > 0 ? (fanMode === 'koukou' ? loserKaiKou : 1) : 0;
    const loserGang = calcGangBreakdown(loser.bonusGangs || [], loser.melds || []);
    const dianPaoFan = !isZimo && !isQiangGang && loser.seat === fromSeat ? 1 : 0;

    const totalFan = huEval.fan + loserKaiKouFan + loserGang.totalFan + dianPaoFan;
    const rawScore = baseScore * (2 ** totalFan);
    const isCapped = rawScore >= capScore;
    const amount = isCapped ? capScore : rawScore;

    breakdown.push({
      seat: loser.seat,
      fan: totalFan,
      winnerFan: huEval.fan,
      loserKaiKouFan,
      loserGangFan: loserGang.totalFan,
      dianPaoFan,
      isCapped,
      isJinDing: false,
      amount,
    });
  }

  const isJinDing =
    rules.enableJinDing !== false &&
    breakdown.length === 3 &&
    breakdown.every((b) => b.isCapped);

  if (isJinDing) {
    const jinDingAmount = Math.round(capScore * 1.25);
    for (const b of breakdown) {
      b.amount = jinDingAmount;
      b.isJinDing = true;
    }
  }

  let baoSeat = null;
  let baoReason = null;
  if (rules.enableBaoHu !== false) {
    if (isQiangGang && fromSeat !== undefined && fromSeat !== winnerSeat) {
      baoSeat = fromSeat;
      baoReason = '抢杠包胡';
    } else {
      const hasBaoPattern = (huEval.mainPatterns || huEval.patterns || []).some((p) =>
        BAO_PATTERN_NAMES.has(p.name)
      );
      if (hasBaoPattern) {
        const winnerPlayer = players[winnerSeat];
        for (let s = 0; s < players.length; s += 1) {
          if (s === winnerSeat) continue;
          const feedCount = (winnerPlayer?.melds || []).filter(
            (m) => isKaiKouMeld(m) && m.fromSeat === s
          ).length;
          if (feedCount >= 3) {
            baoSeat = s;
            baoReason = '三口承包';
            break;
          }
        }
      }
    }
  }

  let payments;
  if (baoSeat !== null) {
    const totalSum = breakdown.reduce((sum, b) => sum + b.amount, 0);
    payments = [{ fromSeat: baoSeat, toSeat: winnerSeat, amount: totalSum }];
  } else {
    payments = breakdown.map((b) => ({
      fromSeat: b.seat,
      toSeat: winnerSeat,
      amount: b.amount,
    }));
  }

  const totalGain = payments.reduce((sum, x) => sum + x.amount, 0);
  return {
    payments,
    breakdown,
    isJinDing,
    baoSeat,
    baoReason,
    totalGain,
  };
}

export function getTingOptions(handTiles13, melds = [], context = {}, visibleCounts = null) {
  if (!Array.isArray(handTiles13) || handTiles13.length + melds.length * 3 !== 13) return [];
  const piziTile = context.piziTile || null;
  if (handTiles13.includes(HONGZHONG)) return [];
  if (piziTile && piziTile !== HONGZHONG && handTiles13.includes(piziTile)) return [];

  const selfCounts = countsFromTiles(handTiles13);
  for (const m of melds) {
    for (const t of getMeldTileCodes(m)) {
      const id = codeToId(t);
      if (id >= 0) selfCounts[id] += 1;
    }
  }

  const waits = [];
  for (const code of WUHAN_TILE_KINDS) {
    if (code === HONGZHONG) continue;
    if (piziTile && piziTile !== HONGZHONG && code === piziTile) continue;

    const id = codeToId(code);
    if (selfCounts[id] >= 4) continue;

    const evalRes = evaluateHu([...handTiles13, code], melds, {
      ...context,
      isZimo: false,
    });
    if (evalRes.valid) {
      const used = visibleCounts ? visibleCounts[id] : selfCounts[id];
      const remaining = Math.max(0, 4 - used);
      waits.push({
        tile: code,
        fan: evalRes.fan,
        score: evalRes.score,
        isDaHu: evalRes.isDaHu,
        isHard: evalRes.isHard,
        patterns: evalRes.patterns,
        remaining,
      });
    }
  }
  return waits;
}

export function getDiscardTingHints(handTiles14, melds = [], context = {}, visibleCounts = null) {
  if (!Array.isArray(handTiles14) || handTiles14.length + melds.length * 3 !== 14) return {};
  const piziTile = context.piziTile || null;
  const laiziTile = context.laiziTile || (piziTile ? computeLaiziFromPizi(piziTile) : null);
  const validSet = Array.isArray(context.validDiscards) ? new Set(context.validDiscards) : null;

  const seen = new Set();
  const hints = {};

  for (let i = 0; i < handTiles14.length; i += 1) {
    const tile = handTiles14[i];
    if (seen.has(tile)) continue;
    seen.add(tile);

    if (validSet && !validSet.has(tile)) continue;
    if (!validSet && (tile === HONGZHONG || (piziTile && tile === piziTile) || (laiziTile && tile === laiziTile))) {
      continue;
    }

    const remaining13 = [...handTiles14.slice(0, i), ...handTiles14.slice(i + 1)];
    const waits = getTingOptions(remaining13, melds, context, visibleCounts);
    if (waits.length > 0) {
      hints[tile] = waits;
    }
  }
  return hints;
}
