import { ALL_54_CARDS, RANK_ORDER_DOUDIZHU, sortCards } from '../../cards.js';
import {
  RANK_BJ,
  RANK_RJ,
  RANK_TWO,
  STRAIGHT_MAX_RANK,
  classifyHand,
  findBeatingMoves,
  groupHandByRank,
} from '../doudizhu/patterns.js';

/**
 * 四人单副牌·找朋友斗地主智能人机与托管逻辑。
 *
 * 策略亮点：
 *   1. 地主喊队友：优先喊自己手里缺失的最强单牌（大王 > 小王 > 缺花色2 > 缺花色A）；
 *      手牌极其逆天且规则允许独打时，老手/雀神也会霸气选择 1v3 独打（×2）。
 *   2. 严格遵守视野边界（不作弊）：
 *      - 暗盟友知道自己与地主同队，绝不乱压地主大牌，并寻找合适时机打出盟友牌亮明身份协同；
 *      - 地主与农民在盟友未现身前只认明确敌人，盟友亮身份后立刻切换 2v2 默契配合！
 */

function evaluateHandStrength(hand) {
  const byRank = groupHandByRank(hand);
  let score = 0;
  const hasBJ = byRank.has(RANK_BJ);
  const hasRJ = byRank.has(RANK_RJ);
  if (hasBJ && hasRJ) score += 8.5;
  else {
    if (hasRJ) score += 4.2;
    if (hasBJ) score += 3.0;
  }

  score += (byRank.get(RANK_TWO)?.length || 0) * 2.2;
  score += (byRank.get(14)?.length || 0) * 0.9;

  let singles = 0;
  let bombs = 0;
  for (const [r, cards] of byRank.entries()) {
    if (cards.length === 4) {
      bombs += 1;
      score += r >= 12 ? 5.2 : 4.2;
    } else if (cards.length === 3 && r >= 10 && r <= 14) {
      score += 1.0;
    } else if (cards.length === 1 && r <= 10) {
      singles += 1;
    }
  }
  score -= Math.max(0, singles - 2) * 0.55;
  if (bombs >= 2) score += 1.8;
  return score;
}

export function chooseBid(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  let strength = evaluateHandStrength(hand);
  if (level === 'easy') strength += (Math.random() - 0.5) * 4.5;
  else if (level === 'normal') strength += (Math.random() - 0.5) * 1.5;

  if (round.rules.bidMode !== 'score') {
    if (round.subPhase === 'CALL_LANDLORD') {
      return strength >= 5.2 ? { type: 'CALL' } : { type: 'PASS_BID' };
    }
    const robThreshold = 7.2 + (round.robCount || 0) * 1.4;
    return strength >= robThreshold ? { type: 'ROB' } : { type: 'PASS_BID' };
  }

  const minBid = round.highestBid + 1;
  let want = 0;
  if (strength >= 9.6) want = 3;
  else if (strength >= 7.2) want = 2;
  else if (strength >= 4.8) want = 1;
  if (want >= minBid && want <= 3) return { type: 'BID', score: want };
  return { type: 'PASS_BID' };
}

export function chooseAlly(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  const handSet = new Set(hand);
  const strength = evaluateHandStrength(hand);

  // 手牌极强且开启独打时偶尔霸气明牌独打 1v3
  if (round.rules.allowSoloCall && strength >= 16.5 && level !== 'easy' && Math.random() < 0.45) {
    return { type: 'CALL_ALLY', solo: true };
  }

  // 从手里没有的牌里选最强单牌喊队友（优先拉住大王/小王/2/A 持有者入伙）
  const missing = sortCards(
    ALL_54_CARDS.filter((c) => !handSet.has(c)),
    { rankOrder: RANK_ORDER_DOUDIZHU, descending: true }
  );
  if (missing.length === 0) {
    return { type: 'CALL_ALLY', solo: true };
  }

  const pickIdx = level === 'easy' ? Math.floor(Math.random() * Math.min(6, missing.length)) : 0;
  return { type: 'CALL_ALLY', card: missing[pickIdx] };
}

