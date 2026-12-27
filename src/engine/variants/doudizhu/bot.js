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
 * 经典斗地主智能人机（萌新 / 老手 / 雀神）与托管逻辑。
 *
 * 策略要点：
 *   1. 叫分评估：综合王炸、大小王、2、炸弹、A 及散牌手数估算手牌强度。
 *   2. 主动领出：优先出顺子 / 连对 / 飞机 / 三带等组合减手数，避免过早浪费大牌和炸弹；
 *      若一手即可出完则直接出完；农民队友报单时优先喂最小单牌。
 *   3. 压牌跟出：
 *      - 队友刚出大牌或只剩少量牌时，老手/雀神会主动让过（不压队友）；
 *      - 对手仅剩 1~2 张牌时（报单/报双），优先出大单/大对「顶牌」或果断动用炸弹阻击；
 *      - 炸弹/王炸尽量留到能锁定胜局或阻击对手报牌时使用。
 */

function evaluateHandStrength(hand) {
  const byRank = groupHandByRank(hand);
  let score = 0;

  const hasBJ = byRank.has(RANK_BJ);
  const hasRJ = byRank.has(RANK_RJ);
  if (hasBJ && hasRJ) {
    score += 8.5;
  } else {
    if (hasRJ) score += 4.2;
    if (hasBJ) score += 3.0;
  }

  const twos = byRank.get(RANK_TWO)?.length || 0;
  score += twos * 2.1;

  const aces = byRank.get(14)?.length || 0;
  score += aces * 0.9;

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
  // 低位孤张太多扣分
  score -= Math.max(0, singles - 3) * 0.55;
  if (bombs >= 2) score += 1.5;

  return score;
}

export function chooseBid(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  let strength = evaluateHandStrength(hand);
  if (level === 'easy') {
    strength += (Math.random() - 0.5) * 4.5;
  } else if (level === 'normal') {
    strength += (Math.random() - 0.5) * 1.5;
  }

  // 叫/抢地主模式（默认）
  if (round.rules.bidMode !== 'score') {
    if (round.subPhase === 'CALL_LANDLORD') {
      return strength >= 6.4 ? { type: 'CALL' } : { type: 'PASS_BID' };
    }
    // ROB_LANDLORD：抢地主门槛略高于叫地主，并随已抢次数递升
    const robThreshold = 8.4 + (round.robCount || 0) * 1.4;
    return strength >= robThreshold ? { type: 'ROB' } : { type: 'PASS_BID' };
  }

  // 叫分模式（可选）
  const minBid = round.highestBid + 1;
  let want = 0;
  if (strength >= 11.0) want = 3;
  else if (strength >= 8.2) want = 2;
  else if (strength >= 5.6) want = 1;

  if (want >= minBid && want <= 3) {
    return { type: 'BID', score: want };
  }
  return { type: 'PASS_BID' };
}

export function chooseDouble(round, seat, level = 'normal') {
  const hand = round.players[seat].hand;
  const strength = evaluateHandStrength(hand);
  const isLandlord = seat === round.landlordSeat;
  const threshold = isLandlord ? 12.5 : 10.5;
  const jitter = level === 'easy' ? (Math.random() - 0.5) * 4 : 0;
  return strength + jitter >= threshold ? { type: 'DOUBLE' } : { type: 'NO_DOUBLE' };
}

function isBombOrRocket(pattern) {
  return pattern && (pattern.type === 'BOMB' || pattern.type === 'ROCKET');
}

