import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../src/db.js';
import { createFirestoreSync } from '../src/firestoreSync.js';
import { hashPassword, verifyPassword } from '../src/auth.js';

function createMockFirestoreFetch() {
  const docs = new Map();
  const operations = [];

  const extractDocPath = (urlStr) => {
    const marker = '/documents/';
    const idx = urlStr.indexOf(marker);
    if (idx === -1) throw new Error(`Unexpected URL: ${urlStr}`);
    return urlStr
      .slice(idx + marker.length)
      .split('/')
      .map((s) => decodeURIComponent(s))
      .join('/');
  };

  const fetchImpl = async (urlStr, init = {}) => {
    const method = init.method || 'GET';
    const docPath = extractDocPath(urlStr);
    operations.push({ method, docPath });

    assert.equal(init.headers?.Authorization, 'Bearer mock-token');

    if (method === 'GET') {
      if (!docs.has(docPath)) {
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
      }
      return new Response(JSON.stringify(structuredClone(docs.get(docPath))), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'PATCH') {
      const body = JSON.parse(init.body);
      docs.set(docPath, body);
      return new Response(JSON.stringify(structuredClone(body)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'DELETE') {
      docs.delete(docPath);
      return new Response('{}', { status: 200 });
    }

    return new Response('Unsupported method', { status: 405 });
  };

  return { docs, operations, fetchImpl };
}

function makeTempDbPath(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mj-fs-sync-${name}-`));
  return { dir, dbPath: path.join(dir, 'majiang.db') };
}

function removeDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm', '.snap.tmp', '.restore.tmp']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

test('firestoreSync: persists SQLite snapshot across restarts, skips unchanged hash, chunks & cleans old generations', async () => {
  const { dir, dbPath } = makeTempDbPath('roundtrip');
  const mock = createMockFirestoreFetch();
  const silentLogger = { log() {}, error() {} };

  try {
    // First boot: no remote snapshot yet
    const sync1 = createFirestoreSync({
      projectId: 'test-proj',
      databaseId: 'test-db',
      dbPath,
      chunkByteSize: 128, // Force multi-chunk upload & reassembly
      debounceMs: 50,
      fetchImpl: mock.fetchImpl,
      getAccessToken: async () => 'mock-token',
      logger: silentLogger,
    });

    const r0 = await sync1.restoreIfPresent();
    assert.equal(r0.restored, false);
    assert.equal(sync1.wasRestored, false);

    const db1 = initDb(dbPath, { onMutate: () => sync1.scheduleSync() });
    sync1.attachSqlite(db1.sqlite);

    const user = db1.createUser({
      username: 'alice_test',
      nickname: '阿丽',
      passwordHash: hashPassword('secret123'),
      chips: 2345,
    });
    db1.createSession('tok_alice_123', user.id, Date.now(), Date.now() + 60_000);
    db1.updateSettings({ announcement: '茶馆开业啦' });

    const flush1 = await sync1.flushNow();
    assert.equal(flush1.synced, true);
    assert.ok(flush1.chunks >= 2, `expected multi-chunk upload, got ${flush1.chunks}`);

    // Verify all chunks were uploaded BEFORE the metadata commit
    const patchOps = mock.operations.filter((o) => o.method === 'PATCH');
    assert.equal(patchOps.at(-1).docPath, '_sqlite_snapshots/main');
    for (let i = 0; i < patchOps.length - 1; i += 1) {
      assert.ok(patchOps[i].docPath.startsWith(`_sqlite_snapshots/main/chunks/${flush1.generation}_`));
    }

    // Flushing again without changes should skip upload
    const flushUnchanged = await sync1.flushNow();
    assert.equal(flushUnchanged.synced, false);
    assert.equal(flushUnchanged.unchanged, true);

    // Second mutation creates a new generation and cleans up old generation's chunks
    db1.setUserChips(user.id, 8888);
    const flush2 = await sync1.flushNow();
    assert.equal(flush2.synced, true);
    assert.notEqual(flush2.generation, flush1.generation);

    const oldChunkKeys = [...mock.docs.keys()].filter((k) =>
      k.startsWith(`_sqlite_snapshots/main/chunks/${flush1.generation}_`)
    );
    assert.equal(oldChunkKeys.length, 0, 'old generation chunks should be cleaned up');

    db1.close();

    // Simulate container restart / scale-to-zero losing local SQLite files
    removeDbFiles(dbPath);
    assert.equal(fs.existsSync(dbPath), false);

    // Second boot: restore from mock Firestore
    const sync2 = createFirestoreSync({
      projectId: 'test-proj',
      databaseId: 'test-db',
      dbPath,
      chunkByteSize: 128,
      fetchImpl: mock.fetchImpl,
      getAccessToken: async () => 'mock-token',
      logger: silentLogger,
    });

    const r1 = await sync2.restoreIfPresent();
    assert.equal(r1.restored, true);
    assert.equal(sync2.wasRestored, true);

    const db2 = initDb(dbPath);
    const restoredUser = db2.getUserByUsername('alice_test');
    assert.ok(restoredUser);
    assert.equal(restoredUser.nickname, '阿丽');
    assert.equal(restoredUser.chips, 8888);
    assert.equal(verifyPassword('secret123', restoredUser.password_hash), true);

    const restoredSession = db2.getSession('tok_alice_123');
    assert.ok(restoredSession);
    assert.equal(restoredSession.user_id, restoredUser.id);

    const restoredSettings = db2.getAllSettings();
    assert.equal(restoredSettings.announcement, '茶馆开业啦');

    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('firestoreSync: handles corrupted checksum gracefully without crashing', async () => {
  const { dir, dbPath } = makeTempDbPath('corrupt');
  const mock = createMockFirestoreFetch();
  const errors = [];
  const logger = {
    log() {},
    error: (...args) => errors.push(args.join(' ')),
  };

  try {
    const sync1 = createFirestoreSync({
      projectId: 'test-proj',
      databaseId: 'test-db',
      dbPath,
      fetchImpl: mock.fetchImpl,
      getAccessToken: async () => 'mock-token',
      logger,
    });
    const db1 = initDb(dbPath);
    sync1.attachSqlite(db1.sqlite);
    const flush1 = await sync1.flushNow();
    assert.equal(flush1.synced, true);
    db1.close();

    // Corrupt expected sha256 in metadata
    const meta = mock.docs.get('_sqlite_snapshots/main');
    meta.fields.sha256.stringValue = '0'.repeat(64);
    removeDbFiles(dbPath);

    const sync2 = createFirestoreSync({
      projectId: 'test-proj',
      databaseId: 'test-db',
      dbPath,
      fetchImpl: mock.fetchImpl,
      getAccessToken: async () => 'mock-token',
      logger,
    });
    const res = await sync2.restoreIfPresent();
    assert.equal(res.restored, false);
    assert.ok(res.error);
    assert.equal(sync2.wasRestored, false);
    assert.ok(errors.some((msg) => msg.includes('checksum mismatch')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