export function chooseDouble(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  const strength = evaluateHandStrength(hand);
  const isLandlord = seat === round.landlordSeat;
  const isAlly = seat === round.allySeat && !round.isSolo;
  const threshold = isLandlord ? 12.0 : isAlly ? 8.5 : 9.5;
  const jitter = level === 'easy' ? (Math.random() - 0.5) * 4 : 0;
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
  if (counts.get(RANK_BJ) && counts.get(RANK_RJ)) {
    counts.delete(RANK_BJ);
    counts.delete(RANK_RJ);
    turns += 1;
  }
  for (const [r, c] of [...counts.entries()]) {
    if (c === 4) {
      counts.delete(r);
      turns += 1;
    }
  }
  let foundStraight = true;
  while (foundStraight) {
    foundStraight = false;
    const avail = [...counts.keys()].filter((r) => r <= STRAIGHT_MAX_RANK && (counts.get(r) || 0) >= 1).sort((a, b) => a - b);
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
        foundStraight = true;
        break;
      }
      i = j;
    }
  }
  let triples = 0;
  let pairs = 0;
  let singles = 0;
  for (const c of counts.values()) {
    if (c === 3) triples += 1;
    else if (c === 2) pairs += 1;
    else if (c === 1) singles += 1;
  }
  const wingsUsed = Math.min(triples, singles + pairs);
  turns += triples + (singles + pairs - wingsUsed);
  return turns;
}

/** 严格按 seat 的合法视野判断 otherSeat 是否为已知队友 */
function isKnownTeammate(round, seat, otherSeat) {
  if (seat === otherSeat) return false;
  if (round.isSolo && round.allyRevealed) {
    return seat !== round.landlordSeat && otherSeat !== round.landlordSeat;
  }
  // 暗盟友自己始终知道地主是队友
  if (!round.isSolo && seat === round.allySeat && otherSeat === round.landlordSeat) {
    return true;
  }
  if (!round.allyRevealed) return false;
  if (seat === round.landlordSeat) return otherSeat === round.allySeat;
  return otherSeat !== round.landlordSeat && otherSeat !== round.allySeat;
}

