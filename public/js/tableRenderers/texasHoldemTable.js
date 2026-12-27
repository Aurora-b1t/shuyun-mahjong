import { renderCardHtml, renderCardBackHtml, preloadCardAssets } from '../cardsAssets.js';
import { renderTurnClockHtml, syncTurnClockElements } from './turnClock.js';
import { SoundFX } from '../sound.js';
import { hapticImpact, hapticNotification } from '../nativeBridge.js';

const BOT_LEVEL_LABELS = { easy: '萌新', normal: '老手', hard: '雀神' };

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function actionLabel(la) {
  if (!la) return '';
  switch (la.type) {
    case 'POST_SB': return `小盲 ${la.amount}`;
    case 'POST_BB': return `大盲 ${la.amount}`;
    case 'FOLD': return '弃牌';
    case 'CHECK': return '过牌';
    case 'CALL': return `跟注 ${la.amount}`;
    case 'BET': return `下注 ${la.streetBet}`;
    case 'RAISE': return `加注至 ${la.streetBet}`;
    case 'ALL_IN': return `🔥 ALL-IN (${la.streetBet})`;
    default: return '';
  }
}

function actionToneClass(la) {
  if (!la) return '';
  if (la.type === 'FOLD') return 'fold';
  if (la.type === 'ALL_IN') return 'allin';
  if (la.type === 'RAISE' || la.type === 'BET') return 'raise';
  if (la.type === 'CALL') return 'call';
  return 'check';
}

/** 2~6 人桌对手座位排布（与平台逆时针下家在右保持一致） */
function getOpponentSlots(seatCount, mySeat) {
  const rel = (o) => (mySeat + o) % seatCount;
  if (seatCount === 2) {
    return [{ seat: rel(1), slot: 'top', label: '对手' }];
  }
  if (seatCount === 3) {
    return [
      { seat: rel(2), slot: 'left', label: '上家' },
      { seat: rel(1), slot: 'right', label: '下家' },
    ];
  }
  if (seatCount === 4) {
    return [
      { seat: rel(3), slot: 'left', label: '上家' },
      { seat: rel(2), slot: 'top', label: '对家' },
      { seat: rel(1), slot: 'right', label: '下家' },
    ];
  }
  if (seatCount === 5) {
    return [
      { seat: rel(4), slot: 'left', label: '上家' },
      { seat: rel(3), slot: 'top-left', label: '左上' },
      { seat: rel(2), slot: 'top-right', label: '右上' },
      { seat: rel(1), slot: 'right', label: '下家' },
    ];
  }
  return [
    { seat: rel(5), slot: 'left', label: '上家' },
    { seat: rel(4), slot: 'top-left', label: '左上' },
    { seat: rel(3), slot: 'top', label: '对家' },
    { seat: rel(2), slot: 'top-right', label: '右上' },
    { seat: rel(1), slot: 'right', label: '下家' },
  ];
}

