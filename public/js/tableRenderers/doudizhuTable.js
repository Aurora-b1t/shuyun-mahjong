import { baseCardCode, cardShortLabel, renderCardHtml, renderCardBackHtml, preloadCardAssets } from '../cardsAssets.js';
import { renderTurnClockHtml, syncTurnClockElements } from './turnClock.js';
import { SoundFX } from '../sound.js';
import { hapticImpact, hapticNotification } from '../nativeBridge.js';

const BOT_LEVEL_LABELS = { easy: '萌新', normal: '老手', hard: '雀神' };

const RANK_VAL = {
  '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10,
  J: 11, Q: 12, K: 13, A: 14, '2': 15, BJ: 16, RJ: 17,
};
const VAL_NAME = {
  3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: '小王', 17: '大王',
};

function cardVal(code) {
  const base = baseCardCode(code);
  if (base === 'BJ') return 16;
  if (base === 'RJ') return 17;
  return RANK_VAL[base.slice(1)] || 0;
}

function isConsec(arr) {
  for (let i = 1; i < arr.length; i += 1) {
    if (arr[i] !== arr[i - 1] + 1) return false;
  }
  return true;
}

/**
 * 轻量级前端牌型识别（同时支持经典三人 54 张与四人两副牌 108 张，最终权威校验在服务端）。
 */
