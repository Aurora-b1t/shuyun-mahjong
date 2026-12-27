import { isNativeApp } from './runtimeConfig.js';
import { speakNative, stopNativeSpeech } from './nativeBridge.js';

const SOUND_FILES = {
  discard: '/assets/sounds/discard.wav',
  discardAlt: '/assets/sounds/discard_alt.ogg',
  stick: '/assets/sounds/stick.wav',
  select: '/assets/sounds/select.ogg',
  draw: '/assets/sounds/draw.ogg',
  peng: '/assets/sounds/peng.ogg',
  gang: '/assets/sounds/gang.ogg',
  shuffle: '/assets/sounds/shuffle.ogg',
  propThrow: '/assets/sounds/props/throw.mp3',
  propFlower: '/assets/sounds/props/flower.mp3',
  propEgg: '/assets/sounds/props/egg.mp3',
  propTomato: '/assets/sounds/props/tomato.mp3',
  propBomb: '/assets/sounds/props/bomb.mp3',
  propBeer: '/assets/sounds/props/beer.mp3',
  propKiss: '/assets/sounds/props/kiss.mp3',
};

class SoundEffects {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('mj_muted') === '1';
    this.voiceEnabled = localStorage.getItem('mj_voice') !== '0';
    this.buffers = new Map();
    this._loadingStarted = false;
    this._noiseBuffer = null;
    this._voices = [];
    this._propCompressor = null;
    this._lastPropSoundAt = new Map();

    if (typeof window !== 'undefined') {
      const unlock = () => {
        this._ensureCtx();
        this._preloadBuffers();
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      };
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock, { passive: true });

      if (isNativeApp()) {
        this._preloadBuffers();
      }

