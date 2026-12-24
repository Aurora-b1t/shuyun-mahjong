export const SUIT_NAMES = {
  W: '万',
  T: '筒',
  B: '条',
};

export const HONOR_NAMES = ['', '东', '南', '西', '北', '中', '发', '白'];
export const FLOWER_NAMES = ['', '春', '夏', '秋', '冬', '梅', '兰', '竹', '菊'];

const RANK_CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
// 有现成 SVG 美术资源的牌（/assets/tiles/<code>.svg）。
// 字牌 Z1-Z7、花牌 H1-H8 目前用内置矢量图绘制；以后补齐美术资源后把正则扩展为 /^([WTB][1-9]|Z[1-7]|H[1-8])$/ 即可。
const ASSET_TILE_RE = /^[WTB][1-9]$/;
const HONOR_TILE_RE = /^Z[1-7]$/;
const FLOWER_TILE_RE = /^H[1-8]$/;
const SUIT_TILE_CODES = ['W', 'T', 'B'].flatMap((s) => Array.from({ length: 9 }, (_, i) => `${s}${i + 1}`));
const HTML_CACHE = new Map();
const preloadedCodes = new Set();

export function tileLabel(code) {
  if (!code || code.length < 2) return String(code || '');
  const s = code[0];
  const r = Number(code.slice(1));
  if (s === 'Z' && r >= 1 && r <= 7) return HONOR_NAMES[r];
  if (s === 'H' && r >= 1 && r <= 8) return FLOWER_NAMES[r];
  if (!SUIT_NAMES[s] || r < 1 || r > 9) return code;
  return `${RANK_CN[r]}${SUIT_NAMES[s]}`;
}

export function isHonorTile(code) {
  return HONOR_TILE_RE.test(String(code || ''));
}

export function isFlowerTile(code) {
  return FLOWER_TILE_RE.test(String(code || ''));
}

const HONOR_COLORS = ['', '#1d2b4f', '#1d2b4f', '#1d2b4f', '#1d2b4f', '#c0262d', '#1f7a3a', '#2a5db0'];
const FLOWER_COLORS = ['', '#2f8f4e', '#c0262d', '#c77b16', '#2a5db0', '#b3306b', '#6a3fb0', '#2f8f4e', '#c77b16'];
const SVG_FONT = "'STKaiti','KaiTi','Kaiti SC','Noto Serif SC','SimSun',serif";

function renderHonorSvg(code) {
  const r = Number(code.slice(1));
  const label = tileLabel(code);
  const color = HONOR_COLORS[r];
  if (r === 7) {
    // 白板：蓝色双框
    return `<svg class="mj-tile-art mj-tile-art-gen" viewBox="0 0 64 88" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}">
      <rect x="12" y="14" width="40" height="60" rx="4" fill="none" stroke="${color}" stroke-width="4" />
      <rect x="19" y="21" width="26" height="46" rx="2" fill="none" stroke="${color}" stroke-width="2" />
    </svg>`;
  }
  const glyph = r === 6 ? '發' : label;
  return `<svg class="mj-tile-art mj-tile-art-gen" viewBox="0 0 64 88" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}">
    <text x="32" y="46" text-anchor="middle" dominant-baseline="central" font-family="${SVG_FONT}"
      font-size="44" font-weight="700" fill="${color}">${glyph}</text>
  </svg>`;
}

function renderFlowerSvg(code) {
  const r = Number(code.slice(1));
  const label = tileLabel(code);
  const color = FLOWER_COLORS[r];
  const corner = ((r - 1) % 4) + 1;
  return `<svg class="mj-tile-art mj-tile-art-gen" viewBox="0 0 64 88" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}">
    <circle cx="32" cy="48" r="22" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="1.5" stroke-opacity="0.5" />
    <text x="32" y="48" text-anchor="middle" dominant-baseline="central" font-family="${SVG_FONT}"
      font-size="34" font-weight="700" fill="${color}">${label}</text>
    <text x="10" y="16" text-anchor="middle" dominant-baseline="central" font-family="sans-serif"
      font-size="12" font-weight="700" fill="${color}">${corner}</text>
  </svg>`;
}

export function renderTileSvg(code) {
  const key = String(code || '');
  if (HTML_CACHE.has(key)) return HTML_CACHE.get(key);

  let html;
  if (ASSET_TILE_RE.test(key)) {
    html = `<img class="mj-tile-art" src="/assets/tiles/${key}.svg" alt="${tileLabel(key)}" draggable="false" />`;
  } else if (HONOR_TILE_RE.test(key)) {
    html = renderHonorSvg(key);
  } else if (FLOWER_TILE_RE.test(key)) {
    html = renderFlowerSvg(key);
  } else {
    const safe = key.replace(/[<>&"']/g, '');
    html = `<span class="mj-tile-fallback">${safe}</span>`;
  }

  HTML_CACHE.set(key, html);
  return html;
}

const BACK_SVG = `<svg class="mj-tile-back-svg" viewBox="0 0 64 88" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-label="牌背">
  <defs>
    <linearGradient id="mjBackGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#228f67" />
      <stop offset="55%" stop-color="#176a4b" />
      <stop offset="100%" stop-color="#0f4933" />
    </linearGradient>
    <pattern id="mjBackWeave" width="12" height="12" patternUnits="userSpaceOnUse">
      <path d="M6 0 L12 6 L6 12 L0 6 Z" fill="none" stroke="#9be5c7" stroke-width="0.6" opacity="0.22" />
    </pattern>
  </defs>
  <rect x="0.5" y="0.5" width="63" height="87" rx="6" fill="url(#mjBackGrad)" stroke="#0b3a28" stroke-width="1.5" />
  <rect x="5" y="5" width="54" height="78" rx="4" fill="url(#mjBackWeave)" stroke="#e6b85c" stroke-width="1.2" stroke-opacity="0.55" />
  <rect x="8.5" y="8.5" width="47" height="71" rx="2.5" fill="none" stroke="#78d4b0" stroke-width="0.8" stroke-opacity="0.45" />
  <path d="M32 22 L46 44 L32 66 L18 44 Z" fill="none" stroke="#f5d896" stroke-width="1.3" stroke-opacity="0.55" />
  <circle cx="32" cy="44" r="7" fill="#13593f" stroke="#f5d896" stroke-width="1.2" stroke-opacity="0.7" />
  <circle cx="32" cy="44" r="2.5" fill="#f5d896" fill-opacity="0.7" />
</svg>`;

export function renderTileBackSvg() {
  return BACK_SVG;
}

/**
 * 预加载牌面图片。
 * @param {string[]} [codes] 需要的牌种（例如玩法元数据里的 tileKinds）；默认预加载万筒条
 */
export function preloadTileAssets(codes = SUIT_TILE_CODES) {
  if (typeof Image === 'undefined') return;
  for (const code of codes || SUIT_TILE_CODES) {
    if (preloadedCodes.has(code) || !ASSET_TILE_RE.test(code)) continue;
    preloadedCodes.add(code);
    const img = new Image();
    img.src = `/assets/tiles/${code}.svg`;
  }
}