function previewPattern(cards, rules = {}, target = null, isDoubleDeck = false) {
  if (!cards || cards.length === 0) return null;
  const counts = new Map();
  for (const c of cards) {
    const v = cardVal(c);
    if (!v) return null;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const n = cards.length;
  const ranks = [...counts.keys()].sort((a, b) => a - b);
  const cands = [];
  const push = (type, mainRank, extra = {}) =>
    cands.push({
      type,
      mainRank,
      highRank: extra.highRank ?? mainRank,
      length: n,
      chainLen: extra.chainLen || 0,
      ...(extra.bombSize ? { bombSize: extra.bombSize } : {}),
    });

  if (isDoubleDeck) {
    const allowSingleWings = (rules.wingRule || 'pairs_only') === 'classic';
    if (n === 1) push('SINGLE', ranks[0]);
    else if (n === 2 && ranks.length === 1) push('PAIR', ranks[0]);
    else if (n === 3 && ranks.length === 1 && ranks[0] <= 15) push('TRIPLE', ranks[0]);
    else if (n === 4 && counts.get(16) === 2 && counts.get(17) === 2) push('ROCKET', 17, { bombSize: 4 });
    else if (n >= 4 && n <= 8 && ranks.length === 1 && ranks[0] <= 15) push('BOMB', ranks[0], { bombSize: n });

    if (n === 4 && allowSingleWings && ranks.length === 2) {
      const tr = ranks.find((r) => r <= 15 && counts.get(r) === 3);
      if (tr !== undefined) push('TRIPLE_SINGLE', tr);
    }
    if (n === 5 && ranks.length === 2) {
      const tr = ranks.find((r) => r <= 15 && counts.get(r) === 3);
      const pr = ranks.find((r) => counts.get(r) === 2);
      if (tr !== undefined && pr !== undefined) push('TRIPLE_PAIR', tr);
    }
    if (n >= 5 && n <= 12 && ranks.length === n && ranks[n - 1] <= 14 && isConsec(ranks)) {
      push('STRAIGHT', ranks[0], { highRank: ranks[n - 1], chainLen: n });
    }
    if (n >= 6 && n % 2 === 0) {
      const k = n / 2;
      if (k >= 3 && ranks.length === k && ranks[k - 1] <= 14 && isConsec(ranks) && ranks.every((r) => counts.get(r) === 2)) {
        push('PAIR_STRAIGHT', ranks[0], { highRank: ranks[k - 1], chainLen: k });
      }
    }
    if (n >= 6 && n % 3 === 0) {
      const k = n / 3;
      if (k >= 2 && ranks.length === k && ranks[k - 1] <= 14 && isConsec(ranks) && ranks.every((r) => counts.get(r) === 3)) {
        push('AIRPLANE', ranks[0], { highRank: ranks[k - 1], chainLen: k });
      }
    }
    if (allowSingleWings && n >= 8 && n % 4 === 0) {
      const k = n / 4;
      if (k >= 2) {
        const trs = ranks.filter((r) => r <= 14 && counts.get(r) >= 3);
        for (let i = 0; i <= trs.length - k; i += 1) {
          const sl = trs.slice(i, i + k);
          if (isConsec(sl)) push('AIRPLANE_SINGLES', sl[0], { highRank: sl[k - 1], chainLen: k });
        }
      }
    }
    if (n >= 10 && n % 5 === 0) {
      const k = n / 5;
      if (k >= 2) {
        const trs = ranks.filter((r) => r <= 14 && counts.get(r) >= 3);
        for (let i = 0; i <= trs.length - k; i += 1) {
          const sl = trs.slice(i, i + k);
          if (!isConsec(sl)) continue;
          const set = new Set(sl);
          let ok = true;
          let pairs = 0;
          for (const [r, cnt] of counts.entries()) {
            const rem = set.has(r) ? cnt - 3 : cnt;
            if (rem === 0) continue;
            if (rem % 2 !== 0) { ok = false; break; }
            pairs += rem / 2;
          }
          if (ok && pairs === k) push('AIRPLANE_PAIRS', sl[0], { highRank: sl[k - 1], chainLen: k });
        }
      }
    }
  } else {
    const allowFour = rules.allowFourWithTwo ?? 'both';
    if (n === 1) push('SINGLE', ranks[0]);
    else if (n === 2) {
      if (counts.has(16) && counts.has(17)) push('ROCKET', 17);
      else if (ranks.length === 1) push('PAIR', ranks[0]);
    } else if (n === 3 && ranks.length === 1) {
      push('TRIPLE', ranks[0]);
    } else if (n === 4) {
      if (ranks.length === 1) push('BOMB', ranks[0], { bombSize: 4 });
      else if (ranks.length === 2) {
        const tr = ranks.find((r) => counts.get(r) === 3);
        if (tr !== undefined) push('TRIPLE_SINGLE', tr);
      }
    } else if (n === 5 && ranks.length === 2) {
      const tr = ranks.find((r) => counts.get(r) === 3);
      const pr = ranks.find((r) => counts.get(r) === 2);
      if (tr !== undefined && pr !== undefined) push('TRIPLE_PAIR', tr);
    }

    if (n >= 5 && n <= 12 && ranks.length === n && ranks[n - 1] <= 14 && isConsec(ranks)) {
      push('STRAIGHT', ranks[0], { highRank: ranks[n - 1], chainLen: n });
    }
    if (n >= 6 && n % 2 === 0) {
      const k = n / 2;
      if (k >= 3 && ranks.length === k && ranks[k - 1] <= 14 && isConsec(ranks) && ranks.every((r) => counts.get(r) === 2)) {
        push('PAIR_STRAIGHT', ranks[0], { highRank: ranks[k - 1], chainLen: k });
      }
    }
    if (n === 6 && allowFour !== 'none') {
      const qr = ranks.find((r) => counts.get(r) === 4);
      if (qr !== undefined) push('FOUR_TWO_SINGLES', qr);
    }
    if (n === 8 && allowFour === 'both') {
      for (const q of ranks) {
        if (counts.get(q) !== 4) continue;
        let ok = true;
        let pairs = 0;
        for (const [r, cnt] of counts.entries()) {
          if (r === q) continue;
          if (cnt % 2 !== 0) { ok = false; break; }
          pairs += cnt / 2;
        }
        if (ok && pairs === 2) push('FOUR_TWO_PAIRS', q);
      }
    }
    if (n >= 6 && n % 3 === 0) {
      const k = n / 3;
      if (k >= 2 && ranks.length === k && ranks[k - 1] <= 14 && isConsec(ranks) && ranks.every((r) => counts.get(r) === 3)) {
        push('AIRPLANE', ranks[0], { highRank: ranks[k - 1], chainLen: k });
      }
    }
    if (n >= 8 && n % 4 === 0) {
      const k = n / 4;
      if (k >= 2) {
        const trs = ranks.filter((r) => r <= 14 && counts.get(r) >= 3);
        for (let i = 0; i <= trs.length - k; i += 1) {
          const sl = trs.slice(i, i + k);
          if (isConsec(sl)) push('AIRPLANE_SINGLES', sl[0], { highRank: sl[k - 1], chainLen: k });
        }
      }
    }
    if (n >= 10 && n % 5 === 0) {
      const k = n / 5;
      if (k >= 2) {
        const trs = ranks.filter((r) => r <= 14 && counts.get(r) >= 3);
        for (let i = 0; i <= trs.length - k; i += 1) {
          const sl = trs.slice(i, i + k);
          if (!isConsec(sl)) continue;
          const set = new Set(sl);
          let ok = true;
          let pairs = 0;
          for (const [r, cnt] of counts.entries()) {
            const rem = set.has(r) ? cnt - 3 : cnt;
            if (rem === 0) continue;
            if (rem % 2 !== 0) { ok = false; break; }
            pairs += rem / 2;
          }
          if (ok && pairs === k) push('AIRPLANE_PAIRS', sl[0], { highRank: sl[k - 1], chainLen: k });
        }
      }
    }
  }

  if (cands.length === 0) return { valid: false, beats: false, label: '牌型不合法' };

  const beats = (cand, tgt) => {
    if (!tgt) return true;
    if (cand.type === 'ROCKET') return true;
    if (tgt.type === 'ROCKET') return false;
    if (cand.type === 'BOMB') {
      if (tgt.type !== 'BOMB') return true;
      const ca = cand.bombSize || cand.length || 4;
      const cb = tgt.bombSize || tgt.length || 4;
      if (ca !== cb) return ca > cb;
      return cand.mainRank > tgt.mainRank;
    }
    if (tgt.type === 'BOMB') return false;
    return (
      cand.type === tgt.type &&
      cand.length === tgt.length &&
      (cand.chainLen || 0) === (tgt.chainLen || 0) &&
      cand.mainRank > tgt.mainRank
    );
  };

  const describe = (p) => {
    const m = VAL_NAME[p.mainRank] || p.mainRank;
    const h = VAL_NAME[p.highRank] || m;
    switch (p.type) {
      case 'SINGLE': return `单张 ${m}`;
      case 'PAIR': return `对 ${m}`;
      case 'TRIPLE': return `三张 ${m}`;
      case 'TRIPLE_SINGLE': return `三带一（${m}）`;
      case 'TRIPLE_PAIR': return `三带二（${m}）`;
      case 'STRAIGHT': return `顺子（${m}~${h}）`;
      case 'PAIR_STRAIGHT': return `连对（${m}~${h}）`;
      case 'AIRPLANE': return `飞机（${m}~${h}）`;
      case 'AIRPLANE_SINGLES': return `飞机带单（${m}~${h}）`;
      case 'AIRPLANE_PAIRS': return `飞机带对（${m}~${h}）`;
      case 'FOUR_TWO_SINGLES': return `四带二（${m}）`;
      case 'FOUR_TWO_PAIRS': return `四带两对（${m}）`;
      case 'BOMB': {
        const sz = p.bombSize || p.length || 4;
        const mult = isDoubleDeck ? (sz >= 8 ? 8 : sz >= 6 ? 4 : 2) : 2;
        return isDoubleDeck ? `💣 ${sz}张炸弹（${m}）×${mult}` : `💣 炸弹（${m}）×2`;
      }
      case 'ROCKET':
        return isDoubleDeck ? '🚀 天王炸（四王）！×8' : '🚀 王炸！×2';
      default:
        return p.type;
    }
  };

  const beating = target ? cands.find((c) => beats(c, target)) : cands[0];
  if (beating) {
    return {
      valid: true,
      beats: true,
      type: beating.type,
      isBomb: beating.type === 'BOMB' || beating.type === 'ROCKET',
      label: describe(beating),
    };
  }
  return {
    valid: true,
    beats: false,
    type: cands[0].type,
    isBomb: false,
    label: `${describe(cands[0])}（压不过上手）`,
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function computeHandOverlapPx(cardCount, { compact = false } = {}) {
  if (cardCount <= 1) return 0;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardW = compact
    ? Math.max(44, Math.min(68, vw * 0.056))
    : vh <= 560
      ? Math.max(48, Math.min(66, vw * 0.062))
      : Math.max(58, Math.min(88, vw * 0.068));
  const maxWidth = Math.max(260, vw - 44);
  const idealStep = Math.round(cardW * (compact ? 0.48 : 0.44));
  const fitStep = Math.floor((maxWidth - cardW) / Math.max(1, cardCount - 1));
  const step = Math.max(16, Math.min(idealStep, fitStep));
  return Math.round(step - cardW);
}

function computePlayedOverlapPx(cardCount) {
  if (cardCount <= 1) return 0;
  if (cardCount >= 10) return -34;
  if (cardCount >= 6) return -30;
  return -24;
}

class DouDizhuTableRenderer {
  constructor() {
    this.id = 'doudizhu';
    this.quickPhrases = [
      '快点啊，等到花儿都谢了！',
      '你的牌打得也太好了！',
      '不要走，决战到天亮！',
      '炸弹警告！',
      '合作愉快！',
      '地主别跑！',
      '这把稳了！',
      '哈哈哈哈！',
    ];
    this.selectedCards = new Set();
    this.allyPickRank = '2';
    this.hintIndex = 0;
    this.lastTurnKey = '';
    this.lastAnimatedPlayKey = new Map();
    this.lastBottomRevealedRound = 0;
    this._drag = null;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  reset() {
    this.selectedCards.clear();
    this.allyPickRank = '2';
    this.hintIndex = 0;
    this.lastTurnKey = '';
    this.lastAnimatedPlayKey.clear();
    this.lastBottomRevealedRound = 0;
    this._drag = null;
    this._lastTimerSec = null;
    this._lastTimerUrgent = false;
  }

  preloadAssets() {
    preloadCardAssets();
  }

  visualPosForSeat(seat, mySeat, seatCount = 3) {
    const n = seatCount || 3;
    if (n === 4) {
      const rel = (((seat - mySeat) % 4) + 4) % 4;
      return ['bottom', 'right', 'top', 'left'][rel] || 'bottom';
    }
    const rel = (((seat - mySeat) % 3) + 3) % 3;
    return ['bottom', 'right', 'left'][rel] || 'bottom';
  }

  getOpponentSeatEntries(room) {
    if (!room || !Array.isArray(room.seats)) return [];
    const mySeat = room.mySeat;
    const n = room.seats.length || 3;
    const pairs =
      n === 4
        ? [[1, '下家'], [2, '对家'], [3, '上家']]
        : [[1, '下家'], [2, '上家']];
    const entries = [];
    for (const [offset, posLabel] of pairs) {
      const sIdx = (mySeat + offset) % n;
      const seatObj = room.seats[sIdx];
      if (seatObj) {
        entries.push({ seat: sIdx, posLabel, nickname: seatObj.nickname });
      }
    }
    return entries;
  }

  onRoomState(prevRoom, nextRoom, ctx) {
    const g = nextRoom?.game;
    if (!g) return;
    const seatCount = g.playerCount || nextRoom.seats?.length || 3;
    const isDoubleDeck = Boolean(g.isDoubleDeck || g.variantId === 'doudizhu4');

    const roundChanged =
      !prevRoom?.game ||
      prevRoom.currentRound !== nextRoom.currentRound ||
      (prevRoom.status === 'finished' && nextRoom.status === 'playing');
    if (roundChanged) {
      this.selectedCards.clear();
      this.hintIndex = 0;
      this.lastAnimatedPlayKey.clear();
      this.lastBottomRevealedRound = 0;
      SoundFX.playShuffle();
    }

    const events = g.events || [];
    let maxTs = ctx.getLastEventTs();
    for (const ev of events) {
      if (ev.ts <= ctx.getLastEventTs()) continue;
      if (ev.ts > maxTs) maxTs = ev.ts;
      const seatName = nextRoom.seats[ev.seat]?.nickname || '';

      if (ev.type === 'DDZ_REDEAL') {
        this.selectedCards.clear();
        SoundFX.playShuffle();
        ctx.showCallout('无人叫地主，重新发牌！', 'peng', 1700);
        SoundFX.speak('无人叫地主，重新发牌', { priority: true });
      } else if (ev.type === 'DDZ_BID') {
        if (ev.bidMode === 'score') {
          if (ev.score > 0) {
            SoundFX.playCardBid(ev.score);
            SoundFX.speak(`${ev.score}分`, { priority: true });
          } else {
            SoundFX.playCardPass();
            SoundFX.speak('不叫', { priority: false });
          }
        } else if (ev.action === 'call') {
          SoundFX.playCardBid(2);
          ctx.showCallout(`${seatName} · 叫地主！`, 'peng', 1200);
          SoundFX.speak('叫地主', { priority: true });
        } else if (ev.action === 'rob') {
          SoundFX.playCardBid(3);
          ctx.showCallout(`🔥 ${seatName} · 抢地主 ×2！`, 'gang', 1300);
          SoundFX.speak('抢地主', { priority: true });
        } else if (ev.action === 'pass_rob') {
          SoundFX.playCardPass();
          SoundFX.speak('不抢', { priority: false });
        } else {
          SoundFX.playCardPass();
          SoundFX.speak('不叫', { priority: false });
        }
      } else if (ev.type === 'DDZ_LANDLORD') {
        SoundFX.playCardBid(3);
        const multLabel =
          ev.bidMode === 'score'
            ? `${ev.bidScore}分`
            : ev.robCount > 0
              ? `抢${ev.robCount}次 · ×${ev.multiplier || 2 ** ev.robCount}倍`
              : '地主定局';
        ctx.showCallout(`🎩 ${seatName} 成为地主（${multLabel}）！`, 'hu', 2000);
        SoundFX.speak(`${seatName}成为地主`, { priority: true });
        if (ev.seat === nextRoom.mySeat) hapticImpact('MEDIUM');
      } else if (ev.type === 'DDZ_ALLY_CALLED') {
        SoundFX.playCardBid(ev.solo ? 3 : 2);
        if (ev.solo) {
          ctx.showCallout(`🔥 ${seatName} 霸气独打 1v3！倍数 ×2！`, 'bomb', 2400);
          SoundFX.speak('地主霸气独打一打三', { priority: true });
          hapticImpact('HEAVY');
        } else {
          ctx.showCallout(`🤝 ${seatName} 喊队友：持有【${ev.cardLabel || ev.card}】者为暗盟友！`, 'peng', 2400);
          SoundFX.speak(`地主喊${ev.cardLabel || ''}找队友`, { priority: true });
        }
      } else if (ev.type === 'DDZ_ALLY_REVEALED') {
        SoundFX.playSkillCast();
        if (ev.isSolo) {
          ctx.showCallout(`🔥 真相大白！地主 ${seatName} 暗喊己牌 1v3 独打 ×2！`, 'bomb', 2600);
          SoundFX.speak('真相大白，地主竟是一打三独打', { priority: true });
        } else {
          ctx.showCallout(`🤝 身份揭晓！${seatName} 亮出 ${ev.cardLabel || ev.card}，竟是地主队友！`, 'spring', 2600);
          SoundFX.speak(`身份揭晓，${seatName}是地主队友`, { priority: true });
        }
        hapticImpact('HEAVY');
      } else if (ev.type === 'DDZ_DOUBLE') {
        if (ev.doubled) {
          SoundFX.playCardBid(3);
          ctx.showCallout(`🔥 ${seatName} 加倍！`, 'gang', 1500);
          SoundFX.speak('加倍', { priority: true });
        }
      } else if (ev.type === 'DDZ_PASS') {
        SoundFX.playCardPass();
        SoundFX.speak('不出', { priority: false });
      } else if (ev.type === 'DDZ_PLAY') {
        const pType = ev.pattern?.type;
        if (pType === 'ROCKET') {
          SoundFX.playCardRocket();
          const label = isDoubleDeck ? `🚀 ${seatName} · 天王炸（四王）！！` : `🚀 ${seatName} · 王炸！！`;
          ctx.showCallout(label, 'rocket', 2400);
          SoundFX.speak(isDoubleDeck ? '天王炸' : '王炸', { priority: true });
          hapticImpact('HEAVY');
        } else if (pType === 'BOMB') {
          SoundFX.playCardBomb();
          const sz = ev.pattern?.bombSize || ev.cards?.length || 4;
          const bLabel = isDoubleDeck && sz > 4
            ? `💣 ${seatName} · ${sz}张超级炸弹！！`
            : `💣 ${seatName} · 炸弹！！`;
          ctx.showCallout(bLabel, 'bomb', 2000);
          SoundFX.speak(isDoubleDeck && sz > 4 ? `${sz}张炸弹` : '炸弹', { priority: true });
          hapticImpact('HEAVY');
        } else {
          SoundFX.playCardPlay(ev.cards?.length || 1);
          if (['STRAIGHT', 'PAIR_STRAIGHT', 'AIRPLANE', 'AIRPLANE_SINGLES', 'AIRPLANE_PAIRS'].includes(pType)) {
            ctx.showCallout(`${seatName} · ${ev.pattern.name}！`, 'peng', 1200);
          }
          SoundFX.speak(ev.description || ev.pattern?.name || '出牌', { priority: false });
        }
        if (ev.remaining === 1) {
          SoundFX.speak('只剩一张牌了', { priority: false });
        } else if (ev.remaining === 2) {
          SoundFX.speak('只剩两张牌了', { priority: false });
        }
      } else if (ev.type === 'DDZ_SPRING') {
        SoundFX.playHu();
        const label = ev.springType === 'spring' ? '🌸 春天！倍数 ×2！' : '⚡ 反春天！倍数 ×2！';
        ctx.showCallout(label, 'spring', 2600);
        SoundFX.speak(ev.springType === 'spring' ? '春天' : '反春天', { priority: true });
      } else if (ev.type === 'DDZ_FINISH') {
        SoundFX.playHu();
        const label =
          ev.allySeat !== undefined
            ? ev.isSolo
              ? ev.landlordWon
                ? '🔥 独打地主大获全胜！'
                : '🌾 三农围剿成功！'
              : ev.landlordWon
                ? '🤝 地主阵营（2v2）获胜！'
                : '🌾 农民阵营（2v2）获胜！'
            : ev.landlordWon
              ? '🎩 地主大获全胜！'
              : '🌾 农民合作获胜！';
        if (!ev.springType) ctx.showCallout(label, 'hu', 2000);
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

    const turnKey = `${nextRoom.currentRound}:${g.phase}:${g.currentTurnSeat}:${g.lastPlay?.seat ?? 'lead'}:${g.lastPlay?.cards?.join('') || ''}`;
    if (turnKey !== this.lastTurnKey) {
      this.lastTurnKey = turnKey;
      this.hintIndex = 0;
      const mySeat = nextRoom.mySeat;
      if (
        (g.phase === 'BIDDING' && g.currentTurnSeat === mySeat) ||
        (g.phase === 'CALL_ALLY' && g.currentTurnSeat === mySeat) ||
        (g.phase === 'PLAYING' && g.currentTurnSeat === mySeat) ||
        (g.phase === 'DOUBLING' && g.players[mySeat]?.doubled === null)
      ) {
        SoundFX.playTurn();
        hapticImpact('MEDIUM');
      }
    }

    const myHand = new Set(g.players[nextRoom.mySeat]?.hand || []);
    for (const c of [...this.selectedCards]) {
      if (!myHand.has(c)) this.selectedCards.delete(c);
    }
  }

  _renderSeatPlate(seatObj, gp, isTurn, roundDelta, { isSelf = false, isDealer = false, allyRevealed = false, isSolo = false } = {}) {
    if (!seatObj) return '';
    const roleBadge =
      gp?.role === 'landlord'
        ? isSolo && allyRevealed
          ? '<span class="ddz-role-badge landlord">🔥 独打地主</span>'
          : '<span class="ddz-role-badge landlord">🎩 地主</span>'
        : gp?.role === 'ally'
          ? allyRevealed
            ? '<span class="ddz-role-badge ally">🤝 队友</span>'
            : '<span class="ddz-role-badge ally-secret">🤝 暗队友</span>'
          : gp?.role === 'farmer'
            ? '<span class="ddz-role-badge farmer">🌾 农民</span>'
            : gp?.role === 'unknown'
              ? '<span class="ddz-role-badge unknown">❓ 未知</span>'
              : isDealer
                ? '<span class="dealer-seal">庄</span>'
                : '';
    const doubleBadge = gp?.doubled ? '<span class="ddz-double-badge">加倍×2</span>' : '';
    const botTag = seatObj.isBot
      ? `<span class="badge seat-bot-tag" style="font-size:10px; padding:1px 5px;">${BOT_LEVEL_LABELS[seatObj.botLevel] || '人机'}</span>`
      : seatObj.trustee
        ? '<span class="badge badge-gold" style="font-size:10px; padding:1px 5px;">托管</span>'
        : !seatObj.online
          ? '<span class="badge badge-red" style="font-size:10px; padding:1px 5px;">离线</span>'
          : '';
    const warnBadge =
      !isSelf && gp && gp.handCount > 0 && gp.handCount <= 2
        ? `<span class="ddz-warn-pill">${gp.handCount === 1 ? '报单!' : '报双!'}</span>`
        : '';
    const deltaStr = roundDelta ? ` (${roundDelta > 0 ? '+' : ''}${roundDelta})` : '';
    const tags = `${roleBadge}${doubleBadge}${warnBadge}${botTag}`;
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

  _renderLastActionHtml(gp, seatIdx, roundNumber) {
    const la = gp?.lastAction;
    if (!la) return '';
    if (la.type === 'BID') {
      if (la.action === 'call') return '<span class="ddz-action-pill bid">叫地主</span>';
      if (la.action === 'rob') return '<span class="ddz-action-pill bid">🔥 抢地主 ×2</span>';
      if (la.action === 'pass_rob') return '<span class="ddz-action-pill pass">不抢</span>';
      if (la.action === 'pass_call') return '<span class="ddz-action-pill pass">不叫</span>';
      return la.score > 0
        ? `<span class="ddz-action-pill bid">叫 ${la.score} 分</span>`
        : '<span class="ddz-action-pill pass">不叫</span>';
    }
    if (la.type === 'DOUBLE') {
      return la.doubled
        ? '<span class="ddz-action-pill bid">🔥 加倍 ×2</span>'
        : '<span class="ddz-action-pill pass">不加倍</span>';
    }
    if (la.type === 'PASS') {
      return '<span class="ddz-action-pill pass">不出</span>';
    }
    if (la.type === 'PLAY' && Array.isArray(la.cards) && la.cards.length > 0) {
      const key = `${roundNumber}:${seatIdx}:${gp.playCount}:${la.cards.join(',')}`;
      const isFresh = this.lastAnimatedPlayKey.get(seatIdx) !== key;
      this.lastAnimatedPlayKey.set(seatIdx, key);
      const overlap = computePlayedOverlapPx(la.cards.length);
      return `
        <div class="ddz-played-fan ${isFresh ? 'animate-in' : ''}" style="--played-overlap:${overlap}px;">
          ${la.cards.map((c) => renderCardHtml(c, { size: 'played' })).join('')}
        </div>
        ${la.description ? `<span class="ddz-played-desc">${escapeHtml(la.description)}</span>` : ''}
      `;
    }
    return '';
  }

  render(room, ctx) {
    const root = document.getElementById('poker-table-layer');
    const g = room?.game;
    if (!root || !g) return;

    const seatCount = g.playerCount || room.seats?.length || 3;
    const isFour = seatCount === 4;
    const isDoubleDeck = Boolean(g.isDoubleDeck || g.variantId === 'doudizhu4');
    const isAllyMode = Boolean(g.allyMode || g.variantId === 'doudizhu4_ally');
    const mySeat = room.mySeat;
    const rightSeat = (mySeat + 1) % seatCount;
    const topSeat = isFour ? (mySeat + 2) % 4 : null;
    const leftSeat = (mySeat + seatCount - 1) % seatCount;

    const isTurnOf = (s) => {
      if (g.phase === 'BIDDING' || g.phase === 'CALL_ALLY' || g.phase === 'PLAYING') return g.currentTurnSeat === s;
      if (g.phase === 'DOUBLING') return g.players[s]?.doubled === null;
      return false;
    };

    if (!room.turnDeadlineAt || g.phase === 'FINISHED') {
      this._lastTimerSec = null;
      this._lastTimerUrgent = false;
    }

    const isTimerSeat = (s) => {
      if (!room.turnDeadlineAt || g.phase === 'FINISHED') return false;
      const seatObj = room.seats[s];
      if (!seatObj || seatObj.isBot || seatObj.trustee) return false;
      if (g.phase === 'DOUBLING') return g.players[s]?.doubled === null;
      if (g.phase === 'BIDDING' || g.phase === 'CALL_ALLY' || g.phase === 'PLAYING') {
        return g.currentTurnSeat === s;
      }
      return false;
    };

    const revealFresh = g.bottomRevealed && this.lastBottomRevealedRound !== room.currentRound;
    if (g.bottomRevealed) this.lastBottomRevealedRound = room.currentRound;
    const bottomCount = g.bottomCardCount || (isDoubleDeck ? 8 : isAllyMode ? 6 : 3);
    const bottomCardsHtml =
      g.bottomRevealed && Array.isArray(g.bottomCards)
        ? g.bottomCards
            .map((c) => renderCardHtml(c, { size: 'bottom', extraClass: revealFresh ? 'revealed' : '' }))
            .join('')
        : Array.from({ length: bottomCount }, () => renderCardBackHtml({ size: 'bottom' })).join('');

    let allyBoxHtml = '';
    if (isAllyMode && g.phase !== 'BIDDING') {
      if (g.phase === 'CALL_ALLY') {
        allyBoxHtml = '<div class="ddz-ally-box"><span class="ddz-bottom-label">🤝 喊队友中…</span></div>';
      } else if (g.isSolo && g.allyRevealed && !g.allyCard) {
        allyBoxHtml = '<div class="ddz-ally-box solo"><span class="ddz-bottom-label">🔥 1v3 霸气独打 ×2</span></div>';
      } else if (g.allyCard) {
        let statusLbl = '❓ 未现身';
        if (g.allyRevealed) {
          statusLbl = g.isSolo
            ? '🔥 地主暗独打 ×2'
            : `🤝 ${escapeHtml(room.seats[g.allySeat]?.nickname || '队友')}`;
        } else if (g.allySeat === mySeat && mySeat !== g.landlordSeat) {
          statusLbl = '✨ 你是暗队友';
        }
        allyBoxHtml = `
          <div class="ddz-ally-box ${g.allyRevealed ? (g.isSolo ? 'solo' : 'revealed') : ''}">
            <span class="ddz-bottom-label">盟友牌</span>
            ${renderCardHtml(g.allyCard, { size: 'bottom' })}
            <span class="ddz-ally-status">${statusLbl}</span>
          </div>
        `;
      }
    }

    const totalBombs = (g.bombCount || 0) + (g.rocketCount || 0);
    const bidText =
      g.bidMode === 'score'
        ? g.highestBid > 0
          ? `叫分 ${g.highestBid}`
          : '叫分中'
        : g.phase === 'BIDDING'
          ? g.subPhase === 'ROB_LANDLORD'
            ? `抢地主 ${g.robCount || 0} 次`
            : '庄家叫地主'
          : g.robCount > 0
            ? `抢地主 ×${g.robCount}`
            : '叫地主';

    let centerTitle = '';
    let centerSub = '';
    const turnName = room.seats[g.currentTurnSeat]?.nickname || '';
    const dealerName = room.seats[g.dealerSeat]?.nickname || '';
    if (g.phase === 'BIDDING') {
      if (g.bidMode === 'score') {
        centerTitle = g.currentTurnSeat === mySeat ? '轮到您叫分' : `等待 ${turnName} 叫分`;
        centerSub = g.highestBid > 0 ? `当前最高叫分：${g.highestBid} 分` : '选 1~3 分抢地主，3 分直接当选';
      } else if (g.subPhase === 'CALL_LANDLORD') {
        centerTitle = g.currentTurnSeat === mySeat ? '轮到您叫地主' : `等待 ${turnName} 叫地主`;
        centerSub = `庄家（${dealerName}）先喊，无人叫将自动重新发牌`;
      } else {
        const isCallerBack = g.currentTurnSeat === g.callerSeat;
        centerTitle =
          g.currentTurnSeat === mySeat
            ? isCallerBack
              ? '轮到您最终回抢地主'
              : '轮到您抢地主'
            : `等待 ${turnName} 抢地主`;
        centerSub = '每次抢地主，本局倍数翻倍 ×2';
      }
    } else if (g.phase === 'CALL_ALLY') {
      const landlordName = room.seats[g.landlordSeat]?.nickname || '地主';
      centerTitle = g.landlordSeat === mySeat ? '请喊一张牌找队友！' : `等待地主 ${landlordName} 喊队友`;
      centerSub = g.allowSoloCall
        ? '指定任意单牌（持有者即暗队友），也可选择 1v3 霸气独打 ×2'
        : '指定一张您手里没有的牌，持有该牌的玩家将暗中成为您的队友';
    } else if (g.phase === 'DOUBLING') {
      const done = g.players.filter((p) => p.doubled !== null).length;
      centerTitle = g.players[mySeat]?.doubled === null ? '请选择是否加倍' : `等待加倍确认 (${done}/${seatCount})`;
      centerSub = '加倍后本局该方结算翻倍 ×2';
    } else if (g.phase === 'PLAYING') {
      const isFreeLead = !g.lastPlay || g.lastPlay.seat === g.currentTurnSeat;
      centerTitle = g.currentTurnSeat === mySeat ? (isFreeLead ? '请自由出牌' : '轮到您压牌') : `等待 ${turnName} 出牌`;
      centerSub = g.lastPlay
        ? `上手（${room.seats[g.lastPlay.seat]?.nickname || ''}）：${g.lastPlay.description || ''}`
        : isDoubleDeck
          ? '两副牌领出，支持 4~8 张炸弹与四王天王炸'
          : '新一轮领出，可出任意合法牌型';
    } else {
      centerTitle = '本局已结束';
      centerSub = g.settlement?.landlordWon ? '地主获胜' : '农民获胜';
    }

    const renderOpp = (s, side) => {
      const gp = g.players[s];
      const warnCls = gp.handCount > 0 && gp.handCount <= 2 ? 'warn' : '';
      const plate = this._renderSeatPlate(room.seats[s], gp, isTurnOf(s), g.roundDeltas[s], {
        isDealer: g.dealerSeat === s,
        allyRevealed: Boolean(g.allyRevealed),
        isSolo: Boolean(g.isSolo),
      });
      return `
        <div class="ddz-opp-col ddz-opp-${side}">
          <div class="ddz-opp-head">
            ${plate}
            <div class="ddz-deck-counter ${warnCls}" title="剩余 ${gp.handCount} 张牌">
              ${renderCardBackHtml({ size: 'mini' })}
              <span class="ddz-deck-count-num">${gp.handCount}</span>
            </div>
            ${isTimerSeat(s) ? renderTurnClockHtml({ variant: 'opp', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent }) : ''}
          </div>
          <div class="ddz-play-slot">
            ${this._renderLastActionHtml(gp, s, room.currentRound)}
          </div>
        </div>
      `;
    };

    const topOppHtml = isFour && topSeat !== null ? renderOpp(topSeat, 'top') : '';

    const selfPlayer = g.players[mySeat];
    const myHand = selfPlayer.hand || [];
    const selectedArr = myHand.filter((c) => this.selectedCards.has(c));
    const isMyBid = g.phase === 'BIDDING' && g.currentTurnSeat === mySeat;
    const isMyCallAlly = g.phase === 'CALL_ALLY' && g.landlordSeat === mySeat;
    const isMyDouble = g.phase === 'DOUBLING' && selfPlayer.doubled === null;
    const isMyPlay = g.phase === 'PLAYING' && g.currentTurnSeat === mySeat;
    const isFreeLead = !g.lastPlay || g.lastPlay.seat === mySeat;
    const followTarget = !isFreeLead ? g.lastPlay.pattern : null;

    const selfClockHtml = isTimerSeat(mySeat)
      ? renderTurnClockHtml({ variant: 'self', sec: this._lastTimerSec, isUrgent: this._lastTimerUrgent })
      : '';

    let actionRowHtml = '';
    if (isMyCallAlly) {
      const myHandSet = new Set(myHand);
      const recs = g.allyRecommendations || [];
      const recBtns = recs
        .map((code) => {
          const isRed = code === 'RJ' || code[0] === 'H' || code[0] === 'D';
          return `<button type="button" class="ddz-ally-rec-btn ${isRed ? 'red' : 'black'}" data-ally-card="${code}">${escapeHtml(cardShortLabel(code))}</button>`;
        })
        .join('');

      const rankChoices = ['RJ', 'BJ', '2', 'A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3'];
      const selRank = rankChoices.includes(this.allyPickRank) ? this.allyPickRank : '2';
      const rankBtns = rankChoices
        .map((r) => {
          const lbl = r === 'RJ' ? '大王' : r === 'BJ' ? '小王' : r;
          return `<button type="button" class="hp-rank-btn ${selRank === r ? 'active' : ''}" data-ally-rank="${r}">${lbl}</button>`;
        })
        .join('');

      let suitConfirmHtml = '';
      if (selRank === 'RJ' || selRank === 'BJ') {
        const own = myHandSet.has(selRank);
        const disabled = own && !g.allowSoloCall;
        suitConfirmHtml = `
          <button type="button" class="btn btn-gold btn-sm ddz-ally-suit-btn ${selRank === 'RJ' ? 'red' : 'black'}" data-ally-card="${selRank}" ${disabled ? 'disabled' : ''}>
            喊 ${selRank === 'RJ' ? '大王' : '小王'}${own ? ' (己持·暗独打×2)' : ' 找队友'}
          </button>
        `;
      } else {
        const suits = [
          ['S', '♠', 'black'],
          ['H', '♥', 'red'],
          ['C', '♣', 'black'],
          ['D', '♦', 'red'],
        ];
        suitConfirmHtml = suits
          .map(([s, sym, cls]) => {
            const code = `${s}${selRank}`;
            const own = myHandSet.has(code);
            const disabled = own && !g.allowSoloCall;
            return `<button type="button" class="ddz-ally-suit-btn ${cls} ${own ? 'owned' : ''}" data-ally-card="${code}" ${disabled ? 'disabled' : ''}>
              ${sym}${selRank}${own ? '<sub>己持</sub>' : ''}
            </button>`;
          })
          .join('');
      }

      actionRowHtml = `
        <div class="ddz-ally-picker">
          <div class="ddz-ally-picker-row">
            ${selfClockHtml}
            <span class="ddz-ally-picker-lbl">💡 推荐喊牌：</span>
            <div class="ddz-ally-rec-list">${recBtns}</div>
            ${
              g.allowSoloCall
                ? '<button type="button" class="btn btn-sm ddz-ally-solo-btn" data-ally-solo="1">🔥 明牌独打 1v3 (×2)</button>'
                : ''
            }
          </div>
          <div class="ddz-ally-picker-row">
            <span class="ddz-ally-picker-lbl">自选点数：</span>
            <div class="hp-rank-pills">${rankBtns}</div>
          </div>
          <div class="ddz-ally-picker-row">
            <span class="ddz-ally-picker-lbl">点选花色确定：</span>
            <div class="ddz-ally-suit-list">${suitConfirmHtml}</div>
          </div>
        </div>
      `;
    } else if (isMyBid) {
      if (g.bidMode === 'score') {
        actionRowHtml = `
          <button type="button" class="btn ddz-btn" data-ddz-act="PASS_BID">不叫</button>
          ${selfClockHtml}
          ${[1, 2, 3]
            .map(
              (sc) => `<button type="button" class="btn ${sc === 3 ? 'btn-gold' : 'btn-primary'} ddz-btn" data-ddz-bid="${sc}" ${sc <= g.highestBid ? 'disabled' : ''}>${sc} 分</button>`
            )
            .join('')}
        `;
      } else if (g.subPhase === 'CALL_LANDLORD') {
        actionRowHtml = `
          <button type="button" class="btn ddz-btn" data-ddz-act="PASS_BID">不叫</button>
          ${selfClockHtml}
          <button type="button" class="btn btn-gold ddz-btn ddz-btn-play" data-ddz-act="CALL">🎩 叫地主</button>
        `;
      } else {
        actionRowHtml = `
          <button type="button" class="btn ddz-btn" data-ddz-act="PASS_BID">不抢</button>
          ${selfClockHtml}
          <button type="button" class="btn btn-gold ddz-btn ddz-btn-play" data-ddz-act="ROB">🔥 抢地主 ×2</button>
        `;
      }
    } else if (isMyDouble) {
      actionRowHtml = `
        <button type="button" class="btn ddz-btn" data-ddz-act="NO_DOUBLE">不加倍</button>
        ${selfClockHtml}
        <button type="button" class="btn btn-gold ddz-btn" data-ddz-act="DOUBLE">🔥 加倍 ×2</button>
      `;
    } else if (isMyPlay) {
      const selInfo = selectedArr.length > 0 ? previewPattern(selectedArr, g.rules, followTarget, isDoubleDeck) : null;
      const selPreviewHtml = selInfo
        ? `<span class="ddz-sel-preview ${selInfo.beats ? (selInfo.isBomb ? 'bomb' : 'valid') : 'invalid'}">已选 ${selectedArr.length} 张 · ${escapeHtml(selInfo.label)}</span>`
        : '';

      if (!isFreeLead && !g.canBeatLastPlay) {
        actionRowHtml = `
          <span class="ddz-sel-preview invalid">没有牌能大过上家</span>
          ${selfClockHtml}
          <button type="button" class="btn ddz-btn ddz-btn-cantbeat" data-ddz-act="PASS">要不起（不出）</button>
        `;
      } else {
        const canSubmitPlay = Boolean(selInfo && selInfo.beats);
        actionRowHtml = `
          ${selPreviewHtml}
          ${!isFreeLead ? '<button type="button" class="btn ddz-btn" data-ddz-act="PASS">不出</button>' : ''}
          ${selfClockHtml}
          <button type="button" class="btn btn-primary ddz-btn" data-ddz-act="HINT" ${(g.playHints || []).length === 0 ? 'disabled' : ''}>💡 提示</button>
          <button type="button" class="btn ddz-btn" data-ddz-act="CLEAR" ${selectedArr.length === 0 ? 'disabled' : ''}>重选</button>
          <button type="button" class="btn btn-gold ddz-btn ddz-btn-play" data-ddz-act="PLAY" ${canSubmitPlay ? '' : 'disabled'}>出牌</button>
        `;
      }
    }

    // 4人两副牌手牌超过 20 张时采用双排扇形展示，清晰不拥挤
    const useDualRow = isDoubleDeck && myHand.length > 20;
    const isSelfLandlord = selfPlayer.role === 'landlord';
    let handFanHtml;
    if (useDualRow) {
      const splitAt = Math.ceil(myHand.length / 2);
      const topRow = myHand.slice(0, splitAt);
      const botRow = myHand.slice(splitAt);
      const topOverlap = computeHandOverlapPx(topRow.length, { compact: true });
      const botOverlap = computeHandOverlapPx(botRow.length, { compact: true });
      handFanHtml = `
        <div id="ddz-hand-fan" class="ddz-hand-fan ddz-hand-fan-dual">
          <div class="ddz-hand-row" style="--ddz-hand-overlap:${topOverlap}px;">
            ${topRow
              .map((code) =>
                renderCardHtml(code, {
                  size: 'hand',
                  selected: this.selectedCards.has(code),
                  extraClass: 'pk-card-hand-compact',
                  attrs: `data-hand-card="${escapeHtml(code)}"`,
                })
              )
              .join('')}
          </div>
          <div class="ddz-hand-row ddz-hand-row-lower" style="--ddz-hand-overlap:${botOverlap}px;">
            ${botRow
              .map((code, idx) =>
                renderCardHtml(code, {
                  size: 'hand',
                  selected: this.selectedCards.has(code),
                  landlordBadge: isSelfLandlord && idx === botRow.length - 1,
                  extraClass: 'pk-card-hand-compact',
                  attrs: `data-hand-card="${escapeHtml(code)}"`,
                })
              )
              .join('')}
          </div>
        </div>
      `;
    } else {
      const handOverlap = computeHandOverlapPx(myHand.length);
      handFanHtml = `
        <div id="ddz-hand-fan" class="ddz-hand-fan" style="--ddz-hand-overlap:${handOverlap}px;">
          ${myHand
            .map((code, idx) =>
              renderCardHtml(code, {
                size: 'hand',
                selected: this.selectedCards.has(code),
                landlordBadge: isSelfLandlord && idx === myHand.length - 1,
                allyBadge: Boolean(g.allyCard && code === g.allyCard),
                attrs: `data-hand-card="${escapeHtml(code)}"`,
              })
            )
            .join('')}
        </div>
      `;
    }

    let turnHint = '等待其他玩家操作...';
    let turnHintCls = '';
    if (isMyCallAlly) {
      turnHint = '轮到您喊队友：点选推荐牌或自选花色点数（亦可霸气独打 1v3）';
      turnHintCls = 'active';
    } else if (isMyBid) {
      if (g.bidMode === 'score') {
        turnHint = '轮到您叫分：选择 1~3 分抢地主，或不叫';
      } else if (g.subPhase === 'CALL_LANDLORD') {
        turnHint = '轮到您叫地主：点击「叫地主」或「不叫」';
      } else {
        turnHint = '轮到您抢地主：点击「抢地主 ×2」或「不抢」';
      }
      turnHintCls = 'active';
    } else if (isMyDouble) {
      turnHint = '请选择是否加倍（加倍后该方得分与赔付 ×2）';
      turnHintCls = 'active';
    } else if (isMyPlay) {
      turnHint = !isFreeLead && !g.canBeatLastPlay
        ? '当前无牌可压过上手，点击「要不起」跳过'
        : '点击或滑动选牌，点击「出牌」打出（Enter 出牌 / H 提示 / Space 不出）';
      turnHintCls = 'active';
    }

    const selfPlate = this._renderSeatPlate(room.seats[mySeat], selfPlayer, isTurnOf(mySeat), g.roundDeltas[mySeat], {
      isSelf: true,
      isDealer: g.dealerSeat === mySeat,
      allyRevealed: Boolean(g.allyRevealed),
      isSolo: Boolean(g.isSolo),
    });

    root.innerHTML = `
      <div class="ddz-stage ${isFour ? 'ddz-stage-4p' : ''}">
        <div class="ddz-top-strip">
          <div class="ddz-bottom-box ${isDoubleDeck ? 'ddz-bottom-box-8' : isAllyMode ? 'ddz-bottom-box-6' : ''}">
            <span class="ddz-bottom-label">底牌${isFour ? `(${bottomCount})` : ''}</span>
            <div class="ddz-bottom-cards">${bottomCardsHtml}</div>
          </div>
          ${allyBoxHtml}
          <div class="ddz-stats-strip">
            <span class="ddz-stat-chip">${escapeHtml(bidText)}</span>
            <span class="ddz-stat-chip mult">⚡ 倍数 ×${g.multiplier || 1}</span>
            ${totalBombs > 0 ? `<span class="ddz-stat-chip bomb">💣 炸弹 ×${totalBombs}${g.bombMultiplier > 1 ? ` (×${g.bombMultiplier})` : ''}</span>` : ''}
          </div>
        </div>

        ${isFour ? `<div class="ddz-top-opp-row">${topOppHtml}</div>` : ''}

        <div class="ddz-arena">
          ${renderOpp(leftSeat, 'left')}
          <div class="ddz-center-panel">
            <div class="ddz-center-turn">${escapeHtml(centerTitle)}</div>
            <div class="ddz-center-sub">${escapeHtml(centerSub)}</div>
          </div>
          ${renderOpp(rightSeat, 'right')}
        </div>

        <div class="ddz-bottom-zone">
          <div class="ddz-self-played">
            ${this._renderLastActionHtml(selfPlayer, mySeat, room.currentRound)}
          </div>
          <div id="ddz-action-row" class="ddz-action-row">${actionRowHtml}</div>
          ${handFanHtml}
          <div class="ddz-self-meta">
            ${selfPlate}
            <span class="badge">余 ${myHand.length} 张</span>
            <span class="self-turn-hint ${turnHintCls}">${escapeHtml(turnHint)}</span>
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
    const actionRow = document.getElementById('ddz-action-row');
    if (actionRow) {
      actionRow.querySelectorAll('[data-ally-rank]').forEach((btn) => {
        btn.addEventListener('click', () => {
          SoundFX.playSelect();
          this.allyPickRank = btn.dataset.allyRank;
          this.render(ctx.getRoom(), ctx);
        });
      });

      actionRow.querySelectorAll('[data-ally-card]').forEach((btn) => {
        btn.addEventListener('click', () => {
          SoundFX.playClick();
          ctx.sendGameAction({ type: 'CALL_ALLY', card: btn.dataset.allyCard });
        });
      });

      actionRow.querySelectorAll('[data-ally-solo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          SoundFX.playClick();
          ctx.sendGameAction({ type: 'CALL_ALLY', solo: true });
        });
      });

      actionRow.querySelectorAll('[data-ddz-bid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          SoundFX.playClick();
          ctx.sendGameAction({ type: 'BID', score: Number(btn.dataset.ddzBid) });
        });
      });

      actionRow.querySelectorAll('[data-ddz-act]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.ddzAct;
          if (act === 'PASS_BID' || act === 'CALL' || act === 'ROB' || act === 'DOUBLE' || act === 'NO_DOUBLE' || act === 'PASS') {
            SoundFX.playClick();
            this.selectedCards.clear();
            ctx.sendGameAction({ type: act });
          } else if (act === 'CLEAR') {
            SoundFX.playSelect();
            this.selectedCards.clear();
            this.render(ctx.getRoom(), ctx);
          } else if (act === 'HINT') {
            this._applyNextHint(room, ctx);
          } else if (act === 'PLAY') {
            this._submitSelectedPlay(room, ctx);
          }
        });
      });
    }

    const fan = document.getElementById('ddz-hand-fan');
    if (!fan) return;

    const applyCardState = (cardEl, shouldSelect) => {
      const code = cardEl?.dataset?.handCard;
      if (!code) return false;
      const had = this.selectedCards.has(code);
      if (had === shouldSelect) return false;
      if (shouldSelect) this.selectedCards.add(code);
      else this.selectedCards.delete(code);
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
      applyCardState(cardEl, targetSelected);
      SoundFX.playSelect();
      hapticImpact('LIGHT');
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
      this._refreshActionBarPreview(ctx.getRoom(), ctx);
    };

    fan.addEventListener('pointerup', endDrag);
    fan.addEventListener('pointercancel', endDrag);
  }

  _refreshActionBarPreview(room, ctx) {
    const g = room?.game;
    if (!g) return;
    if (g.phase === 'PLAYING' && g.currentTurnSeat === room.mySeat) {
      this.render(room, ctx);
    }
  }

  _applyNextHint(room, ctx) {
    const hints = room?.game?.playHints || [];
    if (hints.length === 0) {
      SoundFX.playError();
      ctx.showToast('当前没有可推荐的出牌', true);
      return;
    }
    const hint = hints[this.hintIndex % hints.length];
    this.hintIndex = (this.hintIndex + 1) % hints.length;
    this.selectedCards = new Set(hint.cards);
    SoundFX.playSelect();
    this.render(room, ctx);
  }

  _submitSelectedPlay(room, ctx) {
    const g = room?.game;
    if (!g || g.phase !== 'PLAYING' || g.currentTurnSeat !== room.mySeat) return;
    const myHand = g.players[room.mySeat]?.hand || [];
    const cards = myHand.filter((c) => this.selectedCards.has(c));
    if (cards.length === 0) {
      SoundFX.playError();
      ctx.showToast('请先选择要打出的牌', true);
      return;
    }
    const isDoubleDeck = Boolean(g.isDoubleDeck || g.variantId === 'doudizhu4');
    const isFreeLead = !g.lastPlay || g.lastPlay.seat === room.mySeat;
    const preview = previewPattern(cards, g.rules, isFreeLead ? null : g.lastPlay.pattern, isDoubleDeck);
    if (!preview || !preview.beats) {
      SoundFX.playError();
      hapticNotification('ERROR');
      ctx.showToast(preview?.label || '所选牌型不合法', true);
      return;
    }
    this.selectedCards.clear();
    hapticImpact('LIGHT');
    ctx.sendGameAction({ type: 'PLAY', cards });
  }

  handleKeyDown(e, room, ctx) {
    const g = room?.game;
    if (!g) return false;
    if (g.phase !== 'PLAYING' || g.currentTurnSeat !== room.mySeat) return false;
    const isFreeLead = !g.lastPlay || g.lastPlay.seat === room.mySeat;
    const k = e.key.toLowerCase();

    if (e.key === 'Enter') {
      e.preventDefault();
      this._submitSelectedPlay(room, ctx);
      return true;
    }
    if (k === 'h') {
      e.preventDefault();
      this._applyNextHint(room, ctx);
      return true;
    }
    if (e.code === 'Space' && !isFreeLead) {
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
      if (settlement.endReason === 'ended_early') {
        subtitle = '提前结束';
      } else {
        const winnerLbl = settlement.allyMode
          ? settlement.isSolo
            ? settlement.landlordWon
              ? '🔥 独打地主胜（1v3）'
              : '🌾 三农围剿胜（1v3）'
            : settlement.landlordWon
              ? '🤝 地主阵营胜（2v2）'
              : '🌾 农民阵营胜（2v2）'
          : settlement.landlordWon
            ? '🎩 地主胜'
            : '🌾 农民胜';
        const springLbl =
          settlement.springType === 'spring'
            ? ' · 🌸 春天×2'
            : settlement.springType === 'anti_spring'
              ? ' · ⚡ 反春天×2'
              : '';
        subtitle = `${winnerLbl}${springLbl} · ×${settlement.publicMultiplier || 1}倍`;
      }
    }

    const bottomHtml = (settlement.bottomCards || [])
      .map((c) => renderCardHtml(c, { size: 'mini' }))
      .join('');
    const allyCardHtml = settlement.allyCard ? renderCardHtml(settlement.allyCard, { size: 'mini' }) : '';

    const notes = [];
    if (!isFinal && settlement.nextDealerSeat !== undefined) {
      notes.push(`🃏 下局庄家：${seatName(settlement.nextDealerSeat)}`);
    }
    for (const n of settlement.notes || []) {
      notes.push(escapeHtml(n).replace(/座位(\d+)/g, (_, idx) => seatName(Number(idx) - 1)));
    }

    const summaryBar = `
      <div class="ddz-settle-summary-bar">
        <div style="font-size:12px; line-height:1.6;">
          ${notes.map((n) => `<div>${n}</div>`).join('')}
        </div>
        ${
          allyCardHtml
            ? `<div style="display:flex; align-items:center; gap:6px;">
                 <span style="font-size:12px; color:#93c5fd; font-weight:700;">盟友牌：</span>
                 ${allyCardHtml}
               </div>`
            : ''
        }
        ${
          bottomHtml
            ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                 <span style="font-size:12px; color:var(--gold-soft); font-weight:700;">底牌：</span>
                 <div style="display:flex; gap:3px; flex-wrap:wrap;">${bottomHtml}</div>
               </div>`
            : ''
        }
      </div>
    `;

    const rowsHtml = (settlement.players || [])
      .map((p) => {
        const seatObj = room.seats[p.seat];
        const deltaClass = p.delta > 0 ? 'score-pos' : p.delta < 0 ? 'score-neg' : '';
        const deltaText = p.delta > 0 ? `+${p.delta}` : String(p.delta);
        const roleTag =
          p.role === 'landlord'
            ? settlement.isSolo
              ? '<span class="ddz-role-badge landlord">🔥 独打地主</span>'
              : '<span class="ddz-role-badge landlord">🎩 地主</span>'
            : p.role === 'ally'
              ? '<span class="ddz-role-badge ally">🤝 队友</span>'
              : p.role === 'farmer'
                ? '<span class="ddz-role-badge farmer">🌾 农民</span>'
                : '';
        const doubleTag = p.doubled ? '<span class="ddz-double-badge">加倍×2</span>' : '';
        const winTag = p.hasWon ? '<span class="badge badge-gold">胜</span>' : '<span class="badge">负</span>';
        const multTag =
          p.role === 'farmer' && settlement.farmerMultipliers?.[p.seat]
            ? `<span class="badge">×${settlement.farmerMultipliers[p.seat]}倍</span>`
            : '';

        const handHtml =
          p.hand && p.hand.length > 0
            ? `<div class="ddz-settle-cards">${p.hand.map((c) => renderCardHtml(c, { size: 'mini' })).join('')}</div>`
            : '<span style="font-size:12px; color:#88f0c7; font-weight:700;">✨ 手牌已出完</span>';

        return `
          <div class="settle-player-row">
            <div class="settle-row-top">
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong>${seatName(p.seat)}</strong>
                ${roleTag}${doubleTag}${multTag}${winTag}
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

export const doudizhuRenderer = new DouDizhuTableRenderer();