      if (window.speechSynthesis) {
        const loadVoices = () => {
          try {
            this._voices = window.speechSynthesis.getVoices() || [];
          } catch {
            this._voices = [];
          }
        };
        loadVoices();
        if (typeof window.speechSynthesis.addEventListener === 'function') {
          window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
        }
      }
    }
  }

  _ensureCtx() {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _preloadBuffers() {
    if (this._loadingStarted || this.muted || typeof fetch !== 'function') return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    this._loadingStarted = true;

    for (const [key, url] of Object.entries(SOUND_FILES)) {
      fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((arr) => {
          if (!arr || !this.ctx) return null;
          return this.ctx.decodeAudioData(arr);
        })
        .then((decoded) => {
          if (decoded) this.buffers.set(key, decoded);
        })
        .catch(() => {
          // Silently fall back to Web Audio procedural synthesis
        });
    }
  }

  _getNoiseBuffer(ctx) {
    if (this._noiseBuffer && this._noiseBuffer.sampleRate === ctx.sampleRate) {
      return this._noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 0.25);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this._noiseBuffer = buf;
    return buf;
  }

  setMuted(val) {
    this.muted = Boolean(val);
    localStorage.setItem('mj_muted', this.muted ? '1' : '0');
    if (this.muted) {
      this._cancelSpeech();
    } else {
      this._ensureCtx();
      this._preloadBuffers();
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  setVoiceEnabled(val) {
    this.voiceEnabled = Boolean(val);
    localStorage.setItem('mj_voice', this.voiceEnabled ? '1' : '0');
    if (!this.voiceEnabled) {
      this._cancelSpeech();
    }
    return this.voiceEnabled;
  }

  toggleVoice() {
    return this.setVoiceEnabled(!this.voiceEnabled);
  }

  _cancelSpeech() {
    stopNativeSpeech();
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speech errors
      }
    }
  }

  _playBuffer(key, { volume = 0.7, rate = 1, jitter = 0.04, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return false;
    this._preloadBuffers();
    const buf = this.buffers.get(key);
    if (!buf) return false;

    const now = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.5, rate * (1 + (Math.random() * 2 - 1) * jitter));

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    return true;
  }

  _getPropOutput(ctx) {
    if (this._propCompressor && this._propCompressor.context === ctx) {
      return this._propCompressor;
    }
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-14, ctx.currentTime);
      comp.knee.setValueAtTime(18, ctx.currentTime);
      comp.ratio.setValueAtTime(6, ctx.currentTime);
      comp.attack.setValueAtTime(0.003, ctx.currentTime);
      comp.release.setValueAtTime(0.12, ctx.currentTime);
      comp.connect(ctx.destination);
      this._propCompressor = comp;
      return comp;
    }
    return ctx.destination;
  }

  _playPropBuffer(key, { volume = 0.65, rate = 1, jitter = 0.1, minIntervalMs = 60, maxDuration = 0 } = {}) {
    if (this.muted) return 'throttled';
    const nowMs =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const lastMs = this._lastPropSoundAt.get(key) ?? -Infinity;
    if (nowMs - lastMs < minIntervalMs) {
      return 'throttled';
    }
    this._lastPropSoundAt.set(key, nowMs);

    const ctx = this._ensureCtx();
    if (!ctx) return 'missing';
    this._preloadBuffers();
    const buf = this.buffers.get(key);
    if (!buf) return 'missing';

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const playRate = Math.max(0.55, rate * (1 + (Math.random() * 2 - 1) * jitter));
    src.playbackRate.value = playRate;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    src.connect(gain);
    gain.connect(this._getPropOutput(ctx));
    src.start(now);

    if (maxDuration > 0 && buf.duration / playRate > maxDuration) {
      const fadeStart = now + Math.max(0.05, maxDuration - 0.18);
      const stopAt = now + maxDuration;
      gain.gain.setValueAtTime(volume, fadeStart);
      gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
      src.stop(stopAt + 0.02);
    }
    return 'played';
  }

  _tone(freq, dur, type = 'triangle', gainPeak = 0.14, delay = 0) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _ceramicClack({ pitch = 1, volume = 0.25, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;

    // 1. Short crisp noise transient
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this._getNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2600 * pitch, now);
    bp.Q.setValueAtTime(2.2, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(volume * 0.75, now);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
    noiseSrc.connect(bp);
    bp.connect(nGain);
    nGain.connect(ctx.destination);
    noiseSrc.start(now);
    noiseSrc.stop(now + 0.025);

    // 2. Wooden/felt body thud
    const body = ctx.createOscillator();
    const bGain = ctx.createGain();
    body.type = 'sine';
    body.frequency.setValueAtTime(220 * pitch, now);
    body.frequency.exponentialRampToValueAtTime(90 * pitch, now + 0.045);
    bGain.gain.setValueAtTime(volume * 0.9, now);
    bGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);
    body.connect(bGain);
    bGain.connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.055);

    // 3. High ceramic resonance ping
    const ping = ctx.createOscillator();
    const pGain = ctx.createGain();
    ping.type = 'triangle';
    ping.frequency.setValueAtTime(1650 * pitch, now);
    pGain.gain.setValueAtTime(volume * 0.28, now);
    pGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);
    ping.connect(pGain);
    pGain.connect(ctx.destination);
    ping.start(now);
    ping.stop(now + 0.035);
  }

  _feltSlide({ volume = 0.14, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this._getNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(900, now);
    bp.frequency.exponentialRampToValueAtTime(1500, now + 0.055);
    bp.Q.setValueAtTime(1.8, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.exponentialRampToValueAtTime(volume, now + 0.014);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.058);
    noiseSrc.connect(bp);
    bp.connect(nGain);
    nGain.connect(ctx.destination);
    noiseSrc.start(now);
    noiseSrc.stop(now + 0.065);
  }

  playClick() {
    this.playSelect();
  }

  playSelect() {
    if (this._playBuffer('select', { volume: 0.45, rate: 1.08, jitter: 0.05 })) return;
    if (this._playBuffer('stick', { volume: 0.35, rate: 1.15, jitter: 0.05 })) return;
    this._ceramicClack({ pitch: 1.25, volume: 0.12 });
  }

  playDraw() {
    if (this._playBuffer('draw', { volume: 0.52, rate: 1.04, jitter: 0.04 })) return;
    this._feltSlide({ volume: 0.14 });
    this._ceramicClack({ pitch: 1.35, volume: 0.08, delay: 0.03 });
  }

  playDiscard() {
    const useAlt = Math.random() < 0.25 && this.buffers.has('discardAlt');
    const key = useAlt ? 'discardAlt' : 'discard';
    if (this._playBuffer(key, { volume: 0.72, rate: 1.0, jitter: 0.05 })) return;
    this._ceramicClack({ pitch: 0.96 + Math.random() * 0.08, volume: 0.28 });
  }

  playPeng() {
    const played =
      this._playBuffer('peng', { volume: 0.65, rate: 1.0, jitter: 0.04 }) ||
      this._playBuffer('discard', { volume: 0.65, rate: 1.08, jitter: 0.04 });
    if (!played) {
      this._ceramicClack({ pitch: 1.02, volume: 0.25, delay: 0 });
      this._ceramicClack({ pitch: 1.16, volume: 0.22, delay: 0.055 });
    }
    this._tone(440, 0.13, 'triangle', 0.11, 0);
    this._tone(659.25, 0.18, 'sine', 0.1, 0.045);
  }

  playGang() {
    const played =
      this._playBuffer('gang', { volume: 0.7, rate: 0.98, jitter: 0.03 }) ||
      this._playBuffer('discard', { volume: 0.7, rate: 0.92, jitter: 0.03 });
    if (!played) {
      this._ceramicClack({ pitch: 0.88, volume: 0.28, delay: 0 });
    }
    // Resonant gong swell + ascending fifth chime
    this._tone(130.81, 0.34, 'triangle', 0.13, 0);
    this._tone(196, 0.28, 'sine', 0.11, 0.02);
    this._tone(392, 0.18, 'triangle', 0.12, 0.05);
    this._tone(587.33, 0.24, 'triangle', 0.12, 0.11);
  }

  playHu() {
    this._playBuffer('stick', { volume: 0.4, rate: 1.1, jitter: 0.02 });
    const notes = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
    notes.forEach((f, i) => {
      const delay = i * 0.072;
      this._tone(f, 0.24, 'triangle', 0.13, delay);
      this._tone(f * 2, 0.18, 'sine', 0.045, delay + 0.01);
    });
  }

  playTurn() {
    this._tone(660, 0.085, 'sine', 0.065, 0);
    this._tone(880, 0.11, 'sine', 0.06, 0.055);
  }

  playUrgentTick() {
    this._tone(1200, 0.025, 'triangle', 0.08, 0);
  }

  playChat() {
    this._tone(880, 0.07, 'sine', 0.055, 0);
    this._tone(1318.5, 0.11, 'sine', 0.05, 0.045);
  }

  playShuffle() {
    if (this._playBuffer('shuffle', { volume: 0.55, rate: 1.0, jitter: 0.04 })) return;
    for (let i = 0; i < 5; i += 1) {
      this._ceramicClack({
        pitch: 0.92 + Math.random() * 0.24,
        volume: 0.14,
        delay: i * 0.055,
      });
    }
  }

  playError() {
    this._tone(160, 0.06, 'triangle', 0.11, 0);
    this._tone(130, 0.08, 'triangle', 0.1, 0.065);
  }

  playSkillCast() {
    const notes = [392, 523.25, 659.25, 880];
    notes.forEach((f, i) => {
      this._tone(f, 0.16, 'triangle', 0.11, i * 0.045);
    });
    this._tone(1174.66, 0.22, 'sine', 0.08, 0.18);
  }

  playSkillReflect() {
    this._tone(1046.5, 0.09, 'sawtooth', 0.07, 0);
    this._tone(1567.98, 0.18, 'triangle', 0.11, 0.055);
    this._tone(2093, 0.22, 'sine', 0.06, 0.11);
  }

  playCardPlay(count = 1) {
    const key = count >= 4 ? 'discardAlt' : 'draw';
    if (this._playBuffer(key, { volume: 0.65, rate: count >= 4 ? 0.96 : 1.05, jitter: 0.06 })) {
      return;
    }
    this._feltSlide({ volume: 0.22 });
  }

  playCardPass() {
    if (this._playBuffer('select', { volume: 0.32, rate: 0.86, jitter: 0.04 })) return;
    this._tone(260, 0.06, 'sine', 0.06, 0);
  }

  playCardBid(score = 1) {
    const base = 440 + score * 90;
    this._tone(base, 0.11, 'triangle', 0.11, 0);
    this._tone(base * 1.25, 0.15, 'sine', 0.09, 0.055);
  }

  playCardBomb() {
    this.playPropImpact('bomb');
    this._tone(120, 0.28, 'sawtooth', 0.12, 0);
    this._tone(523.25, 0.18, 'triangle', 0.11, 0.09);
    this._tone(783.99, 0.24, 'triangle', 0.12, 0.16);
  }

  playCardRocket() {
    this.playPropImpact('bomb');
    const notes = [392, 523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._tone(f, 0.22, 'triangle', 0.13, i * 0.055);
    });
  }

  playChipBet(isBig = false) {
    this._ceramicClack({ pitch: isBig ? 1.35 : 1.55, volume: 0.16, delay: 0 });
    this._ceramicClack({ pitch: isBig ? 1.5 : 1.75, volume: 0.13, delay: 0.048 });
    if (isBig) {
      this._ceramicClack({ pitch: 1.68, volume: 0.11, delay: 0.095 });
    }
  }

  playCardFold() {
    this._feltSlide({ volume: 0.16 });
    this._tone(210, 0.07, 'sine', 0.05, 0.02);
  }

  playBluffChallenge() {
    this._tone(587.33, 0.09, 'triangle', 0.12, 0);
    this._tone(783.99, 0.12, 'triangle', 0.12, 0.065);
    this._tone(1046.5, 0.16, 'sine', 0.1, 0.13);
  }

  playBluffCaught() {
    this._tone(523.25, 0.12, 'triangle', 0.12, 0);
    this._tone(659.25, 0.12, 'triangle', 0.12, 0.07);
    this._tone(1046.5, 0.22, 'triangle', 0.14, 0.14);
  }

  playBluffSafe() {
    this._tone(330, 0.11, 'triangle', 0.11, 0);
    this._tone(246.94, 0.18, 'triangle', 0.11, 0.09);
  }

  playPropThrow() {
    if (this.muted) return;
    const status = this._playPropBuffer('propThrow', {
      volume: 0.28,
      rate: 1.08,
      jitter: 0.12,
      minIntervalMs: 75,
      maxDuration: 0.45,
    });
    if (status === 'missing') {
      this._feltSlide({ volume: 0.1 });
    }
  }

  playPropImpact(propId) {
    if (this.muted) return;
    const presets = {
      flower: { key: 'propFlower', volume: 0.56, rate: 1.02, jitter: 0.08, minIntervalMs: 65, maxDuration: 1.5 },
      egg: { key: 'propEgg', volume: 0.66, rate: 1.0, jitter: 0.12, minIntervalMs: 55, maxDuration: 0 },
      tomato: { key: 'propTomato', volume: 0.64, rate: 1.0, jitter: 0.12, minIntervalMs: 55, maxDuration: 0 },
      bomb: { key: 'propBomb', volume: 0.52, rate: 1.0, jitter: 0.08, minIntervalMs: 85, maxDuration: 1.6 },
      beer: { key: 'propBeer', volume: 0.62, rate: 1.02, jitter: 0.08, minIntervalMs: 65, maxDuration: 0 },
      kiss: { key: 'propKiss', volume: 0.64, rate: 1.0, jitter: 0.1, minIntervalMs: 65, maxDuration: 0 },
    };
    const cfg = presets[propId] || presets.flower;
    const status = this._playPropBuffer(cfg.key, cfg);
    if (status !== 'missing') return;

    if (propId === 'egg' || propId === 'tomato') {
      this._feltSlide({ volume: 0.16 });
      this._ceramicClack({ pitch: 0.72, volume: 0.18, delay: 0.02 });
    } else if (propId === 'bomb') {
      this._tone(110, 0.22, 'triangle', 0.16, 0);
      this._feltSlide({ volume: 0.22 });
    } else if (propId === 'beer') {
      this._tone(1320, 0.12, 'sine', 0.09, 0);
      this._tone(1760, 0.14, 'sine', 0.07, 0.03);
    } else if (propId === 'kiss') {
      this._tone(880, 0.07, 'sine', 0.08, 0);
      this._tone(1174.66, 0.09, 'sine', 0.07, 0.04);
    } else {
      this._tone(784, 0.12, 'sine', 0.08, 0);
      this._tone(1046.5, 0.16, 'triangle', 0.07, 0.04);
    }
  }

  speak(text, { priority = false } = {}) {
    if (this.muted || !this.voiceEnabled || !text) return;
    const phrase = String(text);
    if (isNativeApp()) {
      speakNative(phrase, { priority })
        .then((handled) => {
          if (!handled) {
            this._speakWebSpeech(phrase, { priority });
          }
        })
        .catch(() => {
          this._speakWebSpeech(phrase, { priority });
        });
      return;
    }
    this._speakWebSpeech(phrase, { priority });
  }

  _speakWebSpeech(text, { priority = false } = {}) {
    if (this.muted || !this.voiceEnabled || !text) return;
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      return;
    }
    try {
      const synth = window.speechSynthesis;
      if (priority) {
        synth.cancel();
      } else if (synth.speaking || synth.pending) {
        synth.cancel();
      }

      const utt = new SpeechSynthesisUtterance(String(text));
      utt.lang = 'zh-CN';
      utt.rate = priority ? 1.15 : 1.28;
      utt.volume = 0.85;

      const voices = this._voices.length > 0 ? this._voices : synth.getVoices();
      const zhVoice =
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh-cn')) ||
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh'));
      if (zhVoice) utt.voice = zhVoice;

      synth.speak(utt);
    } catch {
      // Ignore browser speech synthesis failures
    }
  }
}

export const SoundFX = new SoundEffects();
