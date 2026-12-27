import { cardRank } from '../../cards.js';
import { HUPAI_DECLARE_RANKS } from './round.js';

/**
 * 唬牌（吹牛扑克）智能人机决策（萌新 / 老手 / 雀神）。
 *
 * 策略亮点：
 *   1. 逻辑推理抓唬：如果自己手里的目标点数 + 上家声明出牌数 > 牌库中可能存在的最大真牌数（4 张 + 剩余可能王），
 *      老手/雀神会立刻识破必然唬牌并果断抓人！
 *   2. 终局拦截：如果上家已经出完最后手牌（FINAL_CHALLENGE），绝不轻易放行，大幅提升验牌率；
 *      若已排完可能真牌则 100% 开牌拦截！
 *   3. 领出策略：优先真出数量最多的点数快速消牌；手里散牌多时适度夹带 1 张杂牌「半唬」，
 *      最后 1 手牌若恰好能真出则真出，否则拼胆量全唬冲刺。
 *   4. 跟出策略：有真牌优先真跟；没真牌时权衡牌堆大小与对手余牌数，在过牌与偷唬 1~2 张之间灵活切换。
 */

function groupByRank(hand, jokersWild) {
  const byRank = new Map();
  const wilds = [];
  for (const c of hand) {
    if (jokersWild && (c === 'BJ' || c === 'RJ')) {
      wilds.push(c);
      continue;
    }
    const r = cardRank(c);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(c);
  }
  return { byRank, wilds };
}

function chooseLeadAction(round, seat, level) {
  const hand = round.players[seat].hand;
  const maxN = round.maxPlayCount;
  const { byRank, wilds } = groupByRank(hand, round.jokersWild);

  // 如果手牌 <= maxN 且全为同一点数 + 万能王 -> 一把真出冲线！
  if (hand.length <= maxN && byRank.size <= 1) {
    const rank = byRank.size === 1 ? [...byRank.keys()][0] : HUPAI_DECLARE_RANKS[Math.floor(Math.random() * 13)];
    return { type: 'PLAY', cards: [...hand], declaredRank: rank };
  }

  // 找出手里张数最多的非王点数
  const rankEntries = [...byRank.entries()].sort((a, b) => b[1].length - a[1].length);

  if (rankEntries.length === 0) {
    // 手里只剩万能王
    const rank = HUPAI_DECLARE_RANKS[Math.floor(Math.random() * HUPAI_DECLARE_RANKS.length)];
    return { type: 'PLAY', cards: wilds.slice(0, maxN), declaredRank: rank };
  }

  const [bestRank, bestCards] = rankEntries[0];

  // 真出最稳的多张组（如 2~4 张同点）
  const truthfulPlay = [...bestCards];
  // 留着万能王应急，除非手里剩牌不多可以一并带走
  if (wilds.length > 0 && hand.length <= 6 && truthfulPlay.length < maxN) {
    truthfulPlay.push(wilds[0]);
  }

  // 是否掺假半唬（老手/雀神在只有单张或余牌偏多时偶尔掺 1 张最孤立杂牌）
  const smallestSingleton = rankEntries
    .slice(1)
    .reverse()
    .find(([, arr]) => arr.length === 1);

  const bluffChance =
    level === 'easy' ? 0.14 : level === 'normal' ? (bestCards.length === 1 ? 0.28 : 0.12) : bestCards.length === 1 ? 0.34 : 0.15;

  if (
    smallestSingleton &&
    truthfulPlay.length < maxN &&
    truthfulPlay.length <= 2 &&
    hand.length > 3 &&
    Math.random() < bluffChance
  ) {
    return {
      type: 'PLAY',
      cards: [...truthfulPlay, smallestSingleton[1][0]].slice(0, maxN),
      declaredRank: bestRank,
    };
  }

  // 如果只剩 <= 2 张杂牌且无同点，雀神/老手偶尔大胆一次全唬冲刺
  if (hand.length <= 2 && byRank.size === 2 && level !== 'easy' && Math.random() < 0.3) {
    return { type: 'PLAY', cards: [...hand], declaredRank: bestRank };
  }

  return {
    type: 'PLAY',
    cards: truthfulPlay.slice(0, maxN),
    declaredRank: bestRank,
  };
}

