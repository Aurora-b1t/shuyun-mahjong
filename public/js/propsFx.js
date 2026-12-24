export const PROP_CATALOG = [
  {
    id: 'flower',
    name: '送鲜花',
    verb: '送花',
    comboVerb: '连送鲜花',
    tone: 'praise',
    icon: '/assets/props/flower.png',
    impactImg: '/assets/props/flower.png',
    particles: ['/assets/props/flower-petal.png', '/assets/props/sparkle.png'],
    fallbackEmoji: '🌹',
    spin: 32,
    flightMs: 470,
  },
  {
    id: 'egg',
    name: '扔鸡蛋',
    verb: '砸鸡蛋',
    comboVerb: '狂砸鸡蛋',
    tone: 'roast',
    icon: '/assets/props/egg.png',
    impactImg: '/assets/props/egg-splat.svg',
    particles: [],
    dropletColors: ['#fff9e6', '#ffd23f', '#f5b800'],
    fallbackEmoji: '🥚',
    spin: 480,
    flightMs: 420,
    drip: true,
  },
  {
    id: 'tomato',
    name: '砸番茄',
    verb: '砸番茄',
    comboVerb: '狂砸番茄',
    tone: 'roast',
    icon: '/assets/props/tomato.png',
    impactImg: '/assets/props/tomato.png',
    particles: ['/assets/props/tomato-splat.png'],
    dropletColors: ['#ff4b3e', '#d62828', '#ff7b6b'],
    fallbackEmoji: '🍅',
    spin: 420,
    flightMs: 430,
    splatRed: true,
  },
  {
    id: 'bomb',
    name: '扔炸弹',
    verb: '扔炸弹',
    comboVerb: '连环轰炸',
    tone: 'roast',
    icon: '/assets/props/bomb.png',
    impactImg: '/assets/props/bomb-boom.png',
    particles: ['/assets/props/bomb-fire.png', '/assets/props/sparkle.png'],
    fallbackEmoji: '💣',
    spin: 520,
    flightMs: 450,
    boom: true,
  },
  {
    id: 'beer',
    name: '干杯',
    verb: '敬一杯',
    comboVerb: '连干',
    tone: 'praise',
    icon: '/assets/props/beer.png',
    impactImg: '/assets/props/beer.png',
    particles: ['/assets/props/sparkle.png'],
    dropletColors: ['#ffe699', '#fff8d6'],
    fallbackEmoji: '🍻',
    spin: -24,
    flightMs: 460,
  },
  {
    id: 'kiss',
    name: '飞吻',
    verb: '送飞吻',
    comboVerb: '狂送飞吻',
    tone: 'praise',
    icon: '/assets/props/kiss.png',
    impactImg: '/assets/props/kiss.png',
    particles: ['/assets/props/kiss-heart.png'],
    fallbackEmoji: '💋',
    spin: 18,
    flightMs: 480,
    riseHearts: true,
  },
];

export const PROP_MAP = Object.fromEntries(PROP_CATALOG.map((p) => [p.id, p]));

const MAX_FLYING = 40;
const MAX_IMPACTS = 28;
const MAX_PARTICLES = 120;
const COMBO_WINDOW_MS = 2400;

let assetsPreloaded = false;