class TexasHoldemTableRenderer {
  constructor() {
    this.id = 'texasholdem';
    this.quickPhrases = [
      'All-in！敢不敢跟？',
      '这手牌有故事！',
      '过牌看免费牌~',
      '稳一手，先跟住！',
      '你是在偷鸡吧？',
      '同花顺在路上！',
      '这底池归我了！',
      '哈哈哈哈！',
    ];
    this.raiseValue = 0;
    this.lastTurnKey = '';
    this.lastCommunityCount = 0;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  reset() {
    this.raiseValue = 0;
    this.lastTurnKey = '';
    this.lastCommunityCount = 0;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  preloadAssets() {
    preloadCardAssets();
  }

  visualPosForSeat(seat, mySeat, seatCount = 6) {
    if (seat === mySeat) return 'bottom';
    const slots = getOpponentSlots(seatCount || 6, mySeat);
    const hit = slots.find((x) => x.seat === seat);
    if (!hit) return 'top';
    if (hit.slot === 'left' || hit.slot === 'top-left') return 'left';
    if (hit.slot === 'right' || hit.slot === 'top-right') return 'right';
    return 'top';
  }

  getOpponentSeatEntries(room) {
    if (!room || !Array.isArray(room.seats)) return [];
    const n = room.seats.length || 6;
    const slots = getOpponentSlots(n, room.mySeat);
    return slots
      .filter((s) => room.seats[s.seat])
      .map((s) => ({
        seat: s.seat,
        posLabel: s.label,
        nickname: room.seats[s.seat].nickname,
      }));
  }

  onRoomState(prevRoom, nextRoom, ctx) {
    const g = nextRoom?.game;
    if (!g) return;
    const seatCount = g.playerCount || nextRoom.seats?.length || 6;

    const roundChanged =
      !prevRoom?.game ||
      prevRoom.currentRound !== nextRoom.currentRound ||
      (prevRoom.status === 'finished' && nextRoom.status === 'playing');
    if (roundChanged) {
      this.raiseValue = 0;
      this.lastCommunityCount = 0;
      SoundFX.playShuffle();
    }

    const events = g.events || [];
    let maxTs = ctx.getLastEventTs();
    for (const ev of events) {
      if (ev.ts <= ctx.getLastEventTs()) continue;
      if (ev.ts > maxTs) maxTs = ev.ts;
      const seatName = nextRoom.seats[ev.seat]?.nickname || '';

      if (ev.type === 'TH_ACTION') {
        if (ev.action === 'FOLD') {
          SoundFX.playCardFold();
        } else if (ev.action === 'CHECK') {
          SoundFX.playCardPass();
        } else if (ev.action === 'CALL') {
          SoundFX.playChipBet(false);
        } else if (ev.action === 'BET' || ev.action === 'RAISE') {
          SoundFX.playChipBet(true);
          SoundFX.speak(`加注`, { priority: false });
        } else if (ev.action === 'ALL_IN') {
          SoundFX.playChipBet(true);
          ctx.showCallout(`🔥 ${seatName} · ALL-IN！`, 'bomb', 1700);
          SoundFX.speak(`${seatName}全下`, { priority: true });
          hapticImpact('HEAVY');
        }
      } else if (ev.type === 'TH_STREET') {
        SoundFX.playCardPlay(ev.cards?.length || 1);
        const names = { FLOP: '翻牌', TURN: '转牌', RIVER: '河牌' };
        if (ev.isRunout) {
          ctx.showCallout(`⚡ 全下跑马 · 发出${names[ev.street] || ''}！`, 'gang', 1300);
        }
      } else if (ev.type === 'TH_FINISH') {
        SoundFX.playHu();
        const winNames = (ev.winnerSeats || []).map((s) => nextRoom.seats[s]?.nickname || `座位${s + 1}`).join('、');
        const label =
          ev.endReason === 'all_fold'
            ? `🏆 ${winNames} 赢得底池 ${ev.totalPot}${ev.winningHand ? `（亮牌：${ev.winningHand}）` : ''}！`
            : `🏆 ${winNames} 摊牌夺池 ${ev.totalPot}${ev.winningHand ? `（${ev.winningHand}）` : ''}！`;
        ctx.showCallout(label, 'hu', 2200);
      }
    }
    ctx.setLastEventTs(maxTs);

    if (prevRoom?.game && nextRoom?.game && prevRoom.currentRound === nextRoom.currentRound) {
      for (let s = 0; s < seatCount; s += 1) {
        const diff = (nextRoom.game.roundDeltas?.[s] || 0) - (prevRoom.game.roundDeltas?.[s] || 0);
        if (diff !== 0) {
          ctx.spawnScorePop(this.visualPosForSeat(s, nextRoom.mySeat, seatCount), diff);
        }
      }
    }

    const turnKey = `${nextRoom.currentRound}:${g.phase}:${g.currentTurnSeat}:${g.currentBet}:${g.totalPot}`;
    if (turnKey !== this.lastTurnKey) {
      this.lastTurnKey = turnKey;
      const bctx = g.bettingContext;
      if (bctx && bctx.canRaise) {
        this.raiseValue = bctx.minRaiseTo;
      }
      if (g.phase !== 'FINISHED' && g.currentTurnSeat === nextRoom.mySeat) {
        SoundFX.playTurn();
        hapticImpact('MEDIUM');
      }
    }
  }

  _renderRoleBadges(roles = []) {
    return roles
      .map((r) => {
        if (r === 'BTN') return '<span class="th-pos-badge btn-d" title="庄家按钮">D</span>';
        if (r === 'SB') return '<span class="th-pos-badge sb" title="小盲注">SB</span>';
        if (r === 'BB') return '<span class="th-pos-badge bb" title="大盲注">BB</span>';
        return '';
      })
      .join('');
  }

  _renderSeatPlate(seatObj, gp, isTurn, roundDelta, { isSelf = false } = {}) {
    if (!seatObj) return '';
    const rolesHtml = this._renderRoleBadges(gp?.roles || []);
    const botTag = seatObj.isBot
      ? `<span class="badge seat-bot-tag" style="font-size:10px; padding:1px 5px;">${BOT_LEVEL_LABELS[seatObj.botLevel] || '人机'}</span>`
      : seatObj.trustee
        ? '<span class="badge badge-gold" style="font-size:10px; padding:1px 5px;">托管</span>'
        : !seatObj.online
          ? '<span class="badge badge-red" style="font-size:10px; padding:1px 5px;">离线</span>'
          : '';
    const deltaStr = roundDelta ? ` (${roundDelta > 0 ? '+' : ''}${roundDelta})` : '';
    const interactiveAttrs = isSelf ? '' : ' role="button" tabindex="0" title="点击送花 / 扔鸡蛋互动"';
    const propHintHtml = isSelf ? '' : '<span class="seat-prop-hint" aria-hidden="true">🎁</span>';
    const tags = `${rolesHtml}${botTag}`;

    return `
      <div class="seat-plate th-seat-plate ${isSelf ? '' : 'seat-interactive'} ${isTurn ? 'active-turn' : ''} ${gp?.folded ? 'th-folded-plate' : ''}" data-seat="${seatObj.seat}"${interactiveAttrs}>
        <div class="avatar" style="background:${seatObj.avatarColor}">${escapeHtml(seatObj.nickname.slice(0, 1))}</div>
        <div class="seat-plate-meta">
          <div class="seat-name-row">
            <span class="seat-nickname">${escapeHtml(seatObj.nickname)}</span>
            ${propHintHtml}
          </div>
          <div class="seat-sub-row">
            <span class="th-stack-text">🪙 ${gp?.stack ?? 0}</span>
            <span style="margin-left:6px; opacity:0.8;">总:${seatObj.totalScore}${deltaStr}</span>
          </div>
          ${tags ? `<div class="seat-tags-row">${tags}</div>` : ''}
        </div>
      </div>
    `;
  }

  render(room, ctx) {
    const root = document.getElementById('poker-table-layer');
    const g = room?.game;
    if (!root || !g) return;

    const seatCount = g.playerCount || room.seats?.length || 6;
    const mySeat = room.mySeat;
    const oppSlots = getOpponentSlots(seatCount, mySeat);

    if (!room.turnDeadlineAt || g.phase === 'FINISHED') {
      this._lastTimerSec = null;
      this._lastTimerUrgent = false;
    }

    const isTimerSeat = (s) => {
      if (!room.turnDeadlineAt || g.phase === 'FINISHED' || g.currentTurnSeat !== s) return false;
      const seatObj = room.seats[s];
      return Boolean(seatObj && !seatObj.isBot && !seatObj.trustee);
    };

    const bestFiveSet = new Set(
      g.phase === 'FINISHED'
        ? (g.settlement?.pots?.[0]?.bestFive || [])
        : (g.myBestFive || [])
    );

    const renderOppPod = ({ seat, slot }) => {
      const gp = g.players[seat];
      const isTurn = g.phase !== 'FINISHED' && g.currentTurnSeat === seat;
      const plate = this._renderSeatPlate(room.seats[seat], gp, isTurn, g.roundDeltas[seat]);
      const cardsHtml = gp.folded
        ? '<div class="th-opp-cards folded"><span class="th-folded-stamp">已弃牌</span></div>'
        : Array.isArray(gp.hand)
          ? `<div class="th-opp-cards revealed">${gp.hand
              .map((c) => renderCardHtml(c, { size: 'bottom', extraClass: bestFiveSet.has(c) ? 'th-card-glow' : '' }))
              .join('')}</div>`
          : `<div class="th-opp-cards">${renderCardBackHtml({ size: 'bottom' })}${renderCardBackHtml({ size: 'bottom' })}</div>`;

      const betPill =
        gp.streetBet > 0
          ? `<span class="th-bet-chip">🪙 ${gp.streetBet}</span>`
          : '';
      const actText = actionLabel(gp.lastAction);
      const actPill = actText
        ? `<span class="th-action-pill ${actionToneClass(gp.lastAction)}">${escapeHtml(actText)}</span>`
        : '';
      const evalPill =
        gp.shownAtShowdown && gp.evaluated?.description
          ? `<span class="th-eval-pill">${escapeHtml(gp.evaluated.description)}</span>`
          : '';

      return `
        <div class="th-opp-pod th-slot-${slot} ${gp.folded ? 'is-folded' : ''}">
          ${plate}
          <div class="th-opp-foot">
            ${cardsHtml}
            ${isTimerSeat(seat) ? renderTurnClockHtml({ variant: 'opp', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent }) : ''}
            <div class="th-opp-status">${betPill}${actPill}${evalPill}</div>
          </div>
        </div>
      `;
    };

    const topSlots = oppSlots.filter((x) => x.slot.startsWith('top'));
    const leftSlot = oppSlots.find((x) => x.slot === 'left');
    const rightSlot = oppSlots.find((x) => x.slot === 'right');

    // 5 张公共牌槽位
    const dealtCount = (g.communityCards || []).length;
    const isFreshDeal = dealtCount > this.lastCommunityCount;
    const prevCount = this.lastCommunityCount;
    this.lastCommunityCount = dealtCount;

    const boardSlotsHtml = Array.from({ length: 5 }, (_, idx) => {
      const card = g.communityCards?.[idx];
      if (!card) {
        return '<div class="th-board-empty-slot"></div>';
      }
      const cls = [
        isFreshDeal && idx >= prevCount ? 'th-card-deal-in' : '',
        bestFiveSet.has(card) ? 'th-card-glow' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return renderCardHtml(card, { size: 'played', extraClass: cls });
    }).join('');

    const potsHtml =
      (g.pots || []).length > 1
        ? `<div class="th-side-pots">${g.pots
            .map((p) => `<span class="th-side-pot-pill">${escapeHtml(p.name)} ${p.amount}</span>`)
            .join('')}</div>`
        : '';

    const turnName = g.currentTurnSeat !== null ? room.seats[g.currentTurnSeat]?.nickname || '' : '';
    const turnBanner =
      g.phase === 'FINISHED'
        ? '本手已结算'
        : g.currentTurnSeat === mySeat
          ? '轮到您决策'
          : `等待 ${turnName} 行动`;

    // 自己区
    const selfPlayer = g.players[mySeat];
    const myHand = selfPlayer.hand || [];
    const bctx = g.bettingContext;
    const isMyTurn = g.phase !== 'FINISHED' && g.currentTurnSeat === mySeat && Boolean(bctx);

    if (isMyTurn && bctx.canRaise) {
      if (this.raiseValue < bctx.minRaiseTo || this.raiseValue > bctx.maxRaiseTo) {
        this.raiseValue = bctx.minRaiseTo;
      }
    }

    const selfCardsHtml = myHand
      .map((c) =>
        renderCardHtml(c, {
          size: 'hand',
          extraClass: [
            'th-self-hole-card',
            selfPlayer.folded ? 'th-card-dim' : '',
            !selfPlayer.folded && bestFiveSet.has(c) ? 'th-card-glow' : '',
          ]
            .filter(Boolean)
            .join(' '),
        })
      )
      .join('');

    let actionPanelHtml = '';
    if (isMyTurn) {
      const checkOrCallBtn = bctx.canCheck
        ? '<button type="button" class="btn btn-primary ddz-btn" data-th-act="CHECK">过牌 [C]</button>'
        : `<button type="button" class="btn btn-primary ddz-btn" data-th-act="CALL">${
            bctx.callAmount >= bctx.stack ? `🔥 全下跟注 ${bctx.callAmount}` : `跟注 ${bctx.callAmount}`
          } [C]</button>`;

      let raiseControlsHtml = '';
      if (bctx.canRaise) {
        const pot = Math.max(bctx.bigBlind * 2, bctx.pot);
        const presets = [
          { label: '最小', val: bctx.minRaiseTo },
          { label: '1/2池', val: Math.round(bctx.currentBet + pot * 0.5) },
          { label: '2/3池', val: Math.round(bctx.currentBet + pot * 0.67) },
          { label: '底池', val: Math.round(bctx.currentBet + pot) },
        ];
        const presetBtns = presets
          .map((pr) => {
            const clamped = Math.max(bctx.minRaiseTo, Math.min(bctx.maxRaiseTo, pr.val));
            return `<button type="button" class="th-preset-btn" data-th-preset="${clamped}">${pr.label} (${clamped})</button>`;
          })
          .join('');
        const raiseVerb = bctx.currentBet === 0 ? '下注' : '加注至';
        raiseControlsHtml = `
          <div class="th-raise-bar">
            <div class="th-preset-row">${presetBtns}</div>
            <div class="th-slider-row">
              <input id="th-raise-slider" class="th-raise-slider" type="range"
                min="${bctx.minRaiseTo}" max="${bctx.maxRaiseTo}" step="${Math.max(1, g.smallBlind)}"
                value="${this.raiseValue}" />
              <button type="button" id="btn-th-raise-go" class="btn btn-gold ddz-btn" data-th-act="RAISE">
                ${raiseVerb} <span id="th-raise-num">${this.raiseValue}</span> [R]
              </button>
            </div>
          </div>
        `;
      }

      actionPanelHtml = `
        <div class="th-action-panel">
          <div class="th-main-btns">
            <button type="button" class="btn btn-danger ddz-btn" data-th-act="FOLD">弃牌 [F]</button>
            ${checkOrCallBtn}
            ${
              bctx.canRaise
                ? `<button type="button" class="btn ddz-btn th-btn-allin" data-th-act="ALL_IN">🔥 ALL-IN (${bctx.maxRaiseTo})</button>`
                : ''
            }
          </div>
          ${raiseControlsHtml}
        </div>
      `;
    }

    const selfPlate = this._renderSeatPlate(room.seats[mySeat], selfPlayer, isMyTurn, g.roundDeltas[mySeat], {
      isSelf: true,
    });
    const selfActText = actionLabel(selfPlayer.lastAction);

    root.innerHTML = `
      <div class="th-stage">
        <div class="ddz-top-strip">
          <div class="ddz-stats-strip">
            <span class="ddz-stat-chip mult">♠ ${escapeHtml(g.streetLabel || g.phase)}</span>
            <span class="ddz-stat-chip">盲注 ${g.smallBlind}/${g.bigBlind}${g.ante ? ` · 前注 ${g.ante}` : ''}</span>
            <span class="ddz-stat-chip">有效带入 ${g.startingStack}</span>
          </div>
        </div>

        <div class="th-top-opps th-top-count-${topSlots.length}">
          ${topSlots.map(renderOppPod).join('')}
        </div>

        <div class="th-middle-row">
          <div class="th-side-col th-side-left">
            ${leftSlot ? renderOppPod(leftSlot) : ''}
          </div>

          <div class="th-felt-oval">
            <div class="th-pot-badge">🪙 总底池 <strong>${g.totalPot || 0}</strong></div>
            ${potsHtml}
            <div class="th-board-cards">${boardSlotsHtml}</div>
            <div class="th-turn-status">${escapeHtml(turnBanner)}</div>
          </div>

          <div class="th-side-col th-side-right">
            ${rightSlot ? renderOppPod(rightSlot) : ''}
          </div>
        </div>

        <div class="th-bottom-zone">
          <div class="th-self-top-row">
            <div class="th-self-cards-wrap">
              ${isTimerSeat(mySeat) ? renderTurnClockHtml({ variant: 'self', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent }) : ''}
              <div class="th-self-hole-row">${selfCardsHtml}</div>
              <div class="th-self-badges">
                ${g.myHandHint ? `<span class="th-hand-hint-pill">✨ ${escapeHtml(g.myHandHint)}</span>` : ''}
                ${selfPlayer.streetBet > 0 ? `<span class="th-bet-chip">本街已投 🪙 ${selfPlayer.streetBet}</span>` : ''}
                ${selfActText ? `<span class="th-action-pill ${actionToneClass(selfPlayer.lastAction)}">${escapeHtml(selfActText)}</span>` : ''}
              </div>
            </div>
            ${actionPanelHtml}
          </div>
          <div class="ddz-self-meta">
            ${selfPlate}
            <span class="self-turn-hint ${isMyTurn ? 'active' : ''}">
              ${isMyTurn ? '轮到您行动：弃牌 [F] / 过牌跟注 [C] / 加注 [R]' : selfPlayer.folded ? '本手已弃牌，观战中...' : '等待其他玩家行动...'}
            </span>
          </div>
        </div>
      </div>
    `;

    this._bindInteractions(room, ctx);
  }

  updateTimerDisplay(sec, isUrgent) {
    this._lastTimerSec = sec;
    this._lastTimerUrgent = Boolean(isUrgent);
    syncTurnClockElements(document.getElementById('poker-table-layer'), sec, isUrgent);
  }

  _bindInteractions(room, ctx) {
    const root = document.getElementById('poker-table-layer');
    if (!root) return;

    const slider = document.getElementById('th-raise-slider');
    const numEl = document.getElementById('th-raise-num');
    if (slider) {
      slider.addEventListener('input', () => {
        this.raiseValue = Number(slider.value);
        if (numEl) numEl.textContent = String(this.raiseValue);
      });
    }

    root.querySelectorAll('[data-th-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.playSelect();
        const val = Number(btn.dataset.thPreset);
        this.raiseValue = val;
        if (slider) slider.value = String(val);
        if (numEl) numEl.textContent = String(val);
      });
    });

    root.querySelectorAll('[data-th-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.thAct;
        SoundFX.playClick();
        hapticImpact('LIGHT');
        if (act === 'RAISE') {
          ctx.sendGameAction({ type: 'RAISE', amount: Number(this.raiseValue) });
        } else {
          ctx.sendGameAction({ type: act });
        }
      });
    });
  }

  handleKeyDown(e, room, ctx) {
    const g = room?.game;
    if (!g || g.phase === 'FINISHED' || g.currentTurnSeat !== room.mySeat) return false;
    const bctx = g.bettingContext;
    if (!bctx) return false;
    const k = e.key.toLowerCase();

    if (k === 'f') {
      e.preventDefault();
      ctx.sendGameAction({ type: 'FOLD' });
      return true;
    }
    if (k === 'c') {
      e.preventDefault();
      ctx.sendGameAction({ type: bctx.canCheck ? 'CHECK' : 'CALL' });
      return true;
    }
    if (k === 'r' && bctx.canRaise) {
      e.preventDefault();
      ctx.sendGameAction({ type: 'RAISE', amount: Number(this.raiseValue || bctx.minRaiseTo) });
      return true;
    }
    return false;
  }

  renderSettlement(room, settlement) {
    const seatName = (s) => escapeHtml(room.seats[s]?.nickname || `座位${s + 1}`);
    const isFinal = room.status === 'finished';

    let title;
    let subtitle;
    if (isFinal && room.earlyEnded) {
      title = `整场战报（提前结束 · 已完 ${room.completedRounds ?? 0}/${room.totalRounds} 局）`;
      subtitle = '未完小局作废，保留累计战绩';
    } else {
      title = isFinal ? `整场战报（共 ${room.totalRounds} 局）` : `第 ${settlement.roundNumber} 手结算`;
      const foldWinnerDesc =
        settlement.endReason === 'all_fold'
          ? (settlement.players || []).find((p) => p.hasWon)?.evaluated?.description || ''
          : '';
      subtitle =
        settlement.endReason === 'ended_early'
          ? '提前结束'
          : settlement.endReason === 'all_fold'
            ? `弃牌收池 · 底池 ${settlement.totalPot || 0}${foldWinnerDesc ? ` · 亮牌：${foldWinnerDesc}` : ''}`
            : `摊牌比牌 · 总底池 ${settlement.totalPot || 0}`;
    }

    const boardHtml =
      (settlement.communityCards || []).length > 0
        ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
             <span style="font-size:12px; color:var(--gold-soft); font-weight:700;">公共牌：</span>
             <div style="display:flex; gap:4px;">${settlement.communityCards.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>
           </div>`
        : settlement.endReason !== 'ended_early'
          ? '<div style="font-size:12px; color:var(--text-muted);">公共牌：翻牌前结束（未发公共牌）</div>'
          : '';

    const notes = [];
    if (!isFinal && settlement.nextDealerSeat !== undefined) {
      notes.push(`🃏 下一手庄家(BTN)：${seatName(settlement.nextDealerSeat)}`);
    }
    for (const n of settlement.notes || []) {
      notes.push(escapeHtml(n).replace(/座位(\d+)/g, (_, idx) => seatName(Number(idx) - 1)));
    }

    const summaryBar = `
      <div class="ddz-settle-summary-bar">
        <div style="font-size:12px; line-height:1.6;">
          ${notes.map((n) => `<div>${n}</div>`).join('')}
        </div>
        ${boardHtml}
      </div>
    `;

    const rowsHtml = (settlement.players || [])
      .map((p) => {
        const seatObj = room.seats[p.seat];
        const deltaClass = p.delta > 0 ? 'score-pos' : p.delta < 0 ? 'score-neg' : '';
        const deltaText = p.delta > 0 ? `+${p.delta}` : String(p.delta);
        const roleTags = this._renderRoleBadges(p.roles || []);
        const statusTag = p.hasWon
          ? '<span class="badge badge-gold">赢家</span>'
          : p.folded
            ? '<span class="badge">已弃牌</span>'
            : '<span class="badge">摊牌负</span>';
        const evalText = p.evaluated?.description
          ? `<span style="font-size:12px; color:#a8f3d4; font-weight:700;">${escapeHtml(p.evaluated.description)}</span>`
          : '';
        const bestFiveSet = new Set(p.hasWon ? p.evaluated?.bestFive || [] : []);
        const cardsHtml =
          Array.isArray(p.hand) && p.hand.length > 0
            ? `<div style="display:flex; gap:4px; align-items:center;">${p.hand
                .map((c) => renderCardHtml(c, { size: 'mini', extraClass: bestFiveSet.has(c) ? 'th-card-glow' : '' }))
                .join('')}${evalText ? `<span style="margin-left:6px;">${evalText}</span>` : ''}</div>`
            : `<span style="font-size:12px; color:var(--text-muted);">${p.folded ? '已盖牌弃权' : '未亮牌获胜'}</span>`;

        return `
          <div class="settle-player-row">
            <div class="settle-row-top">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <strong>${seatName(p.seat)}</strong>
                ${roleTags}${statusTag}
                <span style="font-size:11px; color:var(--text-muted);">投入 ${p.totalContribution || 0}${p.wonAmount ? ` · 赢得 ${p.wonAmount}` : ''}</span>
              </div>
              <div style="display:flex; align-items:center; gap:12px;">
                <span class="${deltaClass}" style="font-size:16px;">本手 ${deltaText}</span>
                <span style="font-size:13px; color:var(--gold-soft);">总分 ${seatObj?.totalScore ?? 0}</span>
              </div>
            </div>
            <div style="margin-top:6px;">${cardsHtml}</div>
          </div>
        `;
      })
      .join('');

    return {
      title,
      subtitle,
      bodyHtml: `${summaryBar}${rowsHtml}`,
    };
  }
}

export const texasHoldemRenderer = new TexasHoldemTableRenderer();
