import crypto from 'node:crypto';
import {
  HAND_KIND_COUNT,
  SUIT_ID_COUNT,
  codeToId,
  countsFromTiles,
  isHonorId,
  isSuitId,
} from '../../tiles.js';
import { HONGZHONG, countKaiKou, getTingOptions } from './scoring.js';

const PAIR_258_IDS = new Set(['W2', 'W5', 'W8', 'T2', 'T5', 'T8', 'B2', 'B5', 'B8'].map(codeToId));

function evaluateHandShape(hand, melds, laiziTile, piziTile) {
  let laiziCount = 0;
  const normalTiles = [];
  for (const t of hand) {
    if (laiziTile && t === laiziTile) {
      laiziCount += 1;
    } else if (t !== HONGZHONG && t !== piziTile) {
      normalTiles.push(t);
    }
  }

  const counts = countsFromTiles(normalTiles);
  let score = laiziCount * 45;

  // 花色分布（清一色 / 风一色 / 将一色 倾向）
  const suitCounts = [0, 0, 0];
  let honorCount = 0;
  let count258 = 0;
  let has258Pair = false;
  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    const c = counts[id];
    if (c === 0) continue;
    if (isSuitId(id)) {
      suitCounts[Math.floor(id / 9)] += c;
      if (PAIR_258_IDS.has(id)) {
        count258 += c;
        if (c >= 2) has258Pair = true;
      }
    } else if (isHonorId(id)) {
      honorCount += c;
    }
  }

  const maxSuitCount = Math.max(...suitCounts);
  if (maxSuitCount >= 9) score += 24;
  else if (maxSuitCount >= 7) score += 10;
  if (honorCount >= 8) score += 18;
  if (melds.every((m) => m.type !== 'CHI') && count258 >= 7) score += 16;
  if (has258Pair) score += 14;

  // 七对倾向
  let pairCount = 0;
  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    if (counts[id] >= 2) pairCount += Math.floor(counts[id] / 2);
  }
  if (melds.length === 0 && pairCount >= 4) {
    score += pairCount * 15;
  }

  // 贪心拆面子与搭子
  const work = Int8Array.from(counts);
  let setsFound = 0;
  let pairsFound = 0;

  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    if (work[id] >= 3) {
      work[id] -= 3;
      setsFound += 1;
      score += 32;
    }
  }

  for (let s = 0; s < 3; s += 1) {
    const base = s * 9;
    for (let r = 0; r <= 6; r += 1) {
      const id = base + r;
      while (work[id] > 0 && work[id + 1] > 0 && work[id + 2] > 0) {
        work[id] -= 1;
        work[id + 1] -= 1;
        work[id + 2] -= 1;
        setsFound += 1;
        score += 28;
      }
    }
  }

  for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
    if (work[id] >= 2) {
      work[id] -= 2;
      pairsFound += 1;
      score += PAIR_258_IDS.has(id) ? 22 : 15;
    }
  }

  for (let id = SUIT_ID_COUNT; id < HAND_KIND_COUNT; id += 1) {
    if (work[id] > 0) {
      // 孤张字牌无法组顺子，略微减分以鼓励先打单风字
      score -= work[id] * 6;
    }
  }

  for (let s = 0; s < 3; s += 1) {
    const base = s * 9;
    for (let r = 0; r < 9; r += 1) {
      const id = base + r;
      if (work[id] <= 0) continue;
      if (r <= 7 && work[id + 1] > 0) {
        score += r === 0 || r === 7 ? 6 : 12;
      }
      if (r <= 6 && work[id + 2] > 0) {
        score += 5;
      }
      if (r === 0 || r === 8) {
        score -= 2;
      }
    }
  }

  score += setsFound * 4 + Math.min(pairsFound, 2) * 3;
  return score;
}

function bestDiscardScoreAfterMeld(handAfter, meldsAfter, ctx) {
  let best = -Infinity;
  for (let i = 0; i < handAfter.length; i += 1) {
    const t = handAfter[i];
    if (t === HONGZHONG || t === ctx.piziTile || t === ctx.laiziTile) continue;
    const sub = [...handAfter.slice(0, i), ...handAfter.slice(i + 1)];
    const waits = getTingOptions(sub, meldsAfter, ctx);
    let s = evaluateHandShape(sub, meldsAfter, ctx.laiziTile, ctx.piziTile);
    if (waits.length > 0) s += 120 + waits.length * 10;
    if (s > best) best = s;
  }
  return best;
}

