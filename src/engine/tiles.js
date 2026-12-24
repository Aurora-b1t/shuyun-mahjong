import crypto from 'node:crypto';

/**
 * 通用牌定义（所有玩法共用）。
 *
 * 牌编码：
 *   - 数牌：W1-W9 万、T1-T9 筒、B1-B9 条                 → id 0..26
 *   - 字牌：Z1-Z7 东、南、西、北、中、发、白               → id 27..33
 *   - 花牌：H1-H8 春、夏、秋、冬、梅、兰、竹、菊           → id 34..41
 *
 * 注意：字牌统一用 `Z` 前缀，避免与「万」(`W`) 冲突。
 * counts 数组（countsFromTiles）长度为 TILE_KIND_COUNT，按上面的 id 索引。
 */

export const SUITS = ['W', 'T', 'B']; // 万 (Wan), 筒 (Tong), 条 (Tiao)
export const HONOR_SUIT = 'Z';
export const FLOWER_SUIT = 'H';

export const SUIT_NAMES = {
  W: '万',
  T: '筒',
  B: '条',
};

export const HONOR_NAMES = ['', '东', '南', '西', '北', '中', '发', '白'];
export const FLOWER_NAMES = ['', '春', '夏', '秋', '冬', '梅', '兰', '竹', '菊'];

const RANK_CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

export const SUIT_TILES = [];
for (const suit of SUITS) {
  for (let rank = 1; rank <= 9; rank += 1) {
    SUIT_TILES.push(`${suit}${rank}`);
  }
}
export const WIND_TILES = ['Z1', 'Z2', 'Z3', 'Z4'];
export const DRAGON_TILES = ['Z5', 'Z6', 'Z7'];
export const HONOR_TILES = [...WIND_TILES, ...DRAGON_TILES];
export const FLOWER_TILES = Array.from({ length: 8 }, (_, i) => `H${i + 1}`);

export const ALL_TILES = [...SUIT_TILES, ...HONOR_TILES, ...FLOWER_TILES];
export const TILE_KIND_COUNT = ALL_TILES.length; // 42
export const SUIT_ID_COUNT = SUIT_TILES.length; // 27
export const HONOR_ID_START = SUIT_ID_COUNT; // 27
export const FLOWER_ID_START = HONOR_ID_START + HONOR_TILES.length; // 34
/** 可以组成面子/雀头的牌种数（数牌 + 字牌，不含花牌） */
export const HAND_KIND_COUNT = FLOWER_ID_START; // 34

const CODE_TO_ID = new Map(ALL_TILES.map((code, id) => [code, id]));

/**
 * 预置牌组。玩法通过 tileSet 描述自己用哪些牌：
 *   suits   使用的数牌花色
 *   honors  是否包含字牌（true=全部 7 种，或传入编码数组）
 *   flowers 是否包含花牌（true=全部 8 张，或传入编码数组；每种 1 张）
 *   copies  每种数牌/字牌的张数（默认 4）
 */
export const TILE_SETS = Object.freeze({
  /** 四川麻将：108 张，万筒条 */
  SICHUAN: Object.freeze({ suits: ['W', 'T', 'B'], honors: false, flowers: false, copies: 4 }),
  /** 万筒条 + 字牌：136 张（推倒胡、长沙等） */
  WITH_HONORS: Object.freeze({ suits: ['W', 'T', 'B'], honors: true, flowers: false, copies: 4 }),
  /** 万筒条 + 字牌 + 花牌：144 张（国标等） */
  FULL: Object.freeze({ suits: ['W', 'T', 'B'], honors: true, flowers: true, copies: 4 }),
});

export const DEFAULT_TILE_SET = TILE_SETS.SICHUAN;

export function isValidTile(code) {
  return CODE_TO_ID.has(code);
}

export function codeToId(code) {
  const id = CODE_TO_ID.get(code);
  return id === undefined ? -1 : id;
}

export function idToCode(id) {
  return ALL_TILES[id] || null;
}

