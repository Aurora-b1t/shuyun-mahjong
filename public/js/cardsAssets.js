/**
 * 扑克牌美术资源渲染与预加载模块（供斗地主及后续棋牌玩法共用）。
 *
 * 牌面采用欢乐斗地主式极简矢量设计（纯白牌面 + 清晰数字 + 单花色矢量图标，
 * 大小王使用竖排「大/小王」与简约皇冠），无需加载外部 PNG 即可极速高清渲染；
 * 牌背继续复用本地 `/assets/cards/BACK.svg`（异常自动回退 jsDelivr CDN）。
 */

export const CARD_CDN_BASE = 'https://cdn.jsdelivr.net/gh/Webisso/playing-cards@main/png';
export const CARD_BACK_CDN_URL = 'https://cdn.jsdelivr.net/gh/richardschneider/cardsJS@master/cards/BLUE_BACK.svg';
export const CARD_LOCAL_BASE = '/assets/cards';

const SUIT_NAMES = { S: '黑桃', H: '红桃', C: '梅花', D: '方片' };
const SUIT_SYMBOLS = { S: '♠', H: '♥', C: '♣', D: '♦' };
const SUIT_FILE_NAMES = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
const RANK_FILE_NAMES = {
  A: 'ace',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': '9',
  '10': '10',
  J: 'jack',
  Q: 'queen',
  K: 'king',
};

const SUIT_SVGS = {
  H: '<svg class="pk-suit-svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
  D: '<svg class="pk-suit-svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1.8C14.2 5.9 16.8 9.2 20.6 12C16.8 14.8 14.2 18.1 12 22.2C9.8 18.1 7.2 14.8 3.4 12C7.2 9.2 9.8 5.9 12 1.8Z"/></svg>',
  S: '<svg class="pk-suit-svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2C10.5 4.8 3.5 9.2 3.5 14C3.5 16.8 5.6 18.6 8.1 18.6C9.6 18.6 10.8 17.9 11.4 16.8C11.2 18.8 10.3 20.5 8.5 21.8H15.5C13.7 20.5 12.8 18.8 12.6 16.8C13.2 17.9 14.4 18.6 15.9 18.6C18.4 18.6 20.5 16.8 20.5 14C20.5 9.2 13.5 4.8 12 2Z"/></svg>',
  C: '<svg class="pk-suit-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.2" r="4.3" fill="currentColor"/><circle cx="7.3" cy="13.5" r="4.3" fill="currentColor"/><circle cx="16.7" cy="13.5" r="4.3" fill="currentColor"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/><path fill="currentColor" d="M11.3 14.5C11.1 17.8 10.2 20.1 8.4 21.8H15.6C13.8 20.1 12.9 17.8 12.7 14.5Z"/></svg>',
};

function renderJokerCrownSvg(isBig) {
  const accent = isBig ? '#f59e0b' : '#94a3b8';
  return `<svg class="pk-suit-svg pk-joker-crown-svg" viewBox="0 0 36 32" aria-hidden="true">
    <path fill="currentColor" d="M4 23L2.5 11.5L11 16.5L18 7.5L25 16.5L33.5 11.5L32 23Z"/>
    <rect x="4" y="24.5" width="28" height="4.2" rx="2.1" fill="currentColor"/>
    <circle cx="2.8" cy="10.2" r="2.3" fill="${accent}"/>
    <circle cx="18" cy="6.2" r="2.8" fill="${accent}"/>
    <circle cx="33.2" cy="10.2" r="2.3" fill="${accent}"/>
    <path fill="${accent}" d="M18 14.2L20.8 18L18 21.8L15.2 18Z"/>
  </svg>`;
}

const VALID_CARD_RE = /^(?:[SHCD](?:[2-9]|10|[JQKA])|BJ|RJ)$/;
const MULTI_DECK_SUFFIX_RE = /#[1-9]\d*$/;

export function baseCardCode(code) {
  return String(code || '').replace(MULTI_DECK_SUFFIX_RE, '');
}

export const ALL_CARD_CODES = [
  ...['S', 'H', 'C', 'D'].flatMap((s) =>
    ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'].map((r) => `${s}${r}`)
  ),
  'BJ',
  'RJ',
];

let assetMode = 'local'; // 'local' | 'cdn'
const preloaded = new Set();

export function setCardAssetMode(mode) {
  assetMode = mode === 'cdn' ? 'cdn' : 'local';
}

export function cardLabel(code) {
  const s = baseCardCode(code);
  if (s === 'BJ') return '小王';
  if (s === 'RJ') return '大王';
  if (s === 'BACK') return '牌背';
  if (!VALID_CARD_RE.test(s)) return s;
  return `${SUIT_NAMES[s[0]]}${s.slice(1)}`;
}

export function cardShortLabel(code) {
  const s = baseCardCode(code);
  if (s === 'BJ') return '小王';
  if (s === 'RJ') return '大王';
  if (!VALID_CARD_RE.test(s)) return s;
  return `${SUIT_SYMBOLS[s[0]]}${s.slice(1)}`;
}

