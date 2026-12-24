import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.resolve(MOBILE_DIR, '../public');
const WWW_DIR = path.resolve(MOBILE_DIR, 'www');
const ANDROID_DIR = path.resolve(MOBILE_DIR, 'android');

const EXCLUDED_REL_PATHS = new Set([
  'admin.html',
  'css/admin.css',
  'js/adminApp.js',
]);

const DEFAULT_SERVER_ORIGIN = 'http://10.0.2.2:3000';

function readLocalEnvServerOrigin() {
  const envPath = path.resolve(MOBILE_DIR, '.env.local');
  if (!fs.existsSync(envPath)) return '';
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^SERVER_ORIGIN\s*=\s*(.*)$/);
    if (!match) continue;
    return match[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return '';
}

const serverOrigin = (process.env.SERVER_ORIGIN || readLocalEnvServerOrigin() || DEFAULT_SERVER_ORIGIN)
  .trim()
  .replace(/\/+$/, '');
const skipCapSync = process.argv.includes('--no-cap-sync');

function copyRecursive(srcDir, destDir, relBase = '') {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (EXCLUDED_REL_PATHS.has(rel)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath, rel);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(WWW_DIR, { recursive: true, force: true });
copyRecursive(PUBLIC_DIR, WWW_DIR);

const runtimeEnvContent = `window.__APP_CONFIG__ = Object.freeze({ serverOrigin: ${JSON.stringify(serverOrigin)} });\n`;
fs.writeFileSync(path.join(WWW_DIR, 'runtime-env.js'), runtimeEnvContent, 'utf8');

const indexPath = path.join(WWW_DIR, 'index.html');
let indexHtml = fs.readFileSync(indexPath, 'utf8');
const targetTag = '<script type="module" src="/js/gameApp.js"></script>';
if (!indexHtml.includes('/runtime-env.js')) {
  if (!indexHtml.includes(targetTag)) {
    throw new Error(`Could not find ${targetTag} in mobile/www/index.html`);
  }
  indexHtml = indexHtml.replace(
    targetTag,
    `<script src="/runtime-env.js"></script>\n  ${targetTag}`
  );
  fs.writeFileSync(indexPath, indexHtml, 'utf8');
}

console.log(`[sync-web] Synced public/ -> mobile/www/ (SERVER_ORIGIN=${serverOrigin})`);

if (!skipCapSync && fs.existsSync(ANDROID_DIR)) {
  console.log('[sync-web] Running npx cap sync android...');
  execSync('npx cap sync android', { cwd: MOBILE_DIR, stdio: 'inherit' });
}
