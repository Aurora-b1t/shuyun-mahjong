import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const SQLITE_HEADER = 'SQLite format 3\0';
const DEFAULT_CHUNK_BYTE_SIZE = 500 * 1024;
const DEFAULT_DEBOUNCE_MS = 1500;

function encodeDocPath(docPath) {
  return docPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function readErrorSnippet(res) {
  try {
    const text = await res.text();
    return text.slice(0, 300);
  } catch {
    return '';
  }
}

export function createFirestoreSync({
  projectId,
  databaseId,
  dbPath,
  chunkByteSize = DEFAULT_CHUNK_BYTE_SIZE,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  fetchImpl = globalThis.fetch,
  getAccessToken,
  logger = console,
} = {}) {
  if (!projectId || !databaseId || !dbPath || dbPath === ':memory:') {
    throw new Error('createFirestoreSync requires projectId, databaseId, and a file dbPath');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is required for Firestore sync');
  }

  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents`;
  const metaDocPath = '_sqlite_snapshots/main';
  const chunksCollectionPath = '_sqlite_snapshots/main/chunks';

  let cachedToken = '';
  let cachedTokenExpiresAt = 0;

  async function resolveAccessToken() {
    if (typeof getAccessToken === 'function') {
      return getAccessToken();
    }
    const now = Date.now();
    if (cachedToken && cachedTokenExpiresAt - now > 60_000) {
      return cachedToken;
    }
    const res = await fetchImpl(METADATA_TOKEN_URL, {
      headers: { 'Metadata-Flavor': 'Google' },
    });
    if (!res.ok) {
      const snippet = await readErrorSnippet(res);
      throw new Error(`Metadata token request failed (${res.status}): ${snippet}`);
    }
    const data = await res.json();
    if (!data?.access_token) {
      throw new Error('Metadata token response missing access_token');
    }
    const expiresInSec = Number(data.expires_in) || 300;
    cachedToken = data.access_token;
    cachedTokenExpiresAt = now + expiresInSec * 1000;
    return cachedToken;
  }

  async function firestoreRequest(method, docPath, bodyObj) {
    const token = await resolveAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
    };
    const init = { method, headers };
    if (bodyObj !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(bodyObj);
    }
    return fetchImpl(`${baseUrl}/${encodeDocPath(docPath)}`, init);
  }

  let sqliteRef = null;
  let restored = false;
  let lastSyncedSha256 = '';
  let currentGeneration = '';
  let currentChunkCount = 0;
  let dirty = false;
  let pendingResync = false;
  let debounceTimer = null;
  let inFlight = null;

  function clearTimer() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  async function deleteChunksBestEffort(generation, count) {
    if (!generation || count <= 0) return;
    for (let i = 0; i < count; i += 1) {
      try {
        await firestoreRequest('DELETE', `${chunksCollectionPath}/${generation}_${i}`);
      } catch {
        // Ignore cleanup errors; the active meta doc already points to the new generation
      }
    }
  }

  async function restoreIfPresent() {
    try {
      const metaRes = await firestoreRequest('GET', metaDocPath);
      if (metaRes.status === 404) {
        logger.log?.('[firestoreSync] No existing snapshot in Firestore; starting fresh');
        return { restored: false };
      }
      if (!metaRes.ok) {
        const snippet = await readErrorSnippet(metaRes);
        throw new Error(`GET meta failed (${metaRes.status}): ${snippet}`);
      }

      const metaDoc = await metaRes.json();
      const fields = metaDoc?.fields || {};
      const generation = String(fields.generation?.stringValue || '');
      const chunkCount = Number(fields.chunkCount?.integerValue ?? 0);
      const expectedSha256 = String(fields.sha256?.stringValue || '');

      if (!generation || !Number.isInteger(chunkCount) || chunkCount <= 0 || !expectedSha256) {
        throw new Error('Firestore snapshot metadata is incomplete or invalid');
      }

      const buffers = [];
      for (let i = 0; i < chunkCount; i += 1) {
        const chunkRes = await firestoreRequest('GET', `${chunksCollectionPath}/${generation}_${i}`);
        if (!chunkRes.ok) {
          const snippet = await readErrorSnippet(chunkRes);
          throw new Error(`GET chunk ${i} failed (${chunkRes.status}): ${snippet}`);
        }
        const chunkDoc = await chunkRes.json();
        const b64 = chunkDoc?.fields?.data?.bytesValue;
        if (typeof b64 !== 'string') {
          throw new Error(`Chunk ${i} missing bytesValue`);
        }
        buffers.push(Buffer.from(b64, 'base64'));
      }

      const compressedBuf = Buffer.concat(buffers);
      const actualSha256 = crypto.createHash('sha256').update(compressedBuf).digest('hex');
      if (actualSha256 !== expectedSha256) {
        throw new Error(
          `Snapshot checksum mismatch (expected=${expectedSha256}, actual=${actualSha256})`
        );
      }

      const rawBuf = zlib.gunzipSync(compressedBuf);
      if (rawBuf.length < 16 || rawBuf.subarray(0, 16).toString('utf8') !== SQLITE_HEADER) {
        throw new Error('Restored payload is not a valid SQLite database');
      }

      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      fs.rmSync(`${dbPath}-wal`, { force: true });
      fs.rmSync(`${dbPath}-shm`, { force: true });

      const tmpPath = `${dbPath}.restore.tmp`;
      fs.writeFileSync(tmpPath, rawBuf);
      fs.renameSync(tmpPath, dbPath);

      lastSyncedSha256 = actualSha256;
      currentGeneration = generation;
      currentChunkCount = chunkCount;
      restored = true;
      dirty = false;

      logger.log?.(
        `[firestoreSync] Restored SQLite snapshot (generation=${generation}, chunks=${chunkCount}, bytes=${rawBuf.length})`
      );
      return { restored: true, generation, bytes: rawBuf.length };
    } catch (err) {
      logger.error?.('[firestoreSync] restore failed:', err.message);
      return { restored: false, error: err };
    }
  }

  function attachSqlite(sqlite) {
    sqliteRef = sqlite;
  }

  function scheduleSync() {
    dirty = true;
    clearTimer();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushNow();
    }, debounceMs);
    debounceTimer.unref?.();
  }

  async function doFlushOnce() {
    if (!sqliteRef) {
      return { synced: false };
    }

    const snapPath = `${dbPath}.snap.tmp`;
    try {
      fs.rmSync(snapPath, { force: true });
      const escaped = snapPath.replace(/'/g, "''");
      sqliteRef.exec(`VACUUM INTO '${escaped}'`);
      const rawBuf = fs.readFileSync(snapPath);
      fs.rmSync(snapPath, { force: true });

      const compressedBuf = zlib.gzipSync(rawBuf, { level: 6 });
      const sha256 = crypto.createHash('sha256').update(compressedBuf).digest('hex');
      if (sha256 === lastSyncedSha256) {
        dirty = false;
        return { synced: false, unchanged: true };
      }

      const newGen = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const chunks = [];
      for (let offset = 0; offset < compressedBuf.length || chunks.length === 0; offset += chunkByteSize) {
        chunks.push(compressedBuf.subarray(offset, offset + chunkByteSize));
      }

      for (let i = 0; i < chunks.length; i += 1) {
        const res = await firestoreRequest('PATCH', `${chunksCollectionPath}/${newGen}_${i}`, {
          fields: {
            generation: { stringValue: newGen },
            index: { integerValue: String(i) },
            data: { bytesValue: chunks[i].toString('base64') },
          },
        });
        if (!res.ok) {
          const snippet = await readErrorSnippet(res);
          throw new Error(`PATCH chunk ${i} failed (${res.status}): ${snippet}`);
        }
      }

      const metaRes = await firestoreRequest('PATCH', metaDocPath, {
        fields: {
          generation: { stringValue: newGen },
          chunkCount: { integerValue: String(chunks.length) },
          byteLength: { integerValue: String(compressedBuf.length) },
          sha256: { stringValue: sha256 },
          updatedAt: { integerValue: String(Date.now()) },
        },
      });
      if (!metaRes.ok) {
        const snippet = await readErrorSnippet(metaRes);
        throw new Error(`PATCH meta failed (${metaRes.status}): ${snippet}`);
      }

      const prevGen = currentGeneration;
      const prevCount = currentChunkCount;
      lastSyncedSha256 = sha256;
      currentGeneration = newGen;
      currentChunkCount = chunks.length;
      dirty = false;

      logger.log?.(
        `[firestoreSync] Synced SQLite snapshot (generation=${newGen}, chunks=${chunks.length}, raw=${rawBuf.length}B, gz=${compressedBuf.length}B)`
      );

      if (prevGen && prevGen !== newGen) {
        await deleteChunksBestEffort(prevGen, prevCount);
      }

      return {
        synced: true,
        generation: newGen,
        chunks: chunks.length,
        rawBytes: rawBuf.length,
        compressedBytes: compressedBuf.length,
      };
    } catch (err) {
      fs.rmSync(snapPath, { force: true });
      logger.error?.('[firestoreSync] sync failed:', err.message);
      return { synced: false, error: err };
    }
  }

  async function flushNow() {
    clearTimer();
    if (inFlight) {
      pendingResync = true;
      await inFlight;
      if (dirty || pendingResync) {
        pendingResync = false;
        return flushNow();
      }
      return { synced: false };
    }

    inFlight = (async () => {
      let lastResult = { synced: false };
      do {
        pendingResync = false;
        lastResult = await doFlushOnce();
        if (lastResult?.error) break;
      } while (pendingResync);
      return lastResult;
    })();

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return {
    get wasRestored() {
      return restored;
    },
    restoreIfPresent,
    attachSqlite,
    scheduleSync,
    flushNow,
  };
}

export function createFirestoreSyncFromEnv({ dbPath } = {}) {
  const projectId = process.env.FIRESTORE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';
  const databaseId = process.env.FIRESTORE_DATABASE_ID || '';
  if (!projectId || !databaseId || !dbPath || dbPath === ':memory:') {
    return null;
  }
  return createFirestoreSync({ projectId, databaseId, dbPath });
}