export function cardCdnUrl(code) {
  const s = baseCardCode(code);
  if (s === 'BACK') return CARD_BACK_CDN_URL;
  if (s === 'BJ') return `${CARD_CDN_BASE}/black_joker.png`;
  if (s === 'RJ') return `${CARD_CDN_BASE}/red_joker.png`;
  if (!VALID_CARD_RE.test(s)) return '';
  if (s === 'SA') return `${CARD_CDN_BASE}/ace_of_spades2.png`;
  const suitFile = SUIT_FILE_NAMES[s[0]];
  const rankFile = RANK_FILE_NAMES[s.slice(1)];
  return `${CARD_CDN_BASE}/${rankFile}_of_${suitFile}.png`;
}

export function cardLocalUrl(code) {
  const s = baseCardCode(code);
  if (s === 'BACK') return `${CARD_LOCAL_BASE}/BACK.svg`;
  if (!VALID_CARD_RE.test(s)) return '';
  return `${CARD_LOCAL_BASE}/${s}.png`;
}

export function cardPrimaryUrl(code) {
  return assetMode === 'cdn' ? cardCdnUrl(code) : cardLocalUrl(code);
}

export function cardFallbackUrl(code) {
  return assetMode === 'cdn' ? cardLocalUrl(code) : cardCdnUrl(code);
}

function escapeAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * 渲染单张扑克牌（欢乐斗地主式极简矢量牌面：清晰数字 + 单花色矢量图标）。
 * @param {string} code 牌编码（如 'SA', 'H10', 'BJ', 'RJ'）
 * @param {{ size?: 'hand'|'played'|'mini'|'bottom', selected?: boolean, landlordBadge?: boolean, allyBadge?: boolean, extraClass?: string, attrs?: string }} [opts]
 */
export function renderCardHtml(code, opts = {}) {
  const rawKey = String(code || '');
  const key = baseCardCode(rawKey);
  const size = opts.size || 'hand';
  const isJoker = key === 'BJ' || key === 'RJ';
  const isRed = key === 'RJ' || key[0] === 'H' || key[0] === 'D';
  const classes = [
    'pk-card',
    `pk-card-${size}`,
    isRed ? 'pk-suit-red' : 'pk-suit-black',
    key === 'BJ' ? 'pk-card-bj' : '',
    key === 'RJ' ? 'pk-card-rj' : '',
    opts.selected ? 'selected' : '',
    opts.extraClass || '',
  ]
    .filter(Boolean)
    .join(' ');

  const landlordCorner = opts.landlordBadge
    ? '<span class="pk-landlord-corner" title="地主牌">地主</span>'
    : '';
  const allyCorner = opts.allyBadge
    ? '<span class="pk-ally-corner" title="盟友牌（打出即亮明队友身份）">盟友</span>'
    : '';

  let faceHtml = '';
  if (isJoker) {
    faceHtml = `<div class="pk-card-face pk-joker-face">
      <div class="pk-corner pk-corner-joker">
        <span class="pk-joker-char">${key === 'RJ' ? '大' : '小'}</span>
        <span class="pk-joker-char">王</span>
      </div>
      <div class="pk-center-suit pk-joker-emblem" aria-hidden="true">${renderJokerCrownSvg(key === 'RJ')}</div>
    </div>`;
  } else if (VALID_CARD_RE.test(key)) {
    const suit = key[0];
    const rank = key.slice(1);
    const suitSvg = SUIT_SVGS[suit];
    faceHtml = `<div class="pk-card-face">
      <div class="pk-corner">
        <span class="pk-rank ${rank === '10' ? 'pk-rank-10' : ''}">${escapeAttr(rank)}</span>
        <span class="pk-corner-suit" aria-hidden="true">${suitSvg}</span>
      </div>
      <div class="pk-center-suit" aria-hidden="true">${suitSvg}</div>
    </div>`;
  } else {
    faceHtml = `<span class="pk-card-fallback ${isRed ? 'red' : 'black'}">${escapeAttr(cardShortLabel(key))}</span>`;
  }

  return `<div class="${classes}" data-card="${escapeAttr(rawKey)}" aria-label="${escapeAttr(cardLabel(key))}" ${opts.attrs || ''}>${faceHtml}${landlordCorner}${allyCorner}</div>`;
}

/** 渲染扑克牌背面 */
export function renderCardBackHtml(opts = {}) {
  const size = opts.size || 'mini';
  const primary = cardPrimaryUrl('BACK');
  const fallback = cardFallbackUrl('BACK');
  const classes = ['pk-card', 'pk-card-back', `pk-card-${size}`, opts.extraClass || '']
    .filter(Boolean)
    .join(' ');

  return `<div class="${classes}" aria-label="牌背">
    <img class="pk-card-img" src="${escapeAttr(primary)}" data-fb-src="${escapeAttr(fallback)}" alt="牌背" draggable="false"
      onerror="if(!this.dataset.triedFb&&this.dataset.fbSrc){this.dataset.triedFb='1';this.src=this.dataset.fbSrc;}else{this.style.display='none';}" />
  </div>`;
}

/** 预加载牌背资源（极简牌面为纯矢量 HTML/SVG，无需额外网络预加载） */
export function preloadCardAssets(codes = ['BACK']) {
  if (typeof Image === 'undefined') return;
  for (const code of codes) {
    if (preloaded.has(code)) continue;
    const url = cardPrimaryUrl(code);
    if (!url) continue;
    preloaded.add(code);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    if (typeof img.decode === 'function') {
      img.decode().catch(() => {});
    }
  }
}
