import { isNativeApp } from './runtimeConfig.js';

let nativeInitialized = false;
let keepAwakeState = null;

function getPlugin(name) {
  if (typeof window === 'undefined') return null;
  return window.Capacitor?.Plugins?.[name] || null;
}

export function initNativeApp({ onResume, onBackButton } = {}) {
  if (nativeInitialized) return;
  nativeInitialized = true;

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        onResume?.();
      }
    });
  }

  if (!isNativeApp()) return;

  document.documentElement?.classList.add('is-native-app');
  document.body?.classList.add('is-native-app');

  try {
    getPlugin('ScreenOrientation')?.lock?.({ orientation: 'landscape' })?.catch?.(() => {});
  } catch {
    // Ignore orientation lock failures
  }

  try {
    const statusBar = getPlugin('StatusBar');
    statusBar?.setOverlaysWebView?.({ overlay: true })?.catch?.(() => {});
    statusBar?.hide?.()?.catch?.(() => {});
  } catch {
    // Ignore status bar failures
  }

  try {
    const app = getPlugin('App');
    app?.addListener?.('appStateChange', ({ isActive }) => {
      if (isActive) {
        onResume?.();
      }
    });
    app?.addListener?.('backButton', () => {
      onBackButton?.();
    });
  } catch {
    // Ignore app listener failures
  }
}

export function hideSplash() {
  if (!isNativeApp()) return;
  try {
    getPlugin('SplashScreen')?.hide?.({ fadeOutDuration: 220 })?.catch?.(() => {});
  } catch {
    // Ignore splash hide failures
  }
}

export function exitApp() {
  if (!isNativeApp()) return;
  try {
    getPlugin('App')?.exitApp?.();
  } catch {
    // Ignore exit failures
  }
}

export function setKeepAwake(enabled) {
  if (!isNativeApp()) return;
  const next = Boolean(enabled);
  if (keepAwakeState === next) return;
  keepAwakeState = next;
  try {
    const ka = getPlugin('KeepAwake');
    if (next) {
      ka?.keepAwake?.()?.catch?.(() => {});
    } else {
      ka?.allowSleep?.()?.catch?.(() => {});
    }
  } catch {
    // Ignore keep-awake failures
  }
}

function isHapticsMuted() {
  try {
    return localStorage.getItem('mj_muted') === '1';
  } catch {
    return false;
  }
}

export function hapticImpact(style = 'LIGHT') {
  if (!isNativeApp() || isHapticsMuted()) return;
  try {
    getPlugin('Haptics')?.impact?.({ style })?.catch?.(() => {});
  } catch {
    // Ignore haptic failures
  }
}

export function hapticNotification(type = 'WARNING') {
  if (!isNativeApp() || isHapticsMuted()) return;
  try {
    getPlugin('Haptics')?.notification?.({ type })?.catch?.(() => {});
  } catch {
    // Ignore haptic failures
  }
}

export async function speakNative(text, { priority = false } = {}) {
  if (!isNativeApp() || !text) return false;
  const tts = getPlugin('TextToSpeech');
  if (!tts || typeof tts.speak !== 'function') return false;
  try {
    if (typeof tts.stop === 'function') {
      await tts.stop().catch(() => {});
    }
    await tts.speak({
      text: String(text),
      lang: 'zh-CN',
      rate: priority ? 1.15 : 1.25,
      pitch: 1.0,
      volume: 0.9,
      category: 'ambient',
    });
    return true;
  } catch {
    return false;
  }
}

export function stopNativeSpeech() {
  if (!isNativeApp()) return;
  try {
    getPlugin('TextToSpeech')?.stop?.()?.catch?.(() => {});
  } catch {
    // Ignore native TTS stop errors
  }
}

export async function nativeHttpFetch(url, options = {}) {
  const capHttp = getPlugin('CapacitorHttp');
  if (!capHttp || typeof capHttp.request !== 'function') {
    throw new Error('CapacitorHttp unavailable');
  }

  const headers = { ...(options.headers || {}) };
  let data = options.body;
  const ct = String(headers['Content-Type'] || headers['content-type'] || '').toLowerCase();
  if (typeof data === 'string' && ct.includes('application/json')) {
    try {
      data = JSON.parse(data);
    } catch {
      // Keep raw string if not valid JSON
    }
  }

  const timeoutMs = Number(options.timeoutMs);
  const reqOpts = {
    url,
    method: (options.method || 'GET').toUpperCase(),
    headers,
    connectTimeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 8000,
    readTimeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000,
  };
  if (data !== undefined) {
    reqOpts.data = data;
  }

  const res = await capHttp.request(reqOpts);
  let parsedData = res?.data;
  if (typeof parsedData === 'string') {
    try {
      parsedData = JSON.parse(parsedData);
    } catch {
      parsedData = {};
    }
  }
  const status = Number(res?.status || 0);
  return {
    ok: status >= 200 && status < 300,
    status,
    data: parsedData && typeof parsedData === 'object' ? parsedData : {},
  };
}
