const SERVER_ORIGIN_STORAGE_KEY = 'mj_server_origin_override';

export function isNativeApp() {
  return Boolean(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.());
}

export function normalizeServerOrigin(raw) {
  let trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }
    return url.origin;
  } catch {
    return '';
  }
}

export function getDefaultServerOrigin() {
  if (typeof window === 'undefined') return '';
  return normalizeServerOrigin(window.__APP_CONFIG__?.serverOrigin || '');
}

export function getServerOrigin() {
  if (isNativeApp()) {
    try {
      const override = normalizeServerOrigin(localStorage.getItem(SERVER_ORIGIN_STORAGE_KEY) || '');
      if (override) return override;
    } catch {
      // Ignore storage access errors
    }
  }
  return getDefaultServerOrigin();
}

export function setServerOriginOverride(raw) {
  const normalized = normalizeServerOrigin(raw);
  const def = getDefaultServerOrigin();
  try {
    if (!normalized || normalized === def) {
      localStorage.removeItem(SERVER_ORIGIN_STORAGE_KEY);
    } else {
      localStorage.setItem(SERVER_ORIGIN_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage access errors
  }
  return getServerOrigin();
}

export function apiUrl(path) {
  const p = String(path || '');
  if (/^https?:\/\//i.test(p)) return p;
  const origin = getServerOrigin();
  if (!origin) return p;
  return `${origin}${p.startsWith('/') ? p : `/${p}`}`;
}

export function wsUrl(path = '/ws', params = {}) {
  const cleanPath = String(path || '/ws').startsWith('/') ? String(path || '/ws') : `/${path}`;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) {
      qs.set(k, String(v));
    }
  }
  const query = qs.toString();
  const suffix = query ? `${cleanPath}?${query}` : cleanPath;

  const origin = getServerOrigin();
  if (origin) {
    try {
      const u = new URL(origin);
      const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${u.host}${suffix}`;
    } catch {
      // Fall back to window.location below
    }
  }

  const wsProto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = typeof window !== 'undefined' ? window.location.host : 'localhost';
  return `${wsProto}//${host}${suffix}`;
}
