import { baseCardCode, renderCardHtml, renderCardBackHtml, preloadCardAssets } from '../cardsAssets.js';
import { renderTurnClockHtml, syncTurnClockElements } from './turnClock.js';
import { SoundFX } from '../sound.js';
import { hapticImpact, hapticNotification } from '../nativeBridge.js';

const BOT_LEVEL_LABELS = { easy: '萌新', normal: '老手', hard: '雀神' };
const DECLARE_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cardRankOf(code) {
  const s = baseCardCode(code);
  if (s === 'BJ' || s === 'RJ') return s;
  return s.slice(1);
}

function getOpponentSlots(seatCount, mySeat) {
  const rel = (o) => (mySeat + o) % seatCount;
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

function computeHandOverlapPx(cardCount) {
  if (cardCount <= 1) return 0;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardW = vh <= 560
    ? Math.max(48, Math.min(64, vw * 0.06))
    : Math.max(56, Math.min(82, vw * 0.064));
  const maxWidth = Math.max(260, vw - 44);
  const idealStep = Math.round(cardW * 0.48);
  const fitStep = Math.floor((maxWidth - cardW) / Math.max(1, cardCount - 1));
  const step = Math.max(15, Math.min(idealStep, fitStep));
  return Math.round(step - cardW);
}

class HuPaiTableRenderer {
  constructor() {
    this.id = 'hupai';
    this.quickPhrases = [
      '我绝对没吹牛，不信你开！',
      '一眼假！抓你现行！',
      '演技拉满，稳住别慌！',
      '这堆牌谁收谁破产！',
      '真牌！信我一次！',
      '你敢开我就敢赢！',
      '先过一手看戏~',
      '哈哈哈哈！',
    ];
    this.selectedCards = new Set();
    this.selectedLeadRank = null;
    this.lastTurnKey = '';
    this._drag = null;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  reset() {
    this.selectedCards.clear();
    this.selectedLeadRank = null;
    this.lastTurnKey = '';
    this._drag = null;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  preloadAssets() {
    preloadCardAssets();
  }

  visualPosForSeat(seat, mySeat, seatCount = 4) {
    if (seat === mySeat) return 'bottom';
    const slots = getOpponentSlots(seatCount || 4, mySeat);
    const hit = slots.find((x) => x.seat === seat);
    if (!hit) return 'top';
    if (hit.slot === 'left' || hit.slot === 'top-left') return 'left';
    if (hit.slot === 'right' || hit.slot === 'top-right') return 'right';
    return 'top';
  }

  getOpponentSeatEntries(room) {
    if (!room || !Array.isArray(room.seats)) return [];
    const n = room.seats.length || 4;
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
    const seatCount = g.playerCount || nextRoom.seats?.length || 4;

    const roundChanged =
      !prevRoom?.game ||
      prevRoom.currentRound !== nextRoom.currentRound ||
      (prevRoom.status === 'finished' && nextRoom.status === 'playing');
    if (roundChanged) {
      this.selectedCards.clear();
      this.selectedLeadRank = null;
      SoundFX.playShuffle();
    }

    const events = g.events || [];
    let maxTs = ctx.getLastEventTs();
    for (const ev of events) {
      if (ev.ts <= ctx.getLastEventTs()) continue;
      if (ev.ts > maxTs) maxTs = ev.ts;
      const seatName = nextRoom.seats[ev.seat]?.nickname || '';

      if (ev.type === 'HP_PLAY') {
        SoundFX.playCardPlay(ev.count || 1);
        if (ev.isFinalPlay) {
          ctx.showCallout(`⚠️ ${seatName} 打出最后 ${ev.count} 张 ${ev.declaredRank}！验不验？`, 'gang', 2100);
          SoundFX.speak(`${seatName}出完牌了，${ev.count}张${ev.declaredRank}`, { priority: true });
        } else {
          SoundFX.speak(`${ev.count}张${ev.declaredRank}`, { priority: false });
        }
      } else if (ev.type === 'HP_PASS') {
        SoundFX.playCardPass();
        SoundFX.speak(ev.isFinal ? '放行' : '过', { priority: false });
      } else if (ev.type === 'HP_PILE_CLEARED') {
        SoundFX.playShuffle();
        ctx.showCallout(`✨ 全员过牌！${ev.clearedCount} 张牌安全作废，${seatName} 重新领出`, 'peng', 1600);
      } else if (ev.type === 'HP_CHALLENGE') {
        const accusedName = nextRoom.seats[ev.accusedSeat]?.nickname || '';
        SoundFX.playBluffChallenge();
        if (ev.wasBluff) {
          SoundFX.playBluffCaught();
          ctx.showCallout(`🎯 ${seatName} 抓唬成功！${accusedName} 收走 ${ev.penaltyCount} 张！`, 'bomb', 2400);
          SoundFX.speak(`抓唬成功，${accusedName}吹牛被抓`, { priority: true });
          hapticImpact('HEAVY');
        } else {
          SoundFX.playBluffSafe();
          ctx.showCallout(`😅 误抓好人！${accusedName} 全是真牌，${seatName} 收走 ${ev.penaltyCount} 张！`, 'spring', 2400);
          SoundFX.speak(`误抓好人，全是真牌`, { priority: true });
          hapticNotification('WARNING');
        }
      } else if (ev.type === 'HP_FINISH') {
        SoundFX.playHu();
        ctx.showCallout(`🏆 ${seatName} 清空手牌获胜！`, 'hu', 2200);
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

    const turnKey = `${nextRoom.currentRound}:${g.subPhase}:${g.currentTurnSeat}:${g.pileCount}:${g.lastReveal?.id || 0}`;
    if (turnKey !== this.lastTurnKey) {
      this.lastTurnKey = turnKey;
      if (g.phase === 'PLAYING' && g.currentTurnSeat === nextRoom.mySeat) {
        SoundFX.playTurn();
        hapticImpact('MEDIUM');
      }
    }

    const myHand = new Set(g.players[nextRoom.mySeat]?.hand || []);
    for (const c of [...this.selectedCards]) {
      if (!myHand.has(c)) this.selectedCards.delete(c);
    }
  }

  _renderSeatPlate(seatObj, gp, isTurn, roundDelta, { isSelf = false, isDealer = false } = {}) {
    if (!seatObj) return '';
    const dealerBadge = isDealer ? '<span class="dealer-seal">先</span>' : '';
    const warnBadge =
      !isSelf && gp && gp.handCount > 0 && gp.handCount <= 2
        ? `<span class="ddz-warn-pill">剩${gp.handCount}张!</span>`
        : !isSelf && gp && gp.handCount === 0
          ? '<span class="ddz-warn-pill">已清手!</span>'
          : '';
    const botTag = seatObj.isBot
      ? `<span class="badge seat-bot-tag" style="font-size:10px; padding:1px 5px;">${BOT_LEVEL_LABELS[seatObj.botLevel] || '人机'}</span>`
      : seatObj.trustee
        ? '<span class="badge badge-gold" style="font-size:10px; padding:1px 5px;">托管</span>'
        : !seatObj.online
          ? '<span class="badge badge-red" style="font-size:10px; padding:1px 5px;">离线</span>'
          : '';
    const deltaStr = roundDelta ? ` (${roundDelta > 0 ? '+' : ''}${roundDelta})` : '';
    const tags = `${dealerBadge}${warnBadge}${botTag}`;
    const interactiveAttrs = isSelf ? '' : ' role="button" tabindex="0" title="点击送花 / 扔鸡蛋互动"';
    const propHintHtml = isSelf ? '' : '<span class="seat-prop-hint" aria-hidden="true">🎁</span>';

    return `
      <div class="seat-plate ${isSelf ? '' : 'seat-interactive'} ${isTurn ? 'active-turn' : ''}" data-seat="${seatObj.seat}"${interactiveAttrs}>
        <div class="avatar" style="background:${seatObj.avatarColor}">${escapeHtml(seatObj.nickname.slice(0, 1))}</div>
        <div class="seat-plate-meta">
          <div class="seat-name-row">
            <span class="seat-nickname">${escapeHtml(seatObj.nickname)}</span>
            ${propHintHtml}
          </div>
          <div class="seat-sub-row">
            <span>总分: <strong style="color:var(--gold-soft)">${seatObj.totalScore}</strong>${deltaStr}</span>
          </div>
          ${tags ? `<div class="seat-tags-row">${tags}</div>` : ''}
        </div>
      </div>
    `;
  }

  _renderActionPill(la) {
    if (!la) return '';
    if (la.type === 'PLAY') {
      return `<span class="ddz-action-pill bid">扣出 ${la.count} 张「${escapeHtml(la.declaredRank)}」</span>`;
    }
    if (la.type === 'PASS') {
      return `<span class="ddz-action-pill pass">${la.isFinal ? '放行' : '过'}</span>`;
    }
    if (la.type === 'CHALLENGE') {
      return la.wasBluff
        ? `<span class="ddz-action-pill bid">🎯 抓唬成功！</span>`
        : `<span class="ddz-action-pill pass">😅 误抓收 ${la.penaltyCount} 张</span>`;
    }
    return '';
  }

  _pickDefaultLeadRank(hand) {
    const counts = new Map();
    for (const c of hand) {
      const r = cardRankOf(c);
      if (DECLARE_RANKS.includes(r)) {
        counts.set(r, (counts.get(r) || 0) + 1);
      }
    }
    let best = 'A';
    let bestCnt = 0;
    for (const [r, cnt] of counts.entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        best = r;
      }
    }
    return best;
  }

  render(room, ctx) {
    const root = document.getElementById('poker-table-layer');
    const g = room?.game;
    if (!root || !g) return;

    const seatCount = g.playerCount || room.seats?.length || 4;
    const mySeat = room.mySeat;
    const oppSlots = getOpponentSlots(seatCount, mySeat);

    if (!room.turnDeadlineAt || g.phase === 'FINISHED') {
      this._lastTimerSec = null;
      this._lastTimerUrgent = false;
    }

    const isTimerSeat = (s) => {
      if (!room.turnDeadlineAt || g.phase !== 'PLAYING' || g.currentTurnSeat !== s) return false;
      const seatObj = room.seats[s];
      return Boolean(seatObj && !seatObj.isBot && !seatObj.trustee);
    };

    const renderOppPod = ({ seat, slot }) => {
      const gp = g.players[seat];
      const isTurn = g.phase === 'PLAYING' && g.currentTurnSeat === seat;
      const warnCls = gp.handCount <= 2 ? 'warn' : '';
      const plate = this._renderSeatPlate(room.seats[seat], gp, isTurn, g.roundDeltas[seat], {
        isDealer: g.dealerSeat === seat,
      });
      return `
        <div class="hp-opp-pod th-slot-${slot}">
          <div class="ddz-opp-head">
            ${plate}
            <div class="ddz-deck-counter ${warnCls}" title="剩余 ${gp.handCount} 张">
              ${renderCardBackHtml({ size: 'mini' })}
              <span class="ddz-deck-count-num">${gp.handCount}</span>
            </div>
            ${isTimerSeat(seat) ? renderTurnClockHtml({ variant: 'opp', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent }) : ''}
          </div>
          <div class="hp-opp-action">${this._renderActionPill(gp.lastAction)}</div>
        </div>
      `;
    };

    const topSlots = oppSlots.filter((x) => x.slot.startsWith('top'));
    const leftSlot = oppSlots.find((x) => x.slot === 'left');
    const rightSlot = oppSlots.find((x) => x.slot === 'right');

    // 中央牌堆 & 最近验牌区
    const pileVisualCount = Math.min(6, g.pileCount || 0);
    const pileStackHtml =
      pileVisualCount > 0
        ? `<div class="hp-pile-stack">${Array.from({ length: pileVisualCount }, (_, i) =>
            renderCardBackHtml({
              size: 'played',
              extraClass: 'hp-pile-card',
            })
          ).join('')}</div>`
        : '<div class="hp-pile-empty">牌堆为空 · 等待领出</div>';

    const lastPlayName = g.lastPlay ? room.seats[g.lastPlay.seat]?.nickname || `座位${g.lastPlay.seat + 1}` : '';
    let centerHeadline = '';
    let centerSub = '';
    const turnName = g.currentTurnSeat !== null ? room.seats[g.currentTurnSeat]?.nickname || '' : '';

    if (g.phase === 'FINISHED') {
      centerHeadline = '本局已结束';
      centerSub = '请查看结算战报';
    } else if (g.subPhase === 'FINAL_CHALLENGE') {
      centerHeadline = `⚠️ 终局验牌！${lastPlayName} 已打完手牌！`;
      centerSub =
        g.currentTurnSeat === mySeat
          ? `他声称最后扣出 ${g.lastPlay?.count || 0} 张「${g.declaredRank}」，是否开牌抓唬？`
          : `等待 ${turnName} 决定是否抓唬（放行即对手获胜）`;
    } else if (g.subPhase === 'LEAD') {
      centerHeadline = g.currentTurnSeat === mySeat ? '轮到您领出（可真可唬）' : `等待 ${turnName} 领出声明`;
      centerSub = '选 1~' + (g.maxPlayCount || 4) + ' 张牌扣出，并声明任意点数 A~K';
    } else {
      centerHeadline =
        g.currentTurnSeat === mySeat
          ? `轮到您表态：抓唬 / 跟出「${g.declaredRank}」 / 过`
          : `等待 ${turnName} 表态`;
      centerSub = `${lastPlayName} 刚扣出 ${g.lastPlay?.count || 0} 张「${g.declaredRank}」（中央共 ${g.pileCount} 张）`;
    }

    // 最近一次开牌验真结果（醒目展示翻出的真牌 / 万能王 / 假牌）
    let revealBoxHtml = '';
    if (g.lastReveal) {
      const rv = g.lastReveal;
      const chName = room.seats[rv.challengerSeat]?.nickname || `座位${rv.challengerSeat + 1}`;
      const acName = room.seats[rv.accusedSeat]?.nickname || `座位${rv.accusedSeat + 1}`;
      const penName = room.seats[rv.penaltySeat]?.nickname || `座位${rv.penaltySeat + 1}`;
      const verdict = rv.wasBluff
        ? `🎯 ${chName} 抓唬成功！${acName} 吹牛现形，收走 ${rv.penaltyCount} 张牌`
        : `😅 ${chName} 误抓好人！${acName} 全是真牌，${penName} 收走 ${rv.penaltyCount} 张牌`;
      const cardsRevealHtml = (rv.cardChecks || [])
        .map((item) => {
          const badge = item.isWild
            ? '<span class="hp-check-tag wild">🃏赖</span>'
            : item.isTruth
              ? '<span class="hp-check-tag truth">✅真</span>'
              : '<span class="hp-check-tag bluff">❌假</span>';
          return `<div class="hp-reveal-item">
            ${renderCardHtml(item.code, { size: 'bottom', extraClass: item.isTruth ? 'hp-card-truth' : 'hp-card-bluff' })}
            ${badge}
          </div>`;
        })
        .join('');
      revealBoxHtml = `
        <div class="hp-reveal-banner ${rv.wasBluff ? 'caught' : 'safe'}">
          <div class="hp-reveal-title">${escapeHtml(verdict)}（声明：${escapeHtml(rv.declaredRank)}）</div>
          <div class="hp-reveal-cards">${cardsRevealHtml}</div>
        </div>
      `;
    }

    // 自己区
    const selfPlayer = g.players[mySeat];
    const myHand = selfPlayer.hand || [];
    const selectedArr = myHand.filter((c) => this.selectedCards.has(c));
    const isMyTurn = g.phase === 'PLAYING' && g.currentTurnSeat === mySeat;
    const isLead = isMyTurn && g.subPhase === 'LEAD';
    const isFollow = isMyTurn && g.subPhase === 'FOLLOW';
    const isFinalChallenge = isMyTurn && g.subPhase === 'FINAL_CHALLENGE';

    if (isLead && !this.selectedLeadRank) {
      this.selectedLeadRank = this._pickDefaultLeadRank(myHand);
    }

    const activeRank = isLead ? this.selectedLeadRank : g.declaredRank;
    const isCardTruth = (c) => {
      const r = cardRankOf(c);
      if (g.jokersWild && (r === 'BJ' || r === 'RJ')) return true;
      return r === activeRank;
    };
    const selIsBluff = selectedArr.length > 0 && activeRank ? selectedArr.some((c) => !isCardTruth(c)) : false;

    // 统计手里各点数张数，辅助领出选择器显示
    const handRankCounts = new Map();
    for (const c of myHand) {
      const r = cardRankOf(c);
      handRankCounts.set(r, (handRankCounts.get(r) || 0) + 1);
    }

    let rankSelectorHtml = '';
    if (isLead) {
      rankSelectorHtml = `
        <div class="hp-rank-picker">
          <span class="hp-rank-picker-lbl">声明点数：</span>
          <div class="hp-rank-pills">
            ${DECLARE_RANKS.map((r) => {
              const cnt = handRankCounts.get(r) || 0;
              const active = this.selectedLeadRank === r;
              return `<button type="button" class="hp-rank-btn ${active ? 'active' : ''} ${cnt > 0 ? 'has-cards' : ''}" data-hp-rank="${r}">
                <span>${r}</span>${cnt > 0 ? `<sub>×${cnt}</sub>` : ''}
              </button>`;
            }).join('')}
          </div>
        </div>
      `;
    }

    const selfClockHtml = isTimerSeat(mySeat)
      ? renderTurnClockHtml({ variant: 'self', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent })
      : '';

    let actionRowHtml = '';
    if (isLead) {
      const selBadge =
        selectedArr.length > 0
          ? `<span class="ddz-sel-preview ${selIsBluff ? 'hp-bluff-preview' : 'valid'}">已选 ${selectedArr.length}/${g.maxPlayCount} 张 · ${
              selIsBluff ? `🎭 唬牌（声称 ${activeRank}）` : `✅ 全真牌（${activeRank}）`
            }</span>`
          : `<span class="ddz-sel-preview">请选 1~${g.maxPlayCount} 张牌并选声明点数</span>`;

      actionRowHtml = `
        ${selBadge}
        ${selfClockHtml}
        <button type="button" class="btn ddz-btn" data-hp-act="CLEAR" ${selectedArr.length === 0 ? 'disabled' : ''}>重选</button>
        <button type="button" class="btn ${selIsBluff ? 'hp-btn-bluff' : 'btn-gold'} ddz-btn ddz-btn-play" data-hp-act="PLAY" ${selectedArr.length > 0 && activeRank ? '' : 'disabled'}>
          ${selIsBluff ? `🎭 唬出 ${selectedArr.length} 张 ${activeRank}` : `🃏 扣出 ${selectedArr.length} 张 ${activeRank || ''}`}
        </button>
      `;
    } else if (isFollow) {
      const selBadge =
        selectedArr.length > 0
          ? `<span class="ddz-sel-preview ${selIsBluff ? 'hp-bluff-preview' : 'valid'}">已选 ${selectedArr.length}/${g.maxPlayCount} 张 · ${
              selIsBluff ? `🎭 掺假唬跟 ${activeRank}` : `✅ 真牌跟出 ${activeRank}`
            }</span>`
          : '';
      actionRowHtml = `
        ${selBadge}
        <button type="button" class="btn ddz-btn hp-btn-challenge" data-hp-act="CHALLENGE">🔍 不信！抓唬 [Q]</button>
        ${selfClockHtml}
        <button type="button" class="btn ddz-btn" data-hp-act="PASS">过牌 [Space]</button>
        <button type="button" class="btn ddz-btn" data-hp-act="CLEAR" ${selectedArr.length === 0 ? 'disabled' : ''}>重选</button>
        <button type="button" class="btn ${selIsBluff ? 'hp-btn-bluff' : 'btn-gold'} ddz-btn ddz-btn-play" data-hp-act="PLAY" ${selectedArr.length > 0 ? '' : 'disabled'}>
          ${selectedArr.length > 0 ? (selIsBluff ? `🎭 唬跟 ${selectedArr.length} 张 ${activeRank}` : `🃏 跟出 ${selectedArr.length} 张 ${activeRank}`) : `选牌跟出 ${activeRank}`}
        </button>
      `;
    } else if (isFinalChallenge) {
      actionRowHtml = `
        <span class="ddz-sel-preview invalid">上家已出完最后手牌！放行即判其获胜</span>
        <button type="button" class="btn ddz-btn hp-btn-challenge" data-hp-act="CHALLENGE">🔍 开牌验真！抓唬 [Q]</button>
        ${selfClockHtml}
        <button type="button" class="btn ddz-btn" data-hp-act="PASS">信了，放行 [Space]</button>
      `;
    }

    const handOverlap = computeHandOverlapPx(myHand.length);
    const handCardsHtml = myHand
      .map((code) => {
        const matchesActive = activeRank && isCardTruth(code);
        return renderCardHtml(code, {
          size: 'hand',
          selected: this.selectedCards.has(code),
          extraClass: matchesActive ? 'hp-card-match' : '',
          attrs: `data-hand-card="${escapeHtml(code)}"`,
        });
      })
      .join('');

    const selfPlate = this._renderSeatPlate(room.seats[mySeat], selfPlayer, isMyTurn, g.roundDeltas[mySeat], {
      isSelf: true,
      isDealer: g.dealerSeat === mySeat,
    });

    root.innerHTML = `
      <div class="hp-stage">
        <div class="ddz-top-strip">
          <div class="ddz-stats-strip">
            <span class="ddz-stat-chip mult">${g.declaredRank ? `📢 当前声明：${escapeHtml(g.declaredRank)}` : '📢 等待领出声明'}</span>
            <span class="ddz-stat-chip">🃏 中央牌堆 ${g.pileCount || 0} 张</span>
            <span class="ddz-stat-chip">已作废 ${g.discardedCount || 0} 张</span>
            <span class="ddz-stat-chip">${g.jokersWild ? '👑 大小王万能' : '52张纯博弈'}</span>
          </div>
        </div>

        <div class="th-top-opps th-top-count-${topSlots.length}">
          ${topSlots.map(renderOppPod).join('')}
        </div>

        <div class="hp-arena">
          <div class="th-side-col th-side-left">
            ${leftSlot ? renderOppPod(leftSlot) : ''}
          </div>

          <div class="hp-center-stage">
            <div class="hp-pile-board ${g.subPhase === 'FINAL_CHALLENGE' ? 'final-alert' : ''}">
              ${
                g.declaredRank
                  ? `<div class="hp-rank-seal">${escapeHtml(g.declaredRank)}</div>`
                  : ''
              }
              <div class="hp-pile-info">
                ${pileStackHtml}
                <div class="ddz-center-turn">${escapeHtml(centerHeadline)}</div>
                <div class="ddz-center-sub">${escapeHtml(centerSub)}</div>
              </div>
            </div>
            ${revealBoxHtml}
          </div>

          <div class="th-side-col th-side-right">
            ${rightSlot ? renderOppPod(rightSlot) : ''}
          </div>
        </div>

        <div class="ddz-bottom-zone">
          ${rankSelectorHtml}
          <div id="hp-action-row" class="ddz-action-row">${actionRowHtml}</div>
          <div id="hp-hand-fan" class="ddz-hand-fan" style="--ddz-hand-overlap:${handOverlap}px;">
            ${handCardsHtml}
          </div>
          <div class="ddz-self-meta">
            ${selfPlate}
            <span class="badge">余 ${myHand.length} 张</span>
            <span class="self-turn-hint ${isMyTurn ? 'active' : ''}">
              ${
                isLead
                  ? '选 1~' + g.maxPlayCount + ' 张牌并选声明点数，可真可唬（Enter 出牌）'
                  : isFollow
                    ? '点「抓唬」翻开上家扣牌，或选牌继续跟出，或过牌（Q 抓唬 / Space 过）'
                    : isFinalChallenge
                      ? '终局验牌：抓唬或放行（Q 抓唬 / Space 放行）'
                      : '等待其他玩家表态...'
              }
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
    const g = room.game;
    const root = document.getElementById('poker-table-layer');
    if (!root) return;

    root.querySelectorAll('[data-hp-rank]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundFX.playSelect();
        this.selectedLeadRank = btn.dataset.hpRank;
        this.render(ctx.getRoom(), ctx);
      });
    });

    root.querySelectorAll('[data-hp-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.hpAct;
        if (act === 'CLEAR') {
          SoundFX.playSelect();
          this.selectedCards.clear();
          this.render(ctx.getRoom(), ctx);
        } else if (act === 'PASS' || act === 'CHALLENGE') {
          SoundFX.playClick();
          this.selectedCards.clear();
          ctx.sendGameAction({ type: act });
        } else if (act === 'PLAY') {
          this._submitSelectedPlay(ctx.getRoom(), ctx);
        }
      });
    });

    const fan = document.getElementById('hp-hand-fan');
    if (!fan) return;
    const maxPlay = g.maxPlayCount || 4;

    const applyCardState = (cardEl, shouldSelect) => {
      const code = cardEl?.dataset?.handCard;
      if (!code) return false;
      const had = this.selectedCards.has(code);
      if (had === shouldSelect) return false;
      if (shouldSelect) {
        if (this.selectedCards.size >= maxPlay) {
          SoundFX.playError();
          ctx.showToast(`单手最多扣出 ${maxPlay} 张牌`, true);
          return false;
        }
        this.selectedCards.add(code);
        // 领出时若用户先点了一张普通牌，自动将声明点数同步为该牌点数（若用户未手动选或首次选牌）
        if (g.subPhase === 'LEAD' && this.selectedCards.size === 1) {
          const r = cardRankOf(code);
          if (DECLARE_RANKS.includes(r)) {
            this.selectedLeadRank = r;
          }
        }
      } else {
        this.selectedCards.delete(code);
      }
      cardEl.classList.toggle('selected', shouldSelect);
      return true;
    };

    const getCardElFromPoint = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      return hit ? hit.closest?.('[data-hand-card]') : null;
    };

    fan.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const cardEl = e.target.closest?.('[data-hand-card]');
      if (!cardEl) return;
      const code = cardEl.dataset.handCard;
      const targetSelected = !this.selectedCards.has(code);
      this._drag = {
        pointerId: e.pointerId,
        targetSelected,
        touched: new Set([code]),
      };
      if (applyCardState(cardEl, targetSelected)) {
        SoundFX.playSelect();
        hapticImpact('LIGHT');
      }
      try {
        fan.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    fan.addEventListener('pointermove', (e) => {
      if (!this._drag || this._drag.pointerId !== e.pointerId) return;
      const cardEl = getCardElFromPoint(e.clientX, e.clientY);
      const code = cardEl?.dataset?.handCard;
      if (!code || this._drag.touched.has(code)) return;
      this._drag.touched.add(code);
      if (applyCardState(cardEl, this._drag.targetSelected)) {
        SoundFX.playSelect();
      }
    });

    const endDrag = (e) => {
      if (!this._drag || (e && this._drag.pointerId !== e.pointerId)) return;
      this._drag = null;
      const curRoom = ctx.getRoom();
      if (curRoom?.game?.phase === 'PLAYING' && curRoom.game.currentTurnSeat === curRoom.mySeat) {
        this.render(curRoom, ctx);
      }
    };

    fan.addEventListener('pointerup', endDrag);
    fan.addEventListener('pointercancel', endDrag);
  }

  _submitSelectedPlay(room, ctx) {
    const g = room?.game;
    if (!g || g.phase !== 'PLAYING' || g.currentTurnSeat !== room.mySeat) return;
    if (g.subPhase === 'FINAL_CHALLENGE') return;
    const myHand = g.players[room.mySeat]?.hand || [];
    const cards = myHand.filter((c) => this.selectedCards.has(c));
    if (cards.length === 0) {
      SoundFX.playError();
      ctx.showToast('请先选择要扣出的牌', true);
      return;
    }
    const action = { type: 'PLAY', cards };
    if (g.subPhase === 'LEAD') {
      const rank = this.selectedLeadRank || this._pickDefaultLeadRank(myHand);
      action.declaredRank = rank;
    }
    this.selectedCards.clear();
    hapticImpact('LIGHT');
    ctx.sendGameAction(action);
  }

  handleKeyDown(e, room, ctx) {
    const g = room?.game;
    if (!g || g.phase !== 'PLAYING' || g.currentTurnSeat !== room.mySeat) return false;
    const k = e.key.toLowerCase();

    if (e.key === 'Enter' && g.subPhase !== 'FINAL_CHALLENGE') {
      e.preventDefault();
      this._submitSelectedPlay(room, ctx);
      return true;
    }
    if (k === 'q' && g.subPhase !== 'LEAD') {
      e.preventDefault();
      this.selectedCards.clear();
      ctx.sendGameAction({ type: 'CHALLENGE' });
      return true;
    }
    if (e.code === 'Space' && g.subPhase !== 'LEAD') {
      e.preventDefault();
      this.selectedCards.clear();
      ctx.sendGameAction({ type: 'PASS' });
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
      title = isFinal ? `整场战报（共 ${room.totalRounds} 局）` : `第 ${settlement.roundNumber} 局结算`;
      subtitle =
        settlement.endReason === 'ended_early'
          ? '提前结束'
          : settlement.endReason === 'challenge_failed_win'
            ? '验牌清白夺冠'
            : '清空手牌获胜';
    }

    const notes = [];
    if (!isFinal && settlement.nextDealerSeat !== undefined) {
      notes.push(`🃏 下局先手：${seatName(settlement.nextDealerSeat)}`);
    }
    for (const n of settlement.notes || []) {
      notes.push(escapeHtml(n).replace(/座位(\d+)/g, (_, idx) => seatName(Number(idx) - 1)));
    }

    const summaryBar = `
      <div class="ddz-settle-summary-bar">
        <div style="font-size:12px; line-height:1.6;">
          ${notes.map((n) => `<div>${n}</div>`).join('')}
        </div>
      </div>
    `;

    const rowsHtml = (settlement.players || [])
      .map((p) => {
        const seatObj = room.seats[p.seat];
        const deltaClass = p.delta > 0 ? 'score-pos' : p.delta < 0 ? 'score-neg' : '';
        const deltaText = p.delta > 0 ? `+${p.delta}` : String(p.delta);
        const winTag = p.hasWon ? '<span class="badge badge-gold">🏆 胜</span>' : `<span class="badge">余 ${p.remainingCount} 张</span>`;
        const statsTags = [
          p.successfulBluffs > 0 ? `<span class="badge" style="color:#ffd89b;">🎭唬过×${p.successfulBluffs}</span>` : '',
          p.successfulCatches > 0 ? `<span class="badge badge-green">🕵️抓唬×${p.successfulCatches}</span>` : '',
          p.caughtBluffs > 0 ? `<span class="badge badge-red">被抓×${p.caughtBluffs}</span>` : '',
        ].join('');

        const handHtml =
          p.hand && p.hand.length > 0
            ? `<div class="ddz-settle-cards">${p.hand.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>`
            : '<span style="font-size:12px; color:#88f0c7; font-weight:700;">✨ 手牌已清空</span>';

        return `
          <div class="settle-player-row">
            <div class="settle-row-top">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <strong>${seatName(p.seat)}</strong>
                ${winTag}${statsTags}
              </div>
              <div style="display:flex; align-items:center; gap:12px;">
                <span class="${deltaClass}" style="font-size:16px;">本局 ${deltaText}</span>
                <span style="font-size:13px; color:var(--gold-soft);">总分 ${seatObj?.totalScore ?? 0}</span>
              </div>
            </div>
            <div style="margin-top:6px;">${handHtml}</div>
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

export const hupaiRenderer = new HuPaiTableRenderer();