function shouldChallenge(round, seat, level) {
  const lp = round.lastPlay;
  if (!lp || lp.seat === seat) return false;

  const hand = round.players[seat].hand;
  const { byRank, wilds } = groupByRank(hand, round.jokersWild);
  const mySameCount = byRank.get(lp.declaredRank)?.length || 0;
  const maxPossibleInRest = 4 - mySameCount + (round.jokersWild ? 2 - wilds.length : 0);

  // 1. 逻辑铁证：对方单手声明张数超过牌局中除我之外所有可能真牌（含剩余万能王）之和 -> 100% 唬人！
  if (lp.count > maxPossibleInRest) {
    return level === 'easy' ? Math.random() < 0.7 : true;
  }

  const accusedRemaining = round.players[lp.seat].hand.length;
  const isFinal = round.subPhase === 'FINAL_CHALLENGE' || accusedRemaining === 0;

  // 2. 终局验牌：不抓对方就直接赢了！
  if (isFinal) {
    // 越靠后的玩家若还不抓就没人抓了，必须查
    const isLastChance = round.passCount >= round.playerCount - 2;
    if (isLastChance) {
      return level === 'easy' ? Math.random() < 0.72 : Math.random() < 0.92;
    }
    if (lp.count >= 3 || mySameCount >= 2) return true;
    return Math.random() < (level === 'hard' ? 0.62 : 0.48);
  }

  // 3. 常规跟牌阶段概率怀疑
  let suspicion = 0.08;
  // 自己手里该点数越多，对方真出的可能性越低
  if (mySameCount >= 3) suspicion += 0.55;
  else if (mySameCount === 2) suspicion += 0.25;
  else if (mySameCount === 1) suspicion += 0.08;

  // 对方单次扣出张数越多越可疑
  if (lp.count >= 4) suspicion += 0.42;
  else if (lp.count === 3) suspicion += 0.24;
  else if (lp.count === 2) suspicion += 0.08;

  // 牌堆里已有同点数声称累计过多
  if (round.pile.length >= 6) suspicion += 0.16;

  // 对手只剩很少牌，宁可错抓也不能白送
  if (accusedRemaining <= 2) suspicion += 0.25;

  // 若当前牌堆非常大且没有铁证，误抓代价极高 -> 趋于保守
  if (round.pile.length >= 9 && mySameCount < 3) {
    suspicion -= 0.18;
  }

  if (level === 'easy') suspicion *= 0.75;
  else if (level === 'hard') suspicion *= 1.1;

  return Math.random() < Math.max(0.03, Math.min(0.95, suspicion));
}

function chooseFollowAction(round, seat, level) {
  if (shouldChallenge(round, seat, level)) {
    return { type: 'CHALLENGE' };
  }

  if (round.subPhase === 'FINAL_CHALLENGE') {
    return { type: 'PASS' };
  }

  const hand = round.players[seat].hand;
  const maxN = round.maxPlayCount;
  const targetRank = round.declaredRank;
  const { byRank, wilds } = groupByRank(hand, round.jokersWild);
  const matching = byRank.get(targetRank) || [];

  // 如果自己出完真牌就能直接清手 -> 立刻真出！
  if (matching.length + wilds.length === hand.length && hand.length <= maxN) {
    return { type: 'PLAY', cards: [...hand] };
  }

  // 有对应真牌：大多时候顺势真跟（牌堆过大时可保守或只跟真牌）
  if (matching.length > 0) {
    const cards = [...matching];
    // 老手/雀神偶尔在真牌里偷藏 1 张杂牌
    const otherSingles = [...byRank.entries()]
      .filter(([r, arr]) => r !== targetRank && arr.length === 1)
      .map(([, arr]) => arr[0]);
    if (
      level !== 'easy' &&
      otherSingles.length > 0 &&
      cards.length === 1 &&
      round.pile.length <= 4 &&
      hand.length > 3 &&
      Math.random() < 0.22
    ) {
      cards.push(otherSingles[0]);
    }
    return { type: 'PLAY', cards: cards.slice(0, maxN) };
  }

  // 手里没有该点数，但有万能王且余牌少 -> 用万能王真跟
  if (wilds.length > 0 && hand.length <= 5 && Math.random() < 0.65) {
    return { type: 'PLAY', cards: [wilds[0]] };
  }

  // 无真牌：权衡偷唬 1 张 vs 稳妥过牌
  // 牌堆小时可以偷甩 1 张孤牌；牌堆大时直接 PASS 避免背黑锅
  const bluffFollowRate =
    round.pile.length >= 6
      ? 0.08
      : level === 'easy'
        ? 0.16
        : level === 'normal'
          ? 0.24
          : 0.3;

  if (Math.random() < bluffFollowRate) {
    const singleton = [...byRank.entries()].find(([, arr]) => arr.length === 1);
    const pick = singleton ? singleton[1][0] : hand[hand.length - 1];
    return { type: 'PLAY', cards: [pick] };
  }

  return { type: 'PASS' };
}

export function chooseAction(round, seat, level = 'normal') {
  if (round.subPhase === 'LEAD') {
    return chooseLeadAction(round, seat, level);
  }
  return chooseFollowAction(round, seat, level);
}

export function runAutoStep(round, targetSeats, levelOf) {
  if (!round || round.phase === 'FINISHED') return false;
  const seat = round.currentTurnSeat;
  if (seat === null || !targetSeats.includes(seat)) return false;

  const action = chooseAction(round, seat, levelOf(seat));
  const res = round.performAction(seat, action);
  if (res.ok) return true;

  // 安全兜底
  if (round.subPhase === 'LEAD') {
    const hand = round.players[seat].hand;
    const firstCard = hand[0];
    const r = cardRank(firstCard);
    const declaredRank = HUPAI_DECLARE_RANKS.includes(r) ? r : 'A';
    return Boolean(round.performAction(seat, { type: 'PLAY', cards: [firstCard], declaredRank }).ok);
  }
  return Boolean(round.performAction(seat, { type: 'PASS' }).ok);
}
