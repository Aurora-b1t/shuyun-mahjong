import crypto from 'node:crypto';

/**
 * 通用扑克牌定义与工具（供斗地主及后续跑得快、炸金花、德州扑克、掼蛋等棋牌玩法复用）。
 *
 * 牌编码规范：
 *   - 普通牌：<花色><点数>，例如 S3、H10、DA、C2
 *       花色：S=黑桃(♠), H=红桃(♥), C=梅花(♣), D=方片(♦)
 *       点数：3, 4, 5, 6, 7, 8, 9, 10, J, Q, K, A, 2
 *   - 大小王：BJ=小王(Black Joker), RJ=大王(Red Joker)
 */

export const CARD_SUITS = Object.freeze(['S', 'H', 'C', 'D']);

export const CARD_SUIT_NAMES = Object.freeze({
  S: '黑桃',
  H: '红桃',
  C: '梅花',
  D: '方片',
});

export const CARD_SUIT_SYMBOLS = Object.freeze({
  S: '♠',
  H: '♥',
  C: '♣',
  D: '♦',
});

export const CARD_SUIT_ORDER = Object.freeze({
  S: 4,
  H: 3,
  C: 2,
  D: 1,
});

export const CARD_RANKS = Object.freeze([
  '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2',
]);

export const JOKER_CODES = Object.freeze(['BJ', 'RJ']);

export const ALL_52_CARDS = Object.freeze(
  CARD_SUITS.flatMap((s) => CARD_RANKS.map((r) => `${s}${r}`))
);

export const ALL_54_CARDS = Object.freeze([...ALL_52_CARDS, ...JOKER_CODES]);

const VALID_CARD_SET = new Set(ALL_54_CARDS);
const MULTI_DECK_SUFFIX_RE = /#[1-9]\d*$/;

/** 剥离两副牌实例后缀（如 SA#2 -> SA），单副牌原样返回 */
export function baseCardCode(code) {
  return String(code || '').replace(MULTI_DECK_SUFFIX_RE, '');
}

/** 斗地主点数权重：3 最小，2 > A > K ... > 3，小王 16，大王 17 */
export const RANK_ORDER_DOUDIZHU = Object.freeze({
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
  '2': 15,
  BJ: 16,
  RJ: 17,
});

/** 经典 A 最大（2 最小）点数权重，供德州扑克、炸金花等玩法复用 */
export const RANK_ORDER_ACE_HIGH = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
  BJ: 15,
  RJ: 16,
});

const DOUDIZHU_VALUE_LABELS = Object.freeze({
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
  15: '2',
  16: '小王',
  17: '大王',
});

const ACE_HIGH_VALUE_LABELS = Object.freeze({
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
  15: '小王',
  16: '大王',
});

/** 常用扑克牌库预设 */
export const CARD_DECKS = Object.freeze({
  /** 标准 54 张（含大小王）：斗地主、干瞪眼、升级等 */
  STANDARD_54: Object.freeze({ jokers: true, decks: 1, exclude: [] }),
  /** 标准 52 张（无大小王）：德州扑克、炸金花、二十一点等 */
  STANDARD_52: Object.freeze({ jokers: false, decks: 1, exclude: [] }),
  /** 跑得快 48 张（去大小王、三张 2 和黑桃 A） */
  PAODEKUAI_48: Object.freeze({ jokers: false, decks: 1, exclude: ['S2', 'H2', 'C2', 'SA'] }),
  /** 两副牌 108 张（含大小王）：掼蛋、双扣、升级等 */
  DOUBLE_108: Object.freeze({ jokers: true, decks: 2, exclude: [] }),
});

export function isValidCard(code) {
  return VALID_CARD_SET.has(baseCardCode(code));
}

export function cardSuit(code) {
  const s = baseCardCode(code);
  if (s === 'BJ' || s === 'RJ') return '';
  return CARD_SUITS.includes(s[0]) ? s[0] : '';
}