export function chooseClaimAction(view, level = 'normal') {
  const actions = view.validActions || [];
  if (actions.length === 0) return { type: 'PASS' };

  const hu = actions.find((a) => a.type === 'HU');
  if (hu) return { type: 'HU' };

  const self = view.players[view.mySeat];
  const melds = self.melds || [];
  const hand = self.hand || [];
  const kaiKou = countKaiKou(melds);
  const mustKaiKou = view.rules?.mustKaiKou !== false;
  const ctx = {
    bonusGangs: self.bonusGangs || [],
    piziTile: view.piziTile,
    laiziTile: view.laiziTile,
    rules: view.rules,
  };

  const mingGang = actions.find((a) => a.type === 'MING_GANG');
  if (mingGang && view.remainingWall > 0) {
    if (level === 'easy' || (mustKaiKou && kaiKou === 0)) {
      return { type: 'MING_GANG' };
    }
    const baseWaits =
      hand.length + melds.length * 3 === 13 ? getTingOptions(hand, melds, ctx) : [];
    const remaining = hand.filter((t) => t !== mingGang.tile);
    const afterMelds = [...melds, { type: 'MING_GANG', tile: mingGang.tile }];
    const afterWaits = getTingOptions(remaining, afterMelds, ctx);
    if (baseWaits.length === 0 || afterWaits.length >= baseWaits.length) {
      return { type: 'MING_GANG' };
    }
  }

  // 检查七对保护（若至少 5 对子且无需强制开口或准备做七对，不轻易拆对）
  let pairs = 0;
  if (melds.length === 0) {
    const counts = countsFromTiles(hand);
    for (let i = 0; i < HAND_KIND_COUNT; i += 1) {
      if (counts[i] >= 2) pairs += Math.floor(counts[i] / 2);
    }
    if (pairs >= 5) return { type: 'PASS' };
  }

  const beforeScore = evaluateHandShape(hand, melds, view.laiziTile, view.piziTile);
  const threshold = mustKaiKou && kaiKou === 0 ? -8 : 4;

  const peng = actions.find((a) => a.type === 'PENG');
  let pengGain = -Infinity;
  if (peng) {
    if (level === 'easy') return { type: 'PENG' };
    const afterHand = [...hand];
    for (let k = 0; k < 2; k += 1) {
      const idx = afterHand.indexOf(peng.tile);
      if (idx !== -1) afterHand.splice(idx, 1);
    }
    const afterMelds = [...melds, { type: 'PENG', tile: peng.tile }];
    pengGain = bestDiscardScoreAfterMeld(afterHand, afterMelds, ctx) - beforeScore;
  }

  const chiOpts = actions.filter((a) => a.type === 'CHI');
  let bestChi = null;
  let bestChiGain = -Infinity;
  if (chiOpts.length > 0) {
    if (level === 'easy') {
      return { type: 'CHI', useTiles: chiOpts[0].useTiles };
    }
    for (const opt of chiOpts) {
      const afterHand = [...hand];
      for (const u of opt.useTiles) {
        const idx = afterHand.indexOf(u);
        if (idx !== -1) afterHand.splice(idx, 1);
      }
      const afterMelds = [...melds, { type: 'CHI', tile: opt.tile, tiles: opt.tiles }];
      const gain = bestDiscardScoreAfterMeld(afterHand, afterMelds, ctx) - beforeScore;
      if (gain > bestChiGain) {
        bestChiGain = gain;
        bestChi = opt;
      }
    }
  }

  if (peng && pengGain >= threshold && pengGain >= bestChiGain) {
    return { type: 'PENG' };
  }
  if (bestChi && bestChiGain >= threshold) {
    return { type: 'CHI', useTiles: bestChi.useTiles };
  }

  return { type: 'PASS' };
}