/** 估算剩余手牌的大致「手数」（越小越接近赢牌） */
function estimateTurns(cards) {
  if (cards.length === 0) return 0;
  const byRank = groupHandByRank(cards);
  const counts = new Map();
  for (const [r, arr] of byRank.entries()) counts.set(r, arr.length);

  let turns = 0;
  // 1. 扣掉王炸
  if (counts.get(RANK_BJ) && counts.get(RANK_RJ)) {
    counts.delete(RANK_BJ);
    counts.delete(RANK_RJ);
    turns += 1;
  }
  // 2. 扣掉炸弹
  for (const [r, c] of [...counts.entries()]) {
    if (c === 4) {
      counts.delete(r);
      turns += 1;
    }
  }
  // 3. 贪心扣顺子（5+连续）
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
  // 4. 统计剩余三张 / 对子 / 单张（三张可带 1 单或 1 对）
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

function chooseLeadMove(round, seat, level) {
  const player = round.players[seat];
  const hand = player.hand;
  const sortedHand = sortCards(hand, { descending: true });

  // 一手能直接走完则立刻走完
  const whole = classifyHand(sortedHand, round.rules, null);
  if (whole) {
    return { type: 'PLAY', cards: sortedHand };
  }

  const byRank = groupHandByRank(hand);
  const ranks = [...byRank.keys()].sort((a, b) => a - b);

  // 判断对手是否报单/报双，或队友是否报单
  const isLandlord = seat === round.landlordSeat;
  const nextSeat = (seat + 1) % 3;
  const prevSeat = (seat + 2) % 3;
  const nextIsTeammate = !isLandlord && nextSeat !== round.landlordSeat;
  const prevIsTeammate = !isLandlord && prevSeat !== round.landlordSeat;
  const nextCount = round.players[nextSeat].hand.length;
  const oppMinCount = Math.min(
    ...round.players.filter((p) => p.seat !== seat && (isLandlord || p.seat === round.landlordSeat)).map((p) => p.hand.length)
  );

  // 队友下家只剩 1 张牌时（非萌新），主动喂最小单牌送队友走
  if (level !== 'easy' && nextIsTeammate && nextCount === 1) {
    const smallestSingle = ranks.find((r) => byRank.get(r).length === 1) ?? ranks[0];
    return { type: 'PLAY', cards: [byRank.get(smallestSingle)[0]] };
  }

  // 候选主动出牌集合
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

  // 枚举常用领出牌型（顺子、连对、飞机、三带、对子、单张）
  const leadHints = findBeatingMoves(hand, null, round.rules);
  for (const h of leadHints) pushCand(h.cards);

  // 补充各点数的纯单张 / 纯对子 / 三带
  for (const r of ranks) {
    const arr = byRank.get(r);
    if (arr.length === 1) pushCand([arr[0]]);
    if (arr.length === 2) pushCand(arr);
    if (arr.length === 3) {
      pushCand(arr);
      const singleWing = ranks.find((x) => x !== r && byRank.get(x).length === 1 && x < RANK_TWO);
      if (singleWing !== undefined) pushCand([...arr, byRank.get(singleWing)[0]]);
      const pairWing = ranks.find((x) => x !== r && byRank.get(x).length === 2 && x < RANK_TWO);
      if (pairWing !== undefined) pushCand([...arr, ...byRank.get(pairWing)]);
    }
  }
  // 兜底：若手里全是炸弹/王炸，至少选一个可出组合
  if (candidates.length === 0) {
    for (const r of ranks) pushCand(byRank.get(r));
    if (byRank.has(RANK_BJ) && byRank.has(RANK_RJ)) {
      pushCand([byRank.get(RANK_RJ)[0], byRank.get(RANK_BJ)[0]]);
    }
  }

  // 萌新模式随机挑较小的常规牌型
  if (level === 'easy') {
    const nonBombs = candidates.filter((c) => !isBombOrRocket(c.pattern));
    const pool = nonBombs.length > 0 ? nonBombs : candidates;
    const pick = pool[Math.floor(Math.random() * Math.min(3, pool.length))];
    return { type: 'PLAY', cards: pick.cards };
  }

  // 评分挑选最优领出
  let best = candidates[0];
  let bestScore = -Infinity;
  const oppDangerSingle = oppMinCount === 1;
  const oppDangerPair = oppMinCount === 2;

  for (const cand of candidates) {
    const p = cand.pattern;
    const usedSet = new Set(cand.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);

    let sc = -remTurns * 14 + cand.cards.length * 2.4;

    // 尽量留着炸弹/王炸，除非只剩最后 2 手
    if (isBombOrRocket(p)) {
      sc -= remTurns <= 1 ? -15 : 40;
    }

    // 优先先走顺子、连对、飞机、三带等组合型牌
    if (['STRAIGHT', 'PAIR_STRAIGHT', 'AIRPLANE', 'AIRPLANE_SINGLES', 'AIRPLANE_PAIRS'].includes(p.type)) {
      sc += 9;
    } else if (p.type === 'TRIPLE_SINGLE' || p.type === 'TRIPLE_PAIR') {
      sc += 6;
    }

    // 尽量先出小牌，留大牌控制
    sc -= p.mainRank * 0.9;

    // 对手报单时：避免送小单张；若被迫出单张则从大单张顶起
    if (oppDangerSingle && p.type === 'SINGLE') {
      sc -= 18;
      sc += p.mainRank * 1.6;
    }
    if (oppDangerPair && p.type === 'PAIR') {
      sc -= 12;
      sc += p.mainRank * 1.1;
    }

    // 若上家队友只剩 1 张，同样别乱出大牌阻塞
    if (prevIsTeammate && round.players[prevSeat].hand.length === 1 && p.type === 'SINGLE' && p.mainRank <= 10) {
      sc += 4;
    }

    if (level === 'hard' && remTurns === 1 && classifyHand(rem, round.rules, null)) {
      // 出完这手下一次大牌能直接走完，额外加分
      sc += 12;
    }

    if (sc > bestScore) {
      bestScore = sc;
      best = cand;
    }
  }

  return { type: 'PLAY', cards: best.cards };
}

function chooseFollowMove(round, seat, level) {
  const player = round.players[seat];
  const hand = player.hand;
  const lastPlay = round.lastPlay;
  const moves = findBeatingMoves(hand, lastPlay.pattern, round.rules);

  if (moves.length === 0) {
    return { type: 'PASS' };
  }

  // 如果某一步压牌直接把牌出完，必出！
  const winningMove = moves.find((m) => m.cards.length === hand.length);
  if (winningMove) {
    return { type: 'PLAY', cards: winningMove.cards };
  }

  const isLandlord = seat === round.landlordSeat;
  const lastSeat = lastPlay.seat;
  const lastIsTeammate = !isLandlord && lastSeat !== round.landlordSeat;
  const lastSeatRemaining = round.players[lastSeat].hand.length;
  const oppSeats = round.players.filter((p) => p.seat !== seat && (isLandlord || p.seat === round.landlordSeat));
  const oppMinCount = Math.min(...oppSeats.map((p) => p.hand.length));

  // 农民合作逻辑：队友出牌时，大多时候让给队友，不乱压队友的大牌
  if (lastIsTeammate && level !== 'easy') {
    if (lastSeatRemaining <= 3) return { type: 'PASS' };
    if (isBombOrRocket(lastPlay.pattern)) return { type: 'PASS' };
    if (lastPlay.pattern.mainRank >= 12 || lastPlay.cards.length >= 4) return { type: 'PASS' };
  }

  const regularMoves = moves.filter((m) => !isBombOrRocket(m.pattern));
  const bombMoves = moves.filter((m) => isBombOrRocket(m.pattern));

  // 萌新模式：有普通压牌就随机挑一个，很少主动甩炸弹
  if (level === 'easy') {
    if (regularMoves.length > 0) {
      return { type: 'PLAY', cards: regularMoves[0].cards };
    }
    if (bombMoves.length > 0 && (oppMinCount <= 4 || Math.random() < 0.35)) {
      return { type: 'PLAY', cards: bombMoves[0].cards };
    }
    return { type: 'PASS' };
  }

  const curTurns = estimateTurns(hand);

  if (regularMoves.length > 0) {
    // 评估每个常规压牌的代价（手数变化 + 主点数消耗）
    let best = null;
    let bestScore = -Infinity;

    for (const m of regularMoves) {
      const usedSet = new Set(m.cards);
      const rem = hand.filter((c) => !usedSet.has(c));
      const nextTurns = estimateTurns(rem);
      const turnDelta = nextTurns - curTurns; // <= 0 最好

      let sc = -turnDelta * 12 - m.pattern.mainRank * 0.85;
      // 对手报单且正在走单张时，出大牌顶住
      if (oppMinCount === 1 && lastPlay.pattern.type === 'SINGLE') {
        sc += m.pattern.mainRank * 1.4;
      }
      if (nextTurns <= 1) sc += 20;

      if (sc > bestScore) {
        bestScore = sc;
        best = m;
      }
    }

    // 如果是队友出的小牌，只有自己顺手且几乎不增加手数时才接牌
    if (lastIsTeammate && bestScore < -10) {
      return { type: 'PASS' };
    }

    // 对手不危险时，避免为了压一个小牌拆毁整个手牌结构
    if (!lastIsTeammate && oppMinCount > 5 && best) {
      const usedSet = new Set(best.cards);
      const rem = hand.filter((c) => !usedSet.has(c));
      const turnDelta = estimateTurns(rem) - curTurns;
      if (turnDelta >= 2 && best.pattern.mainRank >= RANK_TWO) {
        return { type: 'PASS' };
      }
    }

    if (best) return { type: 'PLAY', cards: best.cards };
  }

  // 仅剩炸弹 / 王炸可压
  if (bombMoves.length > 0 && !lastIsTeammate) {
    const smallestBomb = bombMoves[0];
    const usedSet = new Set(smallestBomb.cards);
    const rem = hand.filter((c) => !usedSet.has(c));
    const remTurns = estimateTurns(rem);

    // 决断时机：对手快走完（<=5 张），或者自己炸完只剩 1~2 手，或者对方连出大牌压制
    const shouldBomb =
      oppMinCount <= 5 ||
      remTurns <= 1 ||
      (remTurns <= 2 && lastPlay.cards.length >= 4) ||
      (level === 'hard' && lastSeatRemaining <= 6 && lastPlay.pattern.mainRank >= 14);

    if (shouldBomb) {
      return { type: 'PLAY', cards: smallestBomb.cards };
    }
  }

  return { type: 'PASS' };
}

export function choosePlay(round, seat, level = 'normal') {
  const isFreeLead = !round.lastPlay || round.lastPlay.seat === seat;
  return isFreeLead ? chooseLeadMove(round, seat, level) : chooseFollowMove(round, seat, level);
}

/**
 * RoomManager 统一调用的人机/托管/超时步进入口。
 * @returns {boolean} 是否推进了牌局状态
 */
export function runAutoStep(round, targetSeats, levelOf) {
  if (!round || round.phase === 'FINISHED') return false;
  let mutated = false;

  if (round.phase === 'BIDDING') {
    const seat = round.currentTurnSeat;
    if (!targetSeats.includes(seat)) return false;
    const action = chooseBid(round, seat, levelOf(seat));
    const res = round.performAction(seat, action);
    return Boolean(res.ok);
  }

  if (round.phase === 'DOUBLING') {
    for (const s of targetSeats) {
      if (round.players[s]?.doubled !== null) continue;
      const action = chooseDouble(round, s, levelOf(s));
      const res = round.performAction(s, action);
      if (res.ok) mutated = true;
    }
    return mutated;
  }

  if (round.phase === 'PLAYING') {
    const seat = round.currentTurnSeat;
    if (!targetSeats.includes(seat)) return false;
    const action = choosePlay(round, seat, levelOf(seat));
    const res = round.performAction(seat, action);
    if (!res.ok) {
      // 安全兜底：跟牌失败则过，领出失败则出最小单张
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