export function cardRank(code) {
  const s = baseCardCode(code);
  if (s === 'BJ' || s === 'RJ') return s;
  return s.length >= 2 && CARD_SUITS.includes(s[0]) ? s.slice(1) : '';
}

export function parseCard(code) {
  const raw = String(code || '');
  const s = baseCardCode(raw);
  if (s === 'BJ') return { code: raw, baseCode: s, suit: '', rank: 'BJ', isJoker: true, color: 'black' };
  if (s === 'RJ') return { code: raw, baseCode: s, suit: '', rank: 'RJ', isJoker: true, color: 'red' };
  const suit = cardSuit(s);
  const rank = cardRank(s);
  return {
    code: raw,
    baseCode: s,
    suit,
    rank,
    isJoker: false,
    color: suit === 'H' || suit === 'D' ? 'red' : 'black',
  };
}

export function cardValue(code, rankOrder = RANK_ORDER_DOUDIZHU) {
  const r = cardRank(code);
  return rankOrder[r] ?? 0;
}

export function rankDisplayName(value) {
  return DOUDIZHU_VALUE_LABELS[value] || String(value);
}

export function aceHighRankName(value) {
  return ACE_HIGH_VALUE_LABELS[value] || String(value);
}

export function cardLabel(code) {
  const s = baseCardCode(code);
  if (s === 'BJ') return '小王';
  if (s === 'RJ') return '大王';
  const suit = cardSuit(s);
  const rank = cardRank(s);
  if (!suit || !rank) return s;
  return `${CARD_SUIT_NAMES[suit]}${rank}`;
}

export function cardShortLabel(code) {
  const s = baseCardCode(code);
  if (s === 'BJ') return '小王';
  if (s === 'RJ') return '大王';
  const suit = cardSuit(s);
  const rank = cardRank(s);
  if (!suit || !rank) return s;
  return `${CARD_SUIT_SYMBOLS[suit]}${rank}`;
}

/** 返回牌库包含的不重复牌种编码 */
export function cardCodesOfDeck(deckSpec = CARD_DECKS.STANDARD_54) {
  const excludeSet = new Set(deckSpec?.exclude || []);
  const base = deckSpec?.jokers === false ? ALL_52_CARDS : ALL_54_CARDS;
  return base.filter((c) => !excludeSet.has(c));
}

/** 生成未洗牌的完整牌库；uniqueIds=true 时为多副牌自动附带 #1/#2 实例后缀 */
export function createCardDeck(deckSpec = CARD_DECKS.STANDARD_54, { uniqueIds = false } = {}) {
  const copies = Math.max(1, Number(deckSpec?.decks) || 1);
  const kinds = cardCodesOfDeck(deckSpec);
  const deck = [];
  for (let i = 0; i < copies; i += 1) {
    if (uniqueIds && copies > 1) {
      for (const k of kinds) deck.push(`${k}#${i + 1}`);
    } else {
      deck.push(...kinds);
    }
  }
  return deck;
}

/** 使用密码学随机源 Fisher-Yates 洗牌 */
export function shuffleCards(cards) {
  const arr = [...cards];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/** 按指定点数顺序排序（斗地主默认从大到小：大王→小王→2→A→K...→3） */
export function sortCards(cards, { rankOrder = RANK_ORDER_DOUDIZHU, descending = true } = {}) {
  const dir = descending ? -1 : 1;
  return [...cards].sort((a, b) => {
    const va = cardValue(a, rankOrder);
    const vb = cardValue(b, rankOrder);
    if (va !== vb) return (va - vb) * dir;
    const sa = CARD_SUIT_ORDER[cardSuit(a)] || 0;
    const sb = CARD_SUIT_ORDER[cardSuit(b)] || 0;
    if (sa !== sb) return (sa - sb) * dir;
    return String(a).localeCompare(String(b));
  });
}