export function tileSuit(code) {
  return typeof code === 'string' && code.length >= 2 ? code[0] : '';
}

export function tileRank(code) {
  return typeof code === 'string' && code.length >= 2 ? Number(code.slice(1)) : 0;
}

export function isSuitId(id) {
  return id >= 0 && id < SUIT_ID_COUNT;
}

export function isHonorId(id) {
  return id >= HONOR_ID_START && id < FLOWER_ID_START;
}

export function isFlowerId(id) {
  return id >= FLOWER_ID_START && id < TILE_KIND_COUNT;
}

export function isSuitTile(code) {
  return isSuitId(codeToId(code));
}

export function isHonorTile(code) {
  return isHonorId(codeToId(code));
}

export function isFlowerTile(code) {
  return isFlowerId(codeToId(code));
}

/** 幺九牌（数牌 1、9） */
export function isTerminalId(id) {
  if (!isSuitId(id)) return false;
  const r = (id % 9) + 1;
  return r === 1 || r === 9;
}

/** 幺九字牌（十三幺用） */
export function isTerminalOrHonorId(id) {
  return isTerminalId(id) || isHonorId(id);
}

export function tileLabel(code) {
  const s = tileSuit(code);
  const r = tileRank(code);
  if (s === HONOR_SUIT && r >= 1 && r <= 7) return HONOR_NAMES[r];
  if (s === FLOWER_SUIT && r >= 1 && r <= 8) return FLOWER_NAMES[r];
  if (!SUIT_NAMES[s] || r < 1 || r > 9) return String(code);
  return `${RANK_CN[r]}${SUIT_NAMES[s]}`;
}

function resolveListOption(option, fullList) {
  if (option === true) return [...fullList];
  if (Array.isArray(option)) return option.filter((c) => fullList.includes(c));
  return [];
}

/** 返回某个牌组用到的所有牌种（不重复） */
export function tileKindsOfSet(tileSet = DEFAULT_TILE_SET) {
  const suits = Array.isArray(tileSet.suits) ? tileSet.suits.filter((s) => SUITS.includes(s)) : SUITS;
  const kinds = SUIT_TILES.filter((c) => suits.includes(tileSuit(c)));
  kinds.push(...resolveListOption(tileSet.honors, HONOR_TILES));
  kinds.push(...resolveListOption(tileSet.flowers, FLOWER_TILES));
  return kinds;
}

export function createDeck(tileSet = DEFAULT_TILE_SET) {
  const copies = Number(tileSet.copies) > 0 ? Number(tileSet.copies) : 4;
  const deck = [];
  for (const code of tileKindsOfSet(tileSet)) {
    const n = isFlowerTile(code) ? 1 : copies;
    for (let i = 0; i < n; i += 1) {
      deck.push(code);
    }
  }
  return deck;
}

export function shuffleDeck(deck) {
  const arr = [...deck];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function countsFromTiles(tiles) {
  const counts = new Int8Array(TILE_KIND_COUNT);
  for (const code of tiles) {
    const id = codeToId(code);
    if (id >= 0) {
      counts[id] += 1;
    }
  }
  return counts;
}

const SORT_SUIT_ORDER = { W: 0, T: 1, B: 2, Z: 3, H: 4 };

export function sortHand(tiles, voidSuit = null) {
  return [...tiles].sort((a, b) => {
    const sa = tileSuit(a);
    const sb = tileSuit(b);
    const aVoid = voidSuit && sa === voidSuit ? 1 : 0;
    const bVoid = voidSuit && sb === voidSuit ? 1 : 0;
    if (aVoid !== bVoid) return aVoid - bVoid;
    if (sa !== sb) return (SORT_SUIT_ORDER[sa] ?? 9) - (SORT_SUIT_ORDER[sb] ?? 9);
    return tileRank(a) - tileRank(b);
  });
}

export function countSuitTiles(tiles) {
  const res = { W: 0, T: 0, B: 0 };
  for (const t of tiles) {
    const s = tileSuit(t);
    if (res[s] !== undefined) res[s] += 1;
  }
  return res;
}