function chooseLeadMove(round, seat, level) {
  const hand = round.players[seat].hand;
  const sortedHand = sortCards(hand, { descending: true });

  const whole = classifyHand(sortedHand, round.rules, null);
  if (whole) return { type: 'PLAY', cards: sortedHand };

  const byRank = groupHandByRank(hand);
  const ranks = [...byRank.keys()].sort((a, b) => a - b);

  const nextSeat = (seat + 1) % 4;
  const nextIsTeammate = isKnownTeammate(round, seat, nextSeat);
  const nextCount = round.players[nextSeat].hand.length;
  const oppCounts = round.players
    .filter((p) => p.seat !== seat && !isKnownTeammate(round, seat, p.seat))
    .map((p) => p.hand.length);
  const oppMinCount = oppCounts.length ? Math.min(...oppCounts) : 12;

  if (level !== 'easy' && nextIsTeammate && nextCount === 1) {
    const smallest = ranks.find((r) => byRank.get(r).length === 1) ?? ranks[0];
    return { type: 'PLAY', cards: [byRank.get(smallest)[0]] };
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
    if (arr.length === 3) {
      pushCand(arr);
      const sw = ranks.find((x) => x !== r && byRank.get(x).length === 1 && x < RANK_TWO);
      if (sw !== undefined) pushCand([...arr, byRank.get(sw)[0]]);
      const pw = ranks.find((x) => x !== r && byRank.get(x).length === 2 && x < RANK_TWO);
      if (pw !== undefined) pushCand([...arr, ...byRank.get(pw)]);
    }
  }
  if (candidates.length === 0) {
    for (const r of ranks) pushCand(byRank.get(r));
    if (byRank.has(RANK_BJ) && byRank.has(RANK_RJ)) {
      pushCand([byRank.get(RANK_RJ)[0], byRank.get(RANK_BJ)[0]]);
    }
  }

  if (level === 'easy') {
    const nonBombs = candidates.filter((c) => !isBombOrRocket(c.pattern));
    const pool = nonBombs.length > 0 ? nonBombs : candidates;
    return { type: 'PLAY', cards: pool[Math.floor(Math.random() * Math.min(3, pool.length))].cards };
  }

  let best = candidates[0];
  let bestScore = -Infinity;
  for (const cand of candidates) {
    const p = cand.pattern;
    const usedSet = new Set(cand.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);

    let sc = -remTurns * 14 + cand.cards.length * 2.4;
    if (isBombOrRocket(p)) sc -= remTurns <= 1 ? -15 : 40;
    if (['STRAIGHT', 'PAIR_STRAIGHT', 'AIRPLANE', 'AIRPLANE_SINGLES', 'AIRPLANE_PAIRS'].includes(p.type)) sc += 9;
    else if (p.type === 'TRIPLE_SINGLE' || p.type === 'TRIPLE_PAIR') sc += 6;
    sc -= p.mainRank * 0.9;

    if (oppMinCount === 1 && p.type === 'SINGLE') {
      sc -= 18;
      sc += p.mainRank * 1.6;
    }
    if (oppMinCount === 2 && p.type === 'PAIR') {
      sc -= 12;
      sc += p.mainRank * 1.1;
    }
    if (level === 'hard' && remTurns === 1 && classifyHand(rem, round.rules, null)) sc += 12;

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

  const lastSeat = lastPlay.seat;
  const lastIsTeammate = isKnownTeammate(round, seat, lastSeat);
  const lastSeatRemaining = round.players[lastSeat].hand.length;
  const oppCounts = round.players
    .filter((p) => p.seat !== seat && !isKnownTeammate(round, seat, p.seat))
    .map((p) => p.hand.length);
  const oppMinCount = oppCounts.length ? Math.min(...oppCounts) : 12;

  // 已知队友出牌时主动让过配合
  if (lastIsTeammate && level !== 'easy') {
    if (lastSeatRemaining <= 3) return { type: 'PASS' };
    if (isBombOrRocket(lastPlay.pattern)) return { type: 'PASS' };
    if (lastPlay.pattern.mainRank >= 12 || lastPlay.cards.length >= 4) return { type: 'PASS' };
  }

  const regularMoves = moves.filter((m) => !isBombOrRocket(m.pattern));
  const bombMoves = moves.filter((m) => isBombOrRocket(m.pattern));

  if (level === 'easy') {
    if (regularMoves.length > 0) return { type: 'PLAY', cards: regularMoves[0].cards };
    if (bombMoves.length > 0 && (oppMinCount <= 4 || Math.random() < 0.35)) {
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
      let sc = -(nextTurns - curTurns) * 12 - m.pattern.mainRank * 0.85;
      if (oppMinCount === 1 && lastPlay.pattern.type === 'SINGLE') sc += m.pattern.mainRank * 1.4;
      // 暗盟友顺手用盟友牌接牌，早日与地主相认！
      if (!round.allyRevealed && seat === round.allySeat && round.allyCard && usedSet.has(round.allyCard)) {
        sc += 4;
      }
      if (nextTurns <= 1) sc += 20;
      if (sc > bestScore) {
        bestScore = sc;
        best = m;
      }
    }
    if (lastIsTeammate && bestScore < -10) return { type: 'PASS' };
    if (!lastIsTeammate && oppMinCount > 5 && best) {
      const usedSet = new Set(best.cards);
      const rem = hand.filter((c) => !usedSet.has(c));
      if (estimateTurns(rem) - curTurns >= 2 && best.pattern.mainRank >= RANK_TWO) return { type: 'PASS' };
    }
    if (best) return { type: 'PLAY', cards: best.cards };
  }

  if (bombMoves.length > 0 && !lastIsTeammate) {
    const smallestBomb = bombMoves[0];
    const usedSet = new Set(smallestBomb.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);
    const shouldBomb =
      oppMinCount <= 5 ||
      remTurns <= 1 ||
      (remTurns <= 2 && lastPlay.cards.length >= 4) ||
      (level === 'hard' && lastSeatRemaining <= 6 && lastPlay.pattern.mainRank >= 14);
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

  if (round.phase === 'CALL_ALLY') {
    const seat = round.landlordSeat;
    if (!targetSeats.includes(seat)) return false;
    const action = chooseAlly(round, seat, levelOf(seat));
    const res = round.performAction(seat, action);
    if (res.ok) return true;
    // 兜底：选一张非地主手牌
    const handSet = new Set(round.players[seat].hand);
    const fallbackCard = ALL_54_CARDS.find((c) => !handSet.has(c));
    return Boolean(
      round.performAction(seat, fallbackCard ? { type: 'CALL_ALLY', card: fallbackCard } : { type: 'CALL_ALLY', solo: true }).ok
    );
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
    const res = round.performAction(seat, choosePlay(round, seat, levelOf(seat)));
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