export function preloadPropAssets() {
  if (assetsPreloaded || typeof Image === 'undefined') return;
  assetsPreloaded = true;
  const urls = new Set();
  for (const prop of PROP_CATALOG) {
    if (prop.icon) urls.add(prop.icon);
    if (prop.impactImg) urls.add(prop.impactImg);
    for (const p of prop.particles || []) {
      urls.add(p);
    }
  }
  for (const url of urls) {
    const img = new Image();
    img.src = url;
  }
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function createPropImageNode(src, fallbackEmoji, className) {
  const img = document.createElement('img');
  img.className = className;
  img.src = src;
  img.alt = '';
  img.draggable = false;
  img.addEventListener(
    'error',
    () => {
      if (!img.parentNode) return;
      const span = document.createElement('span');
      span.className = 'prop-emoji-fallback';
      span.textContent = fallbackEmoji || '✨';
      img.replaceWith(span);
    },
    { once: true }
  );
  return img;
}

export class PropStage {
  constructor({ layerEl, tableEl, soundFx, getVisualPos }) {
    this.layerEl = layerEl;
    this.tableEl = tableEl;
    this.soundFx = soundFx;
    this.getVisualPos = getVisualPos;
    this._flying = [];
    this._impacts = [];
    this._particles = [];
    this._combos = new Map();
    this._plateHitTimers = new Map();
    this._cleanupTimers = new Set();
    this._rafId = null;
  }

  _scheduleCleanup(fn, delayMs) {
    const id = setTimeout(() => {
      this._cleanupTimers.delete(id);
      fn();
    }, delayMs);
    this._cleanupTimers.add(id);
    return id;
  }

  _trimQueue(arr, maxLen) {
    while (arr.length > maxLen) {
      const oldest = arr.shift();
      oldest?.remove?.();
    }
  }

  _getSeatCenter(seatIdx, mySeat) {
    const layerRect = this.layerEl.getBoundingClientRect();
    const width = layerRect.width || 800;
    const height = layerRect.height || 500;
    const plate = this.tableEl?.querySelector(`.seat-plate[data-seat="${seatIdx}"]`);
    if (plate) {
      const rect = plate.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return {
          x: rect.left + rect.width / 2 - layerRect.left,
          y: rect.top + rect.height / 2 - layerRect.top,
          layerWidth: width,
          layerHeight: height,
        };
      }
    }
    const pos = this.getVisualPos(seatIdx, mySeat);
    const ratios = {
      bottom: [0.5, 0.88],
      right: [0.91, 0.46],
      top: [0.5, 0.09],
      left: [0.09, 0.46],
    };
    const [rx, ry] = ratios[pos] || [0.5, 0.5];
    return {
      x: width * rx,
      y: height * ry,
      layerWidth: width,
      layerHeight: height,
    };
  }

  launch(event, mySeat) {
    if (!this.layerEl || !event) return;
    const prop = PROP_MAP[event.propId];
    if (!prop) return;

    this.soundFx?.playPropThrow?.(prop.id);

    const start = this._getSeatCenter(event.fromSeat, mySeat);
    const end = this._getSeatCenter(event.targetSeat, mySeat);
    const tx = end.x + rand(-18, 18);
    const ty = end.y + rand(-14, 14);
    const dist = Math.hypot(tx - start.x, ty - start.y);

    const cx = (start.x + tx) / 2 + rand(-36, 36);
    const cy = Math.min(start.y, ty) - Math.max(55, dist * 0.24) + rand(-18, 22);

    const el = document.createElement('div');
    el.className = 'prop-flying';
    el.appendChild(createPropImageNode(prop.icon, prop.fallbackEmoji, 'prop-flying-img'));
    el.style.transform = `translate3d(${start.x.toFixed(1)}px, ${start.y.toFixed(1)}px, 0) scale(0.72)`;
    this.layerEl.appendChild(el);

    const item = {
      el,
      prop,
      event,
      mySeat,
      sx: start.x,
      sy: start.y,
      cx,
      cy,
      tx,
      ty,
      startTime: performance.now(),
      duration: prop.flightMs,
    };
    this._flying.push(item);

    while (this._flying.length > MAX_FLYING) {
      const dropped = this._flying.shift();
      dropped?.el?.remove?.();
    }

    if (this._rafId === null) {
      this._rafId = requestAnimationFrame((ts) => this._tick(ts));
    }
  }

  _tick(now) {
    this._rafId = null;
    if (this._flying.length === 0) return;

    const remaining = [];
    const arrived = [];

    for (const item of this._flying) {
      const t = Math.min(1, (now - item.startTime) / item.duration);
      const p = t * (0.7 + 0.3 * t);
      const inv = 1 - p;
      const x = inv * inv * item.sx + 2 * inv * p * item.cx + p * p * item.tx;
      const y = inv * inv * item.sy + 2 * inv * p * item.cy + p * p * item.ty;
      const scale = 0.72 + 0.24 * p + Math.sin(p * Math.PI) * 0.4;
      const rot = item.prop.spin * p;
      item.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`;

      if (t >= 1) {
        item.el.remove();
        arrived.push(item);
      } else {
        remaining.push(item);
      }
    }

    this._flying = remaining;
    for (const item of arrived) {
      this._triggerImpact(item);
    }

    if (this._flying.length > 0) {
      this._rafId = requestAnimationFrame((ts) => this._tick(ts));
    }
  }

  _triggerPlateReaction(targetSeat, prop) {
    const plate = this.tableEl?.querySelector(`.seat-plate[data-seat="${targetSeat}"]`);
    if (!plate) return;

    const hitClasses = ['seat-hit-boom', 'seat-hit-shake', 'seat-hit-praise'];
    plate.classList.remove(...hitClasses);
    void plate.offsetWidth;

    const cls = prop.boom
      ? 'seat-hit-boom'
      : prop.tone === 'roast'
        ? 'seat-hit-shake'
        : 'seat-hit-praise';
    const dur = prop.boom ? 430 : prop.tone === 'roast' ? 350 : 490;
    plate.classList.add(cls);

    const prevTimer = this._plateHitTimers.get(targetSeat);
    if (prevTimer) clearTimeout(prevTimer);
    const tId = setTimeout(() => {
      this._plateHitTimers.delete(targetSeat);
      plate.classList.remove(cls);
    }, dur);
    this._plateHitTimers.set(targetSeat, tId);
  }

  _triggerImpact(item) {
    if (!this.layerEl) return;
    const { prop, event, mySeat, tx, ty } = item;

    this.soundFx?.playPropImpact?.(prop.id);
    this._triggerPlateReaction(event.targetSeat, prop);

    // 1. Centerpiece impact visual
    const impact = document.createElement('div');
    let impactClass = 'prop-impact prop-praise-bloom';
    let impactDuration = 1150;
    if (prop.drip) {
      impactClass = 'prop-impact prop-egg-drip';
      impactDuration = 1500;
    } else if (prop.splatRed) {
      impactClass = 'prop-impact prop-tomato-splat';
      impactDuration = 1200;
    } else if (prop.boom) {
      impactClass = 'prop-impact prop-bomb-boom';
      impactDuration = 1000;
    }

    impact.className = impactClass;
    impact.style.left = `${tx.toFixed(1)}px`;
    impact.style.top = `${ty.toFixed(1)}px`;
    impact.style.setProperty('--impact-rot', `${rand(-22, 22).toFixed(1)}deg`);

    if (prop.boom) {
      const ring = document.createElement('div');
      ring.className = 'prop-shockwave';
      impact.appendChild(ring);
    } else if (prop.splatRed) {
      const halo = document.createElement('div');
      halo.className = 'prop-splat-halo';
      impact.appendChild(halo);
    } else if (prop.tone === 'praise') {
      const glow = document.createElement('div');
      glow.className = 'prop-praise-glow';
      impact.appendChild(glow);
    }

    impact.appendChild(
      createPropImageNode(prop.impactImg || prop.icon, prop.fallbackEmoji, 'prop-impact-img')
    );

    this.layerEl.appendChild(impact);
    this._impacts.push(impact);
    this._trimQueue(this._impacts, MAX_IMPACTS);
    this._scheduleCleanup(() => {
      impact.remove();
    }, impactDuration);

    // 2. Burst particles & droplets
    this._spawnParticles(prop, tx, ty);

    // 3. Combo counter badge near target seat
    this._updateComboBadge(event, prop, mySeat);
  }

  _spawnParticles(prop, tx, ty) {
    const particleImgs = prop.particles || [];
    const droplets = prop.dropletColors || [];
    const count = prop.boom ? 9 : 7;

    for (let i = 0; i < count; i += 1) {
      const pEl = document.createElement('div');
      const angle = (Math.PI * 2 * i) / count + rand(-0.35, 0.35);
      let dx;
      let dy;
      let dur;

      if (prop.riseHearts) {
        dx = rand(-56, 56);
        dy = rand(-92, -32);
        dur = Math.round(rand(780, 1150));
      } else if (prop.id === 'flower') {
        const dist = rand(38, 86);
        dx = Math.cos(angle) * dist;
        dy = Math.sin(angle) * dist + rand(12, 34);
        dur = Math.round(rand(760, 1120));
      } else {
        const dist = rand(42, prop.boom ? 105 : 88);
        dx = Math.cos(angle) * dist;
        dy = Math.sin(angle) * dist + (prop.drip ? rand(8, 28) : 0);
        dur = Math.round(rand(520, 860));
      }

      const useDroplet =
        droplets.length > 0 && (particleImgs.length === 0 || i % 2 === 1);

      if (useDroplet) {
        pEl.className = 'prop-particle prop-droplet';
        const size = Math.round(rand(8, 15));
        pEl.style.width = `${size}px`;
        pEl.style.height = `${size}px`;
        pEl.style.background = droplets[i % droplets.length];
      } else {
        const src = particleImgs[i % particleImgs.length];
        pEl.className = 'prop-particle prop-particle-icon';
        pEl.appendChild(createPropImageNode(src, prop.fallbackEmoji, 'prop-particle-img'));
      }

      pEl.style.left = `${tx.toFixed(1)}px`;
      pEl.style.top = `${ty.toFixed(1)}px`;
      pEl.style.setProperty('--dx', `${dx.toFixed(1)}px`);
      pEl.style.setProperty('--dy', `${dy.toFixed(1)}px`);
      pEl.style.setProperty('--rot', `${rand(-190, 190).toFixed(0)}deg`);
      pEl.style.setProperty('--dur', `${dur}ms`);

      this.layerEl.appendChild(pEl);
      this._particles.push(pEl);
      this._trimQueue(this._particles, MAX_PARTICLES);
      this._scheduleCleanup(() => {
        pEl.remove();
      }, dur + 40);
    }
  }

  _updateComboBadge(event, prop, mySeat) {
    const key = `${event.targetSeat}:${prop.id}`;
    const prev = this._combos.get(key);
    if (prev?.timer) clearTimeout(prev.timer);

    const count = (prev?.count || 0) + 1;
    const seatCenter = this._getSeatCenter(event.targetSeat, mySeat);
    const pos = this.getVisualPos(event.targetSeat, mySeat);

    let bx = seatCenter.x;
    let by = seatCenter.y;
    if (pos === 'top') {
      by += 40;
    } else if (pos === 'left') {
      bx += 72;
      by -= 22;
    } else if (pos === 'right') {
      bx -= 72;
      by -= 22;
    } else {
      by -= 42;
    }

    bx = clamp(bx, 86, Math.max(86, seatCenter.layerWidth - 86));
    by = clamp(by, 24, Math.max(24, seatCenter.layerHeight - 28));

    let badge = prev?.el;
    if (!badge || !badge.isConnected) {
      badge = document.createElement('div');
      this.layerEl.appendChild(badge);
    }

    const tierClass = count >= 15 ? 'combo-frenzy' : count >= 5 ? 'combo-hot' : '';
    badge.className = `prop-combo-badge prop-tone-${prop.tone} ${tierClass}`.trim();
    badge.style.left = `${bx.toFixed(1)}px`;
    badge.style.top = `${by.toFixed(1)}px`;
    badge.textContent = '';

    const img = createPropImageNode(prop.icon, prop.fallbackEmoji, 'prop-combo-icon');
    const label = document.createElement('span');
    label.className = 'prop-combo-text';
    label.textContent =
      count === 1
        ? `${event.fromNickname} ${prop.verb}`
        : `${event.fromNickname} ${prop.comboVerb}`;

    badge.appendChild(img);
    badge.appendChild(label);

    if (count > 1) {
      const num = document.createElement('span');
      num.className = 'prop-combo-count';
      num.textContent = `×${count}`;
      badge.appendChild(num);
    }

    // Re-trigger pop animation on every combo increment
    badge.classList.remove('popping');
    void badge.offsetWidth;
    badge.classList.add('popping');

    const timer = setTimeout(() => {
      badge.classList.add('fading');
      const removeTimer = setTimeout(() => {
        badge.remove();
        if (this._combos.get(key)?.el === badge) {
          this._combos.delete(key);
        }
      }, 280);
      this._cleanupTimers.add(removeTimer);
    }, COMBO_WINDOW_MS);

    this._combos.set(key, { count, el: badge, timer });
  }

  clear() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    for (const timer of this._cleanupTimers) {
      clearTimeout(timer);
    }
    this._cleanupTimers.clear();

    for (const timer of this._plateHitTimers.values()) {
      clearTimeout(timer);
    }
    this._plateHitTimers.clear();

    for (const combo of this._combos.values()) {
      if (combo.timer) clearTimeout(combo.timer);
      combo.el?.remove?.();
    }
    this._combos.clear();

    this._flying = [];
    this._impacts = [];
    this._particles = [];

    if (this.layerEl) {
      this.layerEl.innerHTML = '';
    }
  }
}
