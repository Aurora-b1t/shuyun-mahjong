import crypto from 'node:crypto';
import { SUITS, codeToId, tileSuit, tileRank, countsFromTiles } from '../../tiles.js';
import { getTingOptions } from './scoring.js';

function evaluateHandShape(hand, melds, voidSuit) {
  const counts = countsFromTiles(hand);
  let score = 0;

  // Penalize remaining void-suit tiles heavily
  if (voidSuit) {
    for (let i = 0; i < hand.length; i += 1) {
      if (tileSuit(hand[i]) === voidSuit) score -= 80;
    }
  }

  // Suit distribution for QingYiSe potential
  const suitCounts = [0, 0, 0];
  for (let id = 0; id < 27; id += 1) {
    suitCounts[Math.floor(id / 9)] += counts[id];
  }
  const maxSuitCount = Math.max(...suitCounts);
  if (maxSuitCount >= 9) score += 28;
  else if (maxSuitCount >= 7) score += 12;

  // Seven Pairs potential if no melds
  let pairCount = 0;
  for (let id = 0; id < 27; id += 1) {
    if (counts[id] >= 2) pairCount += Math.floor(counts[id] / 2);
  }
  if (melds.length === 0 && pairCount >= 4) {
    score += pairCount * 16;
  }

  // Greedy meld + proto-meld extraction
  const work = Int8Array.from(counts);
  let setsFound = 0;
  let pairsFound = 0;

  // Extract triplets
  for (let id = 0; id < 27; id += 1) {
    if (work[id] >= 3) {
      work[id] -= 3;
      setsFound += 1;
      score += 32;
    }
  }

  // Extract sequences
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

  // Remaining pairs
  for (let id = 0; id < 27; id += 1) {
    if (work[id] >= 2) {
      work[id] -= 2;
      pairsFound += 1;
      score += 15;
    }
  }

  // Taatsu (2-tile proto-sequences) & edge penalties
  for (let s = 0; s < 3; s += 1) {
    const base = s * 9;
    for (let r = 0; r < 9; r += 1) {
      const id = base + r;
      if (work[id] <= 0) continue;
      if (r <= 7 && work[id + 1] > 0) {
        // 12 or 89 edge wait vs ryanmen 23..78
        score += r === 0 || r === 7 ? 6 : 12;
      }
      if (r <= 6 && work[id + 2] > 0) {
        // Kanchan (e.g. 2-4)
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

export function chooseSwapThree(hand, level = 'normal') {
  const bySuit = { W: [], T: [], B: [] };
  for (const t of hand) {
    const s = tileSuit(t);
    if (bySuit[s]) bySuit[s].push(t);
  }

  const eligible = SUITS.filter((s) => bySuit[s].length >= 3);
  eligible.sort((a, b) => {
    const lenDiff = bySuit[a].length - bySuit[b].length;
    if (lenDiff !== 0) return lenDiff;
    return evaluateHandShape(bySuit[a], [], null) - evaluateHandShape(bySuit[b], [], null);
  });

  const chosenSuit = eligible[0];
  const suitTiles = [...bySuit[chosenSuit]];

  if (level === 'easy' && suitTiles.length > 3) {
    // Pick 3 loosely sorted tiles
    return suitTiles.slice(0, 3);
  }

  // Score each tile's local synergy in this suit; discard 3 lowest-synergy tiles
  const counts = countsFromTiles(suitTiles);
  const scored = suitTiles.map((t, idx) => {
    const id = codeToId(t);
    const rank = tileRank(t);
    let syn = (counts[id] - 1) * 5;
    if (rank > 1 && counts[id - 1] > 0) syn += 3;
    if (rank < 9 && counts[id + 1] > 0) syn += 3;
    if (rank > 2 && counts[id - 2] > 0) syn += 1;
    if (rank < 8 && counts[id + 2] > 0) syn += 1;
    return { t, idx, syn };
  });

  scored.sort((a, b) => a.syn - b.syn || a.idx - b.idx);
  return scored.slice(0, 3).map((x) => x.t);
}

export function chooseDingQue(hand, level = 'normal') {
  const bySuit = { W: [], T: [], B: [] };
  for (const t of hand) {
    const s = tileSuit(t);
    if (bySuit[s]) bySuit[s].push(t);
  }

  const scored = SUITS.map((s) => {
    const list = bySuit[s];
    const shape = list.length === 0 ? -100 : evaluateHandShape(list, [], null);
    return {
      suit: s,
      score: list.length * 20 + shape * 0.5,
    };
  });

  scored.sort((a, b) => a.score - b.score);
  if (level === 'easy' && scored[0].score > 0 && crypto.randomInt(0, 5) === 0) {
    return scored[1].suit;
  }
  return scored[0].suit;
}

export function chooseClaimAction(view, level = 'normal') {
  const actions = view.validActions || [];
  if (actions.length === 0) return { type: 'PASS' };

  // Always take HU
  const hu = actions.find((a) => a.type === 'HU');
  if (hu) return { type: 'HU' };

  const self = view.players[view.mySeat];
  const melds = self.melds || [];
  const hand = self.hand || [];
  const voidSuit = self.voidSuit;

  const mingGang = actions.find((a) => a.type === 'MING_GANG');
  if (mingGang && view.remainingWall > 0) {
    if (level === 'easy') {
      return { type: 'MING_GANG' };
    }
    const baseWaits =
      hand.length + melds.length * 3 === 13
        ? getTingOptions(hand, melds, voidSuit, null, view.rules)
        : [];
    const remaining = hand.filter((t) => t !== mingGang.tile);
    const afterMelds = [...melds, { type: 'MING_GANG', tile: mingGang.tile }];
    const afterWaits = getTingOptions(remaining, afterMelds, voidSuit, null, view.rules);
    if (baseWaits.length === 0 || afterWaits.length >= baseWaits.length) {
      return { type: 'MING_GANG' };
    }
  }

  const peng = actions.find((a) => a.type === 'PENG');
  if (peng) {
    if (level === 'easy') {
      return { type: 'PENG' };
    }
    // Avoid breaking Seven Pairs if already >= 5 pairs with 0 melds
    if (melds.length === 0) {
      const counts = countsFromTiles(hand);
      let pairs = 0;
      for (let i = 0; i < 27; i += 1) {
        if (counts[i] >= 2) pairs += Math.floor(counts[i] / 2);
      }
      if (pairs >= 5) return { type: 'PASS' };
    }

    const beforeScore = evaluateHandShape(hand, melds, voidSuit);
    // Simulate removing 2 tiles and adding Peng + discarding worst remaining
    const afterHand = [...hand];
    for (let k = 0; k < 2; k += 1) {
      const idx = afterHand.indexOf(peng.tile);
      if (idx !== -1) afterHand.splice(idx, 1);
    }
    const afterMelds = [...melds, { type: 'PENG', tile: peng.tile }];

    // Check if Peng immediately enables Ting after 1 discard
    let bestAfter = -Infinity;
    for (let i = 0; i < afterHand.length; i += 1) {
      const sub = [...afterHand.slice(0, i), ...afterHand.slice(i + 1)];
      const waits = getTingOptions(sub, afterMelds, voidSuit, null, view.rules);
      let s = evaluateHandShape(sub, afterMelds, voidSuit);
      if (waits.length > 0) s += 120 + waits.length * 10;
      if (s > bestAfter) bestAfter = s;
    }

    if (bestAfter >= beforeScore + 5) {
      return { type: 'PENG' };
    }
  }

  return { type: 'PASS' };
}

export function chooseTurnAction(view, level = 'normal') {
  const actions = view.validActions || [];
  const hu = actions.find((a) => a.type === 'HU');
  if (hu) return { type: 'HU' };

  const self = view.players[view.mySeat];
  const hand = self.hand || [];
  const melds = self.melds || [];
  const voidSuit = self.voidSuit;

  // Consider AnGang / BuGang
  const anGang = actions.find((a) => a.type === 'AN_GANG');
  if (anGang && view.remainingWall > 0) {
    if (level === 'easy' || melds.length > 0) {
      return { type: 'AN_GANG', tile: anGang.tile };
    }
    const counts = countsFromTiles(hand);
    let pairs = 0;
    for (let i = 0; i < 27; i += 1) {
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

  const validDiscards = view.validDiscards || [];
  if (validDiscards.length === 0) return { type: 'DISCARD', tile: hand[0] };
  if (validDiscards.length === 1) return { type: 'DISCARD', tile: validDiscards[0] };

  // If void-suit tiles are forced, pick one
  if (voidSuit && tileSuit(validDiscards[0]) === voidSuit) {
    // Discard middle/isolated void tiles or duplicates
    return { type: 'DISCARD', tile: validDiscards[0] };
  }

  // If any discard achieves Ting, choose best Ting discard
  const tingHints = view.tingHints || {};
  const tingEntries = Object.entries(tingHints);
  if (tingEntries.length > 0 && level !== 'easy') {
    let bestTile = tingEntries[0][0];
    let bestVal = -Infinity;
    for (const [tile, waits] of tingEntries) {
      const val = waits.reduce(
        (sum, w) => sum + Math.max(0.2, w.remaining) * (1 + w.fan * 0.6),
        0
      );
      if (val > bestVal) {
        bestVal = val;
        bestTile = tile;
      }
    }
    return { type: 'DISCARD', tile: bestTile };
  }

  // Count visible discards for safety heuristic on 'hard'
  const discardFreq = {};
  if (level === 'hard') {
    for (const pl of view.players) {
      for (const d of pl.discards || []) {
        discardFreq[d] = (discardFreq[d] || 0) + 1;
      }
    }
  }

  // Evaluate remaining 13 tiles for each candidate discard
  let bestTile = validDiscards[0];
  let bestScore = -Infinity;

  for (const candidate of validDiscards) {
    const idx = hand.indexOf(candidate);
    if (idx === -1) continue;
    const rem = [...hand.slice(0, idx), ...hand.slice(idx + 1)];
    let score = evaluateHandShape(rem, melds, voidSuit);

    if (tingHints[candidate]) {
      score += 150 + tingHints[candidate].length * 12;
    }

    if (level === 'hard' && view.remainingWall < 30) {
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

/**
 * 房间层调用的自动操作入口（人机 / 托管 / 超时）。
 * @param {import('./round.js').SichuanMahjongRound} round
 * @param {number[]} targetSeats 需要自动操作的座位
 * @param {(seat: number) => string} levelOf 返回座位的人机难度
 * @returns {boolean} 是否改变了牌局状态
 */
export function runAutoStep(round, targetSeats, levelOf = () => 'normal') {
  const r = round;
  if (!r || r.phase === 'FINISHED') return false;

  let mutated = false;

  if (r.phase === 'SWAP_THREE') {
    for (const s of targetSeats) {
      if (r.swapSubmissions[s] !== null) continue;
      const pick = chooseSwapThree(r.players[s].hand, levelOf(s));
      if (r.submitSwapThree(s, pick).ok) mutated = true;
    }
  } else if (r.phase === 'DING_QUE') {
    for (const s of targetSeats) {
      if (r.dingQueSubmissions[s] !== null) continue;
      const suit = chooseDingQue(r.players[s].hand, levelOf(s));
      if (r.submitDingQue(s, suit).ok) mutated = true;
    }
  } else if (r.phase === 'PLAYING') {
    if (r.subPhase === 'TURN_ACTION' || r.subPhase === 'DISCARD_ONLY') {
      const s = targetSeats[0];
      if (s === r.currentTurnSeat) {
        const view = r.getPlayerView(s);
        const action = chooseTurnAction(view, levelOf(s));
        if (r.performAction(s, action).ok) mutated = true;
      }
    } else if (r.subPhase === 'CLAIM_DISCARD' || r.subPhase === 'CLAIM_QIANG_GANG') {
      for (const s of targetSeats) {
        if (r.phase !== 'PLAYING') break;
        if (r.subPhase !== 'CLAIM_DISCARD' && r.subPhase !== 'CLAIM_QIANG_GANG') break;
        const view = r.getPlayerView(s);
        if (view.validActions.length === 0) continue;
        const action = chooseClaimAction(view, levelOf(s));
        if (r.performAction(s, action).ok) mutated = true;
      }
    }
  }

  return mutated;
}
