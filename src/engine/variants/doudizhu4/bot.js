import { sortCards } from '../../cards.js';
import {
  RANK_BJ,
  RANK_RJ,
  RANK_TWO,
  STRAIGHT_MAX_RANK,
  classifyHand,
  findBeatingMoves,
  groupHandByRank,
} from './patterns.js';

/**
 * 四人斗地主（两副牌 108 张）智能人机与托管决策。
 * 针对 25~33 张手牌、多级 4~8 炸弹、四王天王炸以及 1v3 农民协防特点做了专门调优。
 */

function evaluateHandStrength(hand) {
  const byRank = groupHandByRank(hand);
  let score = 0;

  const bj = byRank.get(RANK_BJ)?.length || 0;
  const rj = byRank.get(RANK_RJ)?.length || 0;
  if (bj === 2 && rj === 2) {
    score += 14;
  } else {
    score += rj * 3.8 + bj * 2.6;
    if (rj === 2) score += 2.2;
    if (bj === 2) score += 1.5;
  }

  const twos = byRank.get(RANK_TWO)?.length || 0;
  score += twos * 1.9;
  const aces = byRank.get(14)?.length || 0;
  score += aces * 0.75;

  let singles = 0;
  let bombCount = 0;
  for (const [r, cards] of byRank.entries()) {
    if (r >= RANK_BJ) continue;
    if (cards.length >= 4) {
      bombCount += 1;
      score += 3.6 + (cards.length - 4) * 2.6 + (r >= 12 ? 1.1 : 0);
    } else if (cards.length === 3 && r >= 10) {
      score += 0.9;
    } else if (cards.length === 1 && r <= 10) {
      singles += 1;
    }
  }
  score -= Math.max(0, singles - 4) * 0.6;
  if (bombCount >= 3) score += 2.4;

  return score;
}

export function chooseBid(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  let strength = evaluateHandStrength(hand);
  if (level === 'easy') strength += (Math.random() - 0.5) * 6;
  else if (level === 'normal') strength += (Math.random() - 0.5) * 2;

  if (round.rules.bidMode !== 'score') {
    if (round.subPhase === 'CALL_LANDLORD') {
      return strength >= 13.5 ? { type: 'CALL' } : { type: 'PASS_BID' };
    }
    const robThreshold = 16.5 + (round.robCount || 0) * 2.4;
    return strength >= robThreshold ? { type: 'ROB' } : { type: 'PASS_BID' };
  }

  const minBid = round.highestBid + 1;
  let want = 0;
  if (strength >= 21) want = 3;
  else if (strength >= 16.5) want = 2;
  else if (strength >= 12.5) want = 1;

  if (want >= minBid && want <= 3) {
    return { type: 'BID', score: want };
  }
  return { type: 'PASS_BID' };
}

export function chooseDouble(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  const strength = evaluateHandStrength(hand);
  const isLandlord = seat === round.landlordSeat;
  const threshold = isLandlord ? 23 : 18;
  const jitter = level === 'easy' ? (Math.random() - 0.5) * 5 : 0;
  return strength + jitter >= threshold ? { type: 'DOUBLE' } : { type: 'NO_DOUBLE' };
}

function isBombOrRocket(pattern) {
  return pattern && (pattern.type === 'BOMB' || pattern.type === 'ROCKET');
}

function estimateTurns(cards) {
  if (cards.length === 0) return 0;
  const byRank = groupHandByRank(cards);
  const counts = new Map();
  for (const [r, arr] of byRank.entries()) counts.set(r, arr.length);

  let turns = 0;
  // 1. 四王天王炸
  if (counts.get(RANK_BJ) === 2 && counts.get(RANK_RJ) === 2) {
    counts.delete(RANK_BJ);
    counts.delete(RANK_RJ);
    turns += 1;
  }
  // 2. 4~8 张炸弹
  for (const [r, c] of [...counts.entries()]) {
    if (r <= RANK_TWO && c >= 4) {
      counts.delete(r);
      turns += 1;
    }
  }
  // 3. 贪心扣连对与顺子
  let found = true;
  while (found) {
    found = false;
    const avail = [...counts.keys()]
      .filter((r) => r <= STRAIGHT_MAX_RANK && (counts.get(r) || 0) >= 1)
      .sort((a, b) => a - b);
    for (let i = 0; i < avail.length; i += 1) {
      let j = i;
      while (j + 1 < avail.length && avail[j + 1] === avail[j] + 1) j += 1;
      if (j - i + 1 >= 5) {
        for (let k = i; k <= j; k += 1) {
          const r = avail[k];
          const next = counts.get(r) - 1;
          if (next <= 0) counts.delete(r);
          else counts.set(r, next);
        }
        turns += 1;
        found = true;
        break;
      }
      i = j;
    }
  }
  // 4. 统计三张 / 对子 / 单张（标准四人三张带对）
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (const c of counts.values()) {
    if (c === 3) triples += 1;
    else if (c === 2) pairs += 1;
    else if (c === 1) singles += 1;
  }
  const pairWingsUsed = Math.min(triples, pairs);
  turns += triples + (pairs - pairWingsUsed) + singles;
  return turns;
}

