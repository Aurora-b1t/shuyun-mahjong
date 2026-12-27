import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { initDb } from './db.js';
import { extractToken } from './auth.js';
import { WebSocketServer } from './ws.js';
import { RoomManager } from './roomManager.js';
import { handlePlayerApi, sendJson, parseCorsOrigins, applyCorsHeaders } from './routes/api.js';
import { handleAdminApi } from './routes/adminApi.js';
import { createFirestoreSyncFromEnv } from './firestoreSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
};

export function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

function serveStaticFile(res, relPath) {
  const safePath = path.resolve(PUBLIC_DIR, `.${relPath}`);
  if (!safePath.startsWith(PUBLIC_DIR + path.sep) && safePath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
    return false;
  }

  const ext = path.extname(safePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(safePath);
  const cacheControl =
    ext === '.html'
      ? 'no-cache'
      : relPath.startsWith('/assets/')
        ? 'public, max-age=86400'
        : 'public, max-age=300';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': cacheControl,
  });
  res.end(buf);
  return true;
}

export async function createAppServer(options = {}) {
  const port = options.port ?? (Number(process.env.PORT) || 3000);
  const host = options.host ?? '0.0.0.0';
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? path.resolve(__dirname, '../data/majiang.db');

  const firestoreSync =
    options.firestoreSync !== undefined
      ? options.firestoreSync
      : createFirestoreSyncFromEnv({ dbPath });
  let restoreResult = null;
  if (firestoreSync) {
    restoreResult = await firestoreSync.restoreIfPresent();
  }

  const db = initDb(dbPath, {
    botDelayMs: options.botDelayMs,
    onMutate: firestoreSync ? () => firestoreSync.scheduleSync() : undefined,
  });
  if (firestoreSync) {
    firestoreSync.attachSqlite(db.sqlite);
    if (!restoreResult?.restored && !restoreResult?.error) {
      await firestoreSync.flushNow();
    }
  }

  const roomManager = new RoomManager(db, { port, lanUrls: [] });
  const corsOrigins = parseCorsOrigins(options.corsOrigins ?? process.env.CORS_ORIGINS);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://localhost');
      const pathname = urlObj.pathname;

      if (pathname.startsWith('/api/')) {
        applyCorsHeaders(req, res, corsOrigins);
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
      }

      if (pathname.startsWith('/api/admin/')) {
        const handled = await handleAdminApi(req, res, pathname, urlObj, { db, roomManager });
        if (handled !== false) return;
        return sendJson(res, 404, { error: 'Admin API endpoint not found' });
      }

      if (pathname.startsWith('/api/')) {
        const handled = await handlePlayerApi(req, res, pathname, { db, roomManager });
        if (handled !== false) return;
        return sendJson(res, 404, { error: 'API endpoint not found' });
      }

      // Static routes
      if (pathname === '/' || pathname === '/index.html') {
        if (serveStaticFile(res, '/index.html')) return;
      }
      if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html') {
        if (serveStaticFile(res, '/admin.html')) return;
      }

      if (serveStaticFile(res, pathname)) return;

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });

  const wss = new WebSocketServer(server, {
    path: '/ws',
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? 25000,
  });

  wss.on('connection', (client, req) => {
    const token = extractToken(req);
    roomManager.attachClient(client, token);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const actualPort = server.address().port;
      roomManager.setServerInfo({
        port: actualPort,
        lanUrls: getLanUrls(actualPort),
      });
      resolve();
    });
  });

  const actualPort = server.address().port;

  return {
    server,
    wss,
    db,
    roomManager,
    firestoreSync,
    port: actualPort,
    async close() {
      roomManager.close();
      wss.close();
      await new Promise((resolve) => server.close(() => resolve()));
      if (firestoreSync) {
        await firestoreSync.flushNow();
      }
      db.close();
    },
  };
}

// Direct CLI entry
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createAppServer()
    .then((app) => {
      let shuttingDown = false;
      const shutdown = (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`Received ${signal}, flushing state and shutting down...`);
        app
          .close()
          .then(() => process.exit(0))
          .catch((err) => {
            console.error('Graceful shutdown failed:', err);
            process.exit(1);
          });
      };
      process.once('SIGTERM', () => shutdown('SIGTERM'));
      process.once('SIGINT', () => shutdown('SIGINT'));

      const lanUrls = getLanUrls(app.port);
      console.log('==============================================');
      console.log('  蜀韵茶馆 · Web 四川麻将（血战到底）已启动');
      console.log('==============================================');
      console.log(`  本机游玩地址: http://localhost:${app.port}`);
      for (const u of lanUrls) {
        console.log(`  局域网联机地址: ${u}`);
      }
      console.log(`  后台管理地址: http://localhost:${app.port}/admin`);
      console.log(`  默认管理员账号: ${process.env.ADMIN_USER || 'admin'} / ${process.env.ADMIN_PASS || 'admin123'}`);
      console.log('==============================================');
    })
    .catch((err) => {
      console.error('Server startup failed:', err);
      process.exit(1);
    });
}
