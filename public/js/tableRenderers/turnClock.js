/**
 * 扑克牌桌共享的回合倒计时闹钟组件（欢乐斗地主风格）。
 * 自己倒计时放在手牌上方操作区，其他玩家倒计时放在其手牌旁边。
 */

export function renderTurnClockHtml({ variant = 'self', sec = null, isUrgent = false } = {}) {
  const hasSec = typeof sec === 'number' && Number.isFinite(sec);
  const safeSec = hasSec ? Math.max(0, Math.floor(sec)) : '';
  const modeCls = variant === 'opp' ? 'pk-turn-clock-opp' : 'pk-turn-clock-self';
  const classes = [
    'pk-turn-clock',
    modeCls,
    hasSec && isUrgent ? 'urgent' : '',
    hasSec ? '' : 'hidden',
  ]
    .filter(Boolean)
    .join(' ');
  const label = hasSec ? `剩余 ${safeSec} 秒` : '倒计时';

  return `<div class="${classes}" data-pk-timer title="${label}" aria-label="${label}"><span class="pk-turn-clock-num">${safeSec}</span></div>`;
}

export function syncTurnClockElements(root, sec, isUrgent) {
  if (!root) return;
  const hasSec = typeof sec === 'number' && Number.isFinite(sec);
  const safeSec = hasSec ? Math.max(0, Math.floor(sec)) : '';
  const els = root.querySelectorAll('[data-pk-timer]');
  els.forEach((el) => {
    const numEl = el.querySelector('.pk-turn-clock-num');
    if (!hasSec) {
      el.classList.add('hidden');
      el.classList.remove('urgent');
      if (numEl) numEl.textContent = '';
      el.setAttribute('title', '倒计时');
      el.setAttribute('aria-label', '倒计时');
      return;
    }
    el.classList.remove('hidden');
    el.classList.toggle('urgent', Boolean(isUrgent));
    if (numEl) numEl.textContent = String(safeSec);
    const label = `剩余 ${safeSec} 秒`;
    el.setAttribute('title', label);
    el.setAttribute('aria-label', label);
  });
}