function chooseLeadMove(round, seat, level) {
  const hand = round.players[seat].hand;
  const sortedHand = sortCards(hand, { descending: true });

  const whole = classifyHand(sortedHand, round.rules, null);
  if (whole) return { type: 'PLAY', cards: sortedHand };

  const byRank = groupHandByRank(hand);
  const ranks = [...byRank.keys()].sort((a, b) => a - b);

  const isLandlord = seat === round.landlordSeat;
  const nextSeat = (seat + 1) % 4;
  const nextIsTeammate = !isLandlord && nextSeat !== round.landlordSeat;
  const nextCount = round.players[nextSeat].hand.length;
  const oppMinCount = Math.min(
    ...round.players
      .filter((p) => p.seat !== seat && (isLandlord || p.seat === round.landlordSeat))
      .map((p) => p.hand.length)
  );

  // 下家农民报单/报双时优先喂小牌送队友走
  if (level !== 'easy' && nextIsTeammate && nextCount === 1) {
    const smallest = ranks.find((r) => byRank.get(r).length === 1) ?? ranks[0];
    return { type: 'PLAY', cards: [byRank.get(smallest)[0]] };
  }
  if (level !== 'easy' && nextIsTeammate && nextCount === 2) {
    const smallestPair = ranks.find((r) => byRank.get(r).length === 2);
    if (smallestPair !== undefined) return { type: 'PLAY', cards: byRank.get(smallestPair) };
  }

  const candidates = [];
  const seen = new Set();
  const pushCand = (cards) => {
    const s = sortCards(cards, { descending: true });
    const k = s.join(',');
    if (seen.has(k)) return;
    const pat = classifyHand(s, round.rules, null);
    if (!pat) return;
    seen.add(k);
    candidates.push({ cards: s, pattern: pat });
  };

  for (const h of findBeatingMoves(hand, null, round.rules)) pushCand(h.cards);

  for (const r of ranks) {
    const arr = byRank.get(r);
    if (arr.length === 1) pushCand([arr[0]]);
    if (arr.length === 2) pushCand(arr);
    if (arr.length === 3 && r <= RANK_TWO) {
      pushCand(arr);
      const pairWing = ranks.find((x) => x !== r && byRank.get(x).length === 2 && x < RANK_TWO);
      if (pairWing !== undefined) pushCand([...arr, ...byRank.get(pairWing)]);
      if (round.rules.wingRule === 'classic') {
        const singleWing = ranks.find((x) => x !== r && byRank.get(x).length === 1 && x < RANK_TWO);
        if (singleWing !== undefined) pushCand([...arr, byRank.get(singleWing)[0]]);
      }
    }
  }
  if (candidates.length === 0) {
    for (const r of ranks) pushCand(byRank.get(r));
    if ((byRank.get(RANK_BJ)?.length || 0) === 2 && (byRank.get(RANK_RJ)?.length || 0) === 2) {
      pushCand([...byRank.get(RANK_RJ), ...byRank.get(RANK_BJ)]);
    }
  }

  if (level === 'easy') {
    const nonBombs = candidates.filter((c) => !isBombOrRocket(c.pattern));
    const pool = nonBombs.length > 0 ? nonBombs : candidates;
    const pick = pool[Math.floor(Math.random() * Math.min(3, pool.length))];
    return { type: 'PLAY', cards: pick.cards };
  }

  let best = candidates[0];
  let bestScore = -Infinity;
  const oppDangerSingle = oppMinCount === 1;
  const oppDangerPair = oppMinCount === 2;

  for (const cand of candidates) {
    const p = cand.pattern;
    const usedSet = new Set(cand.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);

    let sc = -remTurns * 14 + cand.cards.length * 2.2;
    if (isBombOrRocket(p)) {
      sc -= remTurns <= 1 ? -16 : 45 + ((p.bombSize || 4) - 4) * 6;
    }
    if (['STRAIGHT', 'PAIR_STRAIGHT', 'AIRPLANE', 'AIRPLANE_SINGLES', 'AIRPLANE_PAIRS'].includes(p.type)) {
      sc += 10;
    } else if (p.type === 'TRIPLE_PAIR' || p.type === 'TRIPLE_SINGLE') {
      sc += 7;
    }

    sc -= p.mainRank * 0.85;
    if (oppDangerSingle && p.type === 'SINGLE') {
      sc -= 18;
      sc += p.mainRank * 1.6;
    }
    if (oppDangerPair && p.type === 'PAIR') {
      sc -= 12;
      sc += p.mainRank * 1.2;
    }
    if (level === 'hard' && remTurns === 1 && classifyHand(rem, round.rules, null)) {
      sc += 14;
    }

    if (sc > bestScore) {
      bestScore = sc;
      best = cand;
    }
  }

  return { type: 'PLAY', cards: best.cards };
}

