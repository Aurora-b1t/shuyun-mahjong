import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../assets');
fs.mkdirSync(ASSETS_DIR, { recursive: true });

function backgroundSvg(size = 1024) {
  return `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="42%" r="68%">
      <stop offset="0%" stop-color="#1e6f50" />
      <stop offset="55%" stop-color="#103d2c" />
      <stop offset="100%" stop-color="#071913" />
    </radialGradient>
    <linearGradient id="goldBorder" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#f7de9e" />
      <stop offset="50%" stop-color="#d4a03c" />
      <stop offset="100%" stop-color="#f2d282" />
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#bgGrad)" />
  <circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.42}" fill="none" stroke="url(#goldBorder)" stroke-opacity="0.22" stroke-width="${Math.round(size * 0.008)}" />
</svg>`;
}

function tileEmblemGroup(cx, cy, scale = 1) {
  return `
  <g transform="translate(${cx}, ${cy}) scale(${scale})">
    <!-- Glow -->
    <circle cx="0" cy="0" r="300" fill="#e6b85c" opacity="0.10" />
    <!-- 3D Emerald Tile Base -->
    <rect x="-175" y="-220" width="350" height="465" rx="44" fill="#176a4b" />
    <!-- Tile Mid Edge -->
    <rect x="-175" y="-235" width="350" height="455" rx="44" fill="#d3c4a3" />
    <!-- Ivory Tile Face -->
    <rect x="-175" y="-250" width="350" height="450" rx="44" fill="#fcf8ee" stroke="#e8dcc0" stroke-width="6" />
    <!-- Inner Gold Frame -->
    <rect x="-143" y="-218" width="286" height="386" rx="28" fill="none" stroke="#d9aa4b" stroke-width="5" stroke-opacity="0.72" />
    <!-- Corner Bamboo/Coin Accents -->
    <circle cx="-110" cy="-185" r="10" fill="#1c7a56" opacity="0.75" />
    <circle cx="110" cy="-185" r="10" fill="#1c7a56" opacity="0.75" />
    <circle cx="-110" cy="135" r="10" fill="#1c7a56" opacity="0.75" />
    <circle cx="110" cy="135" r="10" fill="#1c7a56" opacity="0.75" />
    <!-- Center Red Medallion + Character -->
    <circle cx="0" cy="-35" r="114" fill="#b92d25" opacity="0.10" stroke="#b92d25" stroke-width="5" stroke-opacity="0.35" />
    <text x="0" y="20" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, SimHei, sans-serif" font-weight="900" font-size="168" fill="#c9362e">蜀</text>
    <text x="0" y="138" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, SimHei, sans-serif" font-weight="800" font-size="44" letter-spacing="8" fill="#156447">血战到底</text>
  </g>`;
}

function foregroundSvg(size = 1024) {
  return `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  ${tileEmblemGroup(size / 2, size / 2 + 12, 0.92)}
</svg>`;
}

function iconOnlySvg(size = 1024) {
  return `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="42%" r="68%">
      <stop offset="0%" stop-color="#1e6f50" />
      <stop offset="55%" stop-color="#103d2c" />
      <stop offset="100%" stop-color="#071913" />
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="180" fill="url(#bgGrad)" />
  <rect x="34" y="34" width="${size - 68}" height="${size - 68}" rx="154" fill="none" stroke="#e6b85c" stroke-opacity="0.45" stroke-width="10" />
  ${tileEmblemGroup(size / 2, size / 2 + 10, 1.15)}
</svg>`;
}

function splashSvg(size = 2732) {
  return `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="splashBg" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#195c43" />
      <stop offset="52%" stop-color="#0e3124" />
      <stop offset="100%" stop-color="#081a14" />
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#splashBg)" />
  ${tileEmblemGroup(size / 2, size / 2 - 70, 1.08)}
  <text x="${size / 2}" y="${size / 2 + 305}" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, SimHei, sans-serif" font-weight="900" font-size="92" letter-spacing="14" fill="#f5d896">蜀韵茶馆</text>
  <text x="${size / 2}" y="${size / 2 + 382}" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, SimHei, sans-serif" font-weight="600" font-size="38" letter-spacing="6" fill="#b7c9c0">川式麻将 · 血战到底</text>
</svg>`;
}

async function renderPng(svg, outName) {
  const outPath = path.join(ASSETS_DIR, outName);
  await sharp(Buffer.from(svg)).png().toFile(outPath);
  console.log(`[generate-brand-assets] Wrote ${outName}`);
}

await renderPng(iconOnlySvg(1024), 'icon-only.png');
await renderPng(foregroundSvg(1024), 'icon-foreground.png');
await renderPng(backgroundSvg(1024), 'icon-background.png');
await renderPng(splashSvg(2732), 'splash.png');
await renderPng(splashSvg(2732), 'splash-dark.png');