export function chooseTurnAction(view, level = 'normal') {
  const actions = view.validActions || [];
  const hu = actions.find((a) => a.type === 'HU');
  if (hu) return { type: 'HU' };

  // 红中杠与皮子杠在牌墙非空时必须/优先杠出
  const hzGang = actions.find((a) => a.type === 'HONGZHONG_GANG');
  if (hzGang) return { type: 'HONGZHONG_GANG', tile: hzGang.tile };
  const pzGang = actions.find((a) => a.type === 'PIZI_GANG');
  if (pzGang) return { type: 'PIZI_GANG', tile: pzGang.tile };

  const self = view.players[view.mySeat];
  const hand = self.hand || [];
  const melds = self.melds || [];
  const validDiscards = view.validDiscards || [];

  const anGang = actions.find((a) => a.type === 'AN_GANG');
  if (anGang && view.remainingWall > 0) {
    if (level === 'easy' || melds.length > 0) {
      return { type: 'AN_GANG', tile: anGang.tile };
    }
    const counts = countsFromTiles(hand);
    let pairs = 0;
    for (let i = 0; i < HAND_KIND_COUNT; i += 1) {
      if (counts[i] >= 2) pairs += Math.floor(counts[i] / 2);
    }
    if (pairs < 6) {
      return { type: 'AN_GANG', tile: anGang.tile };
    }
  }

  const buGang = actions.find((a) => a.type === 'BU_GANG');
  if (buGang && view.remainingWall > 0) {
    return { type: 'BU_GANG', tile: buGang.tile };
  }

  const lzGang = actions.find((a) => a.type === 'LAIZI_GANG');
  if (lzGang && view.remainingWall > 0) {
    const laiziCnt = view.laiziTile ? hand.filter((t) => t === view.laiziTile).length : 0;
    const hasTing = Object.keys(view.tingHints || {}).length > 0;
    if (
      validDiscards.length === 0 ||
      (laiziCnt >= 3 && !hasTing) ||
      (level === 'easy' && laiziCnt >= 2 && crypto.randomInt(0, 2) === 0)
    ) {
      return { type: 'LAIZI_GANG', tile: lzGang.tile };
    }
  }

  if (validDiscards.length === 0) {
    if (actions.length > 0) {
      const a = actions[0];
      return a.tile ? { type: a.type, tile: a.tile } : { type: a.type };
    }
    return { type: 'DISCARD', tile: hand[0] };
  }
  if (validDiscards.length === 1) {
    return { type: 'DISCARD', tile: validDiscards[0] };
  }

  const tingHints = view.tingHints || {};
  const tingEntries = Object.entries(tingHints);
  if (tingEntries.length > 0 && level !== 'easy') {
    let bestTile = tingEntries[0][0];
    let bestVal = -Infinity;
    for (const [tile, waits] of tingEntries) {
      const val = waits.reduce(
        (sum, w) => sum + Math.max(0.2, w.remaining) * (1 + w.fan * 0.5),
        0
      );
      if (val > bestVal) {
        bestVal = val;
        bestTile = tile;
      }
    }
    return { type: 'DISCARD', tile: bestTile };
  }

  const discardFreq = {};
  if (level === 'hard') {
    for (const pl of view.players) {
      for (const d of pl.discards || []) {
        discardFreq[d] = (discardFreq[d] || 0) + 1;
      }
    }
  }

  let bestTile = validDiscards[0];
  let bestScore = -Infinity;

  for (const candidate of validDiscards) {
    const idx = hand.indexOf(candidate);
    if (idx === -1) continue;
    const rem = [...hand.slice(0, idx), ...hand.slice(idx + 1)];
    let score = evaluateHandShape(rem, melds, view.laiziTile, view.piziTile);

    if (tingHints[candidate]) {
      score += 150 + tingHints[candidate].length * 12;
    }
    if (level === 'hard' && view.remainingWall < 35) {
      score += (discardFreq[candidate] || 0) * 6;
    }
    if (level === 'easy') {
      score += crypto.randomInt(-8, 9);
    }

    if (score > bestScore) {
      bestScore = score;
      bestTile = candidate;
    }
  }

  return { type: 'DISCARD', tile: bestTile };
}

export function runAutoStep(round, targetSeats, levelOf = () => 'normal') {
  const r = round;
  if (!r || r.phase === 'FINISHED') return false;

  let mutated = false;

  if (r.phase === 'PLAYING') {
    if (r.subPhase === 'TURN_ACTION' || r.subPhase === 'DISCARD_ONLY') {
      const s = targetSeats[0];
      if (s === r.currentTurnSeat) {
        const view = r.getPlayerView(s);
        if ((view.validActions || []).length > 0) {
          const action = chooseTurnAction(view, levelOf(s));
          let res = r.performAction(s, action);
          if (!res.ok) {
            // 兜底：保证托管/人机绝不卡死
            const fallback = view.validActions.find((a) => a.type !== 'DISCARD');
            if (fallback) {
              res = r.performAction(s, fallback.tile ? { type: fallback.type, tile: fallback.tile } : { type: fallback.type });
            } else if (view.validDiscards?.length > 0) {
              res = r.performAction(s, { type: 'DISCARD', tile: view.validDiscards[0] });
            }
          }
          if (res.ok) mutated = true;
        }
      }
    } else if (r.subPhase === 'CLAIM_DISCARD' || r.subPhase === 'CLAIM_QIANG_GANG') {
      for (const s of targetSeats) {
        if (r.phase !== 'PLAYING') break;
        if (r.subPhase !== 'CLAIM_DISCARD' && r.subPhase !== 'CLAIM_QIANG_GANG') break;
        const view = r.getPlayerView(s);
        if (view.validActions.length === 0) continue;
        const action = chooseClaimAction(view, levelOf(s));
        let res = r.performAction(s, action);
        if (!res.ok) {
          res = r.performAction(s, { type: 'PASS' });
        }
        if (res.ok) mutated = true;
      }
    }
  }

  return mutated;
}