function chooseFollowMove(round, seat, level) {
  const hand = round.players[seat].hand;
  const lastPlay = round.lastPlay;
  const moves = findBeatingMoves(hand, lastPlay.pattern, round.rules);

  if (moves.length === 0) return { type: 'PASS' };

  const winningMove = moves.find((m) => m.cards.length === hand.length);
  if (winningMove) return { type: 'PLAY', cards: winningMove.cards };

  const isLandlord = seat === round.landlordSeat;
  const lastSeat = lastPlay.seat;
  const lastIsTeammate = !isLandlord && lastSeat !== round.landlordSeat;
  const lastSeatRemaining = round.players[lastSeat].hand.length;
  const oppSeats = round.players.filter((p) => p.seat !== seat && (isLandlord || p.seat === round.landlordSeat));
  const oppMinCount = Math.min(...oppSeats.map((p) => p.hand.length));

  // 农民三人协同：队友出大牌/炸弹或快走完时主动让过
  if (lastIsTeammate && level !== 'easy') {
    if (lastSeatRemaining <= 4) return { type: 'PASS' };
    if (isBombOrRocket(lastPlay.pattern)) return { type: 'PASS' };
    if (lastPlay.pattern.mainRank >= 12 || lastPlay.cards.length >= 4) return { type: 'PASS' };
  }

  const regularMoves = moves.filter((m) => !isBombOrRocket(m.pattern));
  const bombMoves = moves.filter((m) => isBombOrRocket(m.pattern));

  if (level === 'easy') {
    if (regularMoves.length > 0) return { type: 'PLAY', cards: regularMoves[0].cards };
    if (bombMoves.length > 0 && (oppMinCount <= 5 || Math.random() < 0.3)) {
      return { type: 'PLAY', cards: bombMoves[0].cards };
    }
    return { type: 'PASS' };
  }

  const curTurns = estimateTurns(hand);

  if (regularMoves.length > 0) {
    let best = null;
    let bestScore = -Infinity;
    for (const m of regularMoves) {
      const usedSet = new Set(m.cards);
      const rem = hand.filter((c) => !usedSet.has(c));
      const nextTurns = estimateTurns(rem);
      const turnDelta = nextTurns - curTurns;

      let sc = -turnDelta * 12 - m.pattern.mainRank * 0.8;
      if (oppMinCount === 1 && lastPlay.pattern.type === 'SINGLE') sc += m.pattern.mainRank * 1.4;
      if (nextTurns <= 1) sc += 20;
      if (sc > bestScore) {
        bestScore = sc;
        best = m;
      }
    }

    if (lastIsTeammate && bestScore < -10) return { type: 'PASS' };
    if (!lastIsTeammate && oppMinCount > 7 && best) {
      const usedSet = new Set(best.cards);
      const rem = hand.filter((c) => !usedSet.has(c));
      if (estimateTurns(rem) - curTurns >= 2 && best.pattern.mainRank >= RANK_TWO) {
        return { type: 'PASS' };
      }
    }
    if (best) return { type: 'PLAY', cards: best.cards };
  }

  if (bombMoves.length > 0 && !lastIsTeammate) {
    const smallestBomb = bombMoves[0];
    const usedSet = new Set(smallestBomb.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);

    const shouldBomb =
      oppMinCount <= 6 ||
      remTurns <= 1 ||
      (remTurns <= 2 && lastPlay.cards.length >= 4) ||
      (level === 'hard' && lastSeatRemaining <= 8 && lastPlay.pattern.mainRank >= 14);

    if (shouldBomb) return { type: 'PLAY', cards: smallestBomb.cards };
  }

  return { type: 'PASS' };
}

export function choosePlay(round, seat, level = 'normal') {
  const isFreeLead = !round.lastPlay || round.lastPlay.seat === seat;
  return isFreeLead ? chooseLeadMove(round, seat, level) : chooseFollowMove(round, seat, level);
}

export function runAutoStep(round, targetSeats, levelOf) {
  if (!round || round.phase === 'FINISHED') return false;
  let mutated = false;

  if (round.phase === 'BIDDING') {
    const seat = round.currentTurnSeat;
    if (!targetSeats.includes(seat)) return false;
    return Boolean(round.performAction(seat, chooseBid(round, seat, levelOf(seat))).ok);
  }

  if (round.phase === 'DOUBLING') {
    for (const s of targetSeats) {
      if (round.players[s]?.doubled !== null) continue;
      if (round.performAction(s, chooseDouble(round, s, levelOf(s))).ok) mutated = true;
    }
    return mutated;
  }

  if (round.phase === 'PLAYING') {
    const seat = round.currentTurnSeat;
    if (!targetSeats.includes(seat)) return false;
    const action = choosePlay(round, seat, levelOf(seat));
    const res = round.performAction(seat, action);
    if (!res.ok) {
      const isFreeLead = !round.lastPlay || round.lastPlay.seat === seat;
      const fallback = isFreeLead
        ? { type: 'PLAY', cards: [round.players[seat].hand[round.players[seat].hand.length - 1]] }
        : { type: 'PASS' };
      return Boolean(round.performAction(seat, fallback).ok);
    }
    return true;
  }

  return mutated;
}
