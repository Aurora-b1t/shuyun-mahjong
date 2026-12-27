import {
  CARD_DECKS,
  RANK_ORDER_ACE_HIGH,
  createCardDeck,
  shuffleCards,
  sortCards,
} from '../../cards.js';
import {
  compareEvaluated,
  describeHoleCards,
  evaluateBestHand,
  evaluateHoleOrBestHand,
} from './evaluator.js';

export const DEFAULT_TEXASHOLDEM_RULES = Object.freeze({
  seatCount: 6, // 2 | 4 | 6
  smallBlind: 5, // 大盲自动为 2 × 小盲
  buyInBB: 100, // 每手标准带入（大盲倍数）
  ante: false, // 是否开启前注（等于小盲）
  totalRounds: 8,
  turnTimeoutSec: 30,
});

const STREET_LABELS = Object.freeze({
  PREFLOP: '翻牌前',
  FLOP: '翻牌圈',
  TURN: '转牌圈',
  RIVER: '河牌圈',
  FINISHED: '摊牌结算',
});

/**
 * 无限注德州扑克（No-Limit Texas Hold'em）单局状态机。
 *
 * 严格遵循标准扑克规则：
 *   - 支持 2 人单挑（BTN=SB，翻前BTN先动，翻后BB先动）及 3~6 人桌（BTN/SB/BB/UTG）；
 *   - 完整四条街：PREFLOP -> FLOP(3) -> TURN(1) -> RIVER(1) -> FINISHED；
 *   - 精确最小加注额追踪与「短码不完整加注不重开再加注权」规则；
 *   - 全员 All-in 时自动连续发完剩余公共牌并进入摊牌；
 *   - 精确主池 + 边池拆分、平分底池、奇数筹码由庄家左手边顺时针分配，严格零和结算。
 */
export class TexasHoldemRound {
  static variantId = 'texasholdem';

  constructor(options = {}) {
    this.variantId = TexasHoldemRound.variantId;
    this.category = 'poker';
    this.tableLayout = 'texasholdem';
    this.rules = { ...DEFAULT_TEXASHOLDEM_RULES, ...(options.rules || {}) };

    const rawCount = Number(this.rules.seatCount) || 6;
    this.playerCount = Math.min(6, Math.max(2, Math.floor(rawCount)));
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % this.playerCount + this.playerCount) % this.playerCount;
    this.roundNumber = Number(options.roundNumber) || 1;
    this.nextDealerSeat = (this.dealerSeat + 1) % this.playerCount;

    this.smallBlind = Math.max(1, Math.floor(Number(this.rules.smallBlind) || 5));
    this.bigBlind = this.smallBlind * 2;
    this.anteAmount = this.rules.ante ? this.smallBlind : 0;
    this.startingStack = Math.max(this.bigBlind * 10, Math.floor((Number(this.rules.buyInBB) || 100) * this.bigBlind));

    this.deck =
      Array.isArray(options.deck) && options.deck.length === 52
        ? [...options.deck]
        : shuffleCards(createCardDeck(CARD_DECKS.STANDARD_52));
    this.deckCursor = 0;

    this.events = [];
    this.actionHistory = [];
    this.roundDeltas = Array(this.playerCount).fill(0);
    this.endReason = null;
    this.settlement = null;

    this.communityCards = [];
    this.phase = 'PREFLOP';
    this.subPhase = 'BETTING';

    // 确定盲注座位（2 人单挑 BTN=SB；3~6 人 BTN+1=SB, BTN+2=BB）
    this.sbSeat = this.playerCount === 2 ? this.dealerSeat : (this.dealerSeat + 1) % this.playerCount;
    this.bbSeat = this.playerCount === 2 ? (this.dealerSeat + 1) % 2 : (this.dealerSeat + 2) % this.playerCount;

    this.players = Array.from({ length: this.playerCount }, (_, seat) => {
      const hole = sortCards([this._draw(), this._draw()], {
        rankOrder: RANK_ORDER_ACE_HIGH,
        descending: true,
      });
      const roles = [];
      if (seat === this.dealerSeat) roles.push('BTN');
      if (seat === this.sbSeat) roles.push('SB');
      if (seat === this.bbSeat) roles.push('BB');
      return {
        seat,
        hand: hole,
        roles,
        startStack: this.startingStack,
        stack: this.startingStack,
        streetBet: 0,
        totalContribution: 0,
        folded: false,
        allIn: false,
        lastAction: null,
        lastActedRaiseSeq: -1,
        shownAtShowdown: false,
        evaluated: null,
        wonAmount: 0,
        hasWon: false,
      };
    });

    this.currentBet = 0;
    this.lastRaiseSize = this.bigBlind;
    this.fullRaiseSeq = 0;
    this.actedSeats = new Set();
    this.currentTurnSeat = null;

    this._postBlinds();
  }

  _draw() {
    const card = this.deck[this.deckCursor];
    this.deckCursor += 1;
    return card;
  }

  get remainingWall() {
    return Math.max(0, this.deck.length - this.deckCursor);
  }

  get totalPot() {
    return this.players.reduce((sum, p) => sum + p.totalContribution, 0);
  }

  _addEvent(ev) {
    this.events.push({ ...ev, ts: Date.now() });
    if (this.events.length > 80) this.events.shift();
  }

  _recordAction(entry) {
    this.actionHistory.push({ ...entry });
    if (this.actionHistory.length > 200) this.actionHistory.shift();
  }

  _commitChips(player, amount, { countsTowardStreetBet = true } = {}) {
    const actual = Math.min(player.stack, Math.max(0, Math.floor(amount)));
    player.stack -= actual;
    player.totalContribution += actual;
    if (countsTowardStreetBet) {
      player.streetBet += actual;
    }
    if (player.stack === 0) {
      player.allIn = true;
    }
    return actual;
  }

  _postBlinds() {
    // 前注（不计入本街跟注基准）
    if (this.anteAmount > 0) {
      for (const p of this.players) {
        this._commitChips(p, this.anteAmount, { countsTowardStreetBet: false });
      }
      this._recordAction({ type: 'ANTE', street: 'PREFLOP', amount: this.anteAmount });
    }

    const sbPlayer = this.players[this.sbSeat];
    const bbPlayer = this.players[this.bbSeat];
    const sbPosted = this._commitChips(sbPlayer, this.smallBlind, { countsTowardStreetBet: true });
    const bbPosted = this._commitChips(bbPlayer, this.bigBlind, { countsTowardStreetBet: true });

    sbPlayer.lastAction = { type: 'POST_SB', amount: sbPosted };
    bbPlayer.lastAction = { type: 'POST_BB', amount: bbPosted };
    this._recordAction({
      type: 'ACTION',
      street: 'PREFLOP',
      seat: this.sbSeat,
      action: 'POST_SB',
      amount: sbPosted,
      streetBet: sbPlayer.streetBet,
    });
    this._recordAction({
      type: 'ACTION',
      street: 'PREFLOP',
      seat: this.bbSeat,
      action: 'POST_BB',
      amount: bbPosted,
      streetBet: bbPlayer.streetBet,
    });

    this.currentBet = Math.max(sbPosted, bbPosted);
    this.lastRaiseSize = this.bigBlind;
    this.fullRaiseSeq = 0;
    this.actedSeats.clear();

    this._addEvent({
      type: 'TH_ROUND_START',
      seat: this.dealerSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.anteAmount,
    });

    // 翻牌前首位行动者：2 人桌为 BTN/SB，3~6 人桌为 BB 下一位 (UTG)
    const firstStart = this.playerCount === 2 ? this.sbSeat : (this.bbSeat + 1) % this.playerCount;
    const firstSeat = this._findNextActionableSeat(firstStart, { inclusive: true });
    if (firstSeat === null) {
      this._runoutAndShowdown();
    } else {
      this.currentTurnSeat = firstSeat;
    }
  }

  _findNextActionableSeat(startSeat, { inclusive = false } = {}) {
    const offsetStart = inclusive ? 0 : 1;
    for (let i = offsetStart; i < this.playerCount + offsetStart; i += 1) {
      const s = (startSeat + i) % this.playerCount;
      const p = this.players[s];
      if (!p.folded && !p.allIn) return s;
    }
    return null;
  }

  _canSeatRaise(seat) {
    const p = this.players[seat];
    if (!p || p.folded || p.allIn) return false;
    const toCall = Math.max(0, this.currentBet - p.streetBet);
    if (p.stack <= toCall) return false;
    // 若先前遇到短码不完整全下加注，已经在本级全加注行动过的玩家不能再加注
    if (p.lastActedRaiseSeq === this.fullRaiseSeq && this.actedSeats.has(seat) === false && this.currentBet > 0) {
      // 检查是否确实在本轮已经对当前 fullRaiseSeq 表过态
      return false;
    }
    return true;
  }

  getBettingContextForSeat(seat) {
    const p = this.players[seat];
    if (!p || this.phase === 'FINISHED' || seat !== this.currentTurnSeat) return null;
    const toCall = Math.max(0, this.currentBet - p.streetBet);
    const maxRaiseTo = p.streetBet + p.stack;
    const canRaise = this._canSeatRaise(seat);
    const minRaiseTo = canRaise
      ? Math.min(maxRaiseTo, this.currentBet === 0 ? this.bigBlind : this.currentBet + this.lastRaiseSize)
      : maxRaiseTo;
    const callAmount = Math.min(p.stack, toCall);
    return {
      toCall,
      callAmount,
      canCheck: toCall === 0,
      canCall: toCall > 0 && p.stack > 0,
      canRaise,
      minRaiseTo,
      maxRaiseTo,
      pot: this.totalPot,
      bigBlind: this.bigBlind,
      currentBet: this.currentBet,
      stack: p.stack,
      streetBet: p.streetBet,
    };
  }

  getValidActionsForSeat(seat) {
    const ctx = this.getBettingContextForSeat(seat);
    if (!ctx) return [];
    const acts = [{ type: 'FOLD' }];
    if (ctx.canCheck) {
      acts.push({ type: 'CHECK' });
    } else if (ctx.canCall) {
      acts.push({ type: 'CALL', amount: ctx.callAmount, isAllIn: ctx.callAmount === ctx.stack });
    }
    if (ctx.canRaise) {
      acts.push({ type: 'RAISE', min: ctx.minRaiseTo, max: ctx.maxRaiseTo });
      acts.push({ type: 'ALL_IN', amount: ctx.maxRaiseTo });
    }
    return acts;
  }

  getPendingSeats() {
    if (this.phase === 'FINISHED' || this.currentTurnSeat === null) return [];
    return [this.currentTurnSeat];
  }

  /** 实时计算主池与各边池（仅在存在全下玩家形成封顶时拆分边池） */
  computePots() {
    const maxContrib = Math.max(0, ...this.players.map((p) => p.totalContribution));
    if (maxContrib === 0) return [];

    const allInLevels = this.players
      .filter((p) => !p.folded && p.allIn && p.totalContribution > 0)
      .map((p) => p.totalContribution);
    const levels = [...new Set([...allInLevels, maxContrib])].filter((v) => v > 0).sort((a, b) => a - b);

    const rawPots = [];
    let prev = 0;
    for (const level of levels) {
      let amount = 0;
      for (const p of this.players) {
        amount += Math.max(0, Math.min(p.totalContribution, level) - prev);
      }
      const eligibleSeats = this.players
        .filter((p) => !p.folded && (p.totalContribution >= level || (!p.allIn && allInLevels.length === 0)))
        .map((p) => p.seat);
      if (amount > 0) {
        rawPots.push({ amount, eligibleSeats });
      }
      prev = level;
    }

    const merged = [];
    for (const pot of rawPots) {
      if (pot.eligibleSeats.length === 0) {
        if (merged.length > 0) {
          merged[merged.length - 1].amount += pot.amount;
        } else {
          // 极端兜底：归入所有未弃牌玩家
          const alive = this.players.filter((p) => !p.folded).map((p) => p.seat);
          merged.push({ amount: pot.amount, eligibleSeats: alive });
        }
        continue;
      }
      const last = merged[merged.length - 1];
      if (
        last &&
        last.eligibleSeats.length === pot.eligibleSeats.length &&
        last.eligibleSeats.every((s, idx) => s === pot.eligibleSeats[idx])
      ) {
        last.amount += pot.amount;
      } else {
        merged.push({ amount: pot.amount, eligibleSeats: [...pot.eligibleSeats] });
      }
    }

    return merged.map((pot, idx) => ({
      name: idx === 0 ? '主池' : `边池${idx}`,
      amount: pot.amount,
      eligibleSeats: pot.eligibleSeats,
    }));
  }

  performAction(seat, action) {
    if (this.phase === 'FINISHED') {
      return { ok: false, error: '本局已结束' };
    }
    if (!action || typeof action !== 'object') {
      return { ok: false, error: '无效操作' };
    }
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.playerCount) {
      return { ok: false, error: '无效座位' };
    }
    if (seat !== this.currentTurnSeat) {
      return { ok: false, error: '还没轮到您行动' };
    }

    const p = this.players[seat];
    const ctx = this.getBettingContextForSeat(seat);
    const type = action.type;

    if (type === 'FOLD') {
      p.folded = true;
      p.lastAction = { type: 'FOLD' };
      this.actedSeats.add(seat);
      this._addEvent({ type: 'TH_ACTION', seat, action: 'FOLD', street: this.phase });
      this._recordAction({ type: 'ACTION', street: this.phase, seat, action: 'FOLD' });
      this._advanceAfterAction(seat);
      return { ok: true };
    }

    if (type === 'CHECK') {
      if (!ctx.canCheck) {
        return { ok: false, error: `当前需跟注 ${ctx.toCall}，不能过牌` };
      }
      p.lastAction = { type: 'CHECK' };
      p.lastActedRaiseSeq = this.fullRaiseSeq;
      this.actedSeats.add(seat);
      this._addEvent({ type: 'TH_ACTION', seat, action: 'CHECK', street: this.phase });
      this._recordAction({ type: 'ACTION', street: this.phase, seat, action: 'CHECK' });
      this._advanceAfterAction(seat);
      return { ok: true };
    }

    if (type === 'CALL') {
      if (ctx.canCheck) {
        // 兼容将 0 跟注视作过牌
        p.lastAction = { type: 'CHECK' };
        p.lastActedRaiseSeq = this.fullRaiseSeq;
        this.actedSeats.add(seat);
        this._addEvent({ type: 'TH_ACTION', seat, action: 'CHECK', street: this.phase });
        this._recordAction({ type: 'ACTION', street: this.phase, seat, action: 'CHECK' });
        this._advanceAfterAction(seat);
        return { ok: true };
      }
      const paid = this._commitChips(p, ctx.toCall);
      const callAct = p.allIn ? 'ALL_IN' : 'CALL';
      p.lastAction = { type: callAct, amount: paid, streetBet: p.streetBet };
      p.lastActedRaiseSeq = this.fullRaiseSeq;
      this.actedSeats.add(seat);
      this._addEvent({
        type: 'TH_ACTION',
        seat,
        action: callAct,
        amount: paid,
        streetBet: p.streetBet,
        street: this.phase,
      });
      this._recordAction({
        type: 'ACTION',
        street: this.phase,
        seat,
        action: callAct,
        amount: paid,
        streetBet: p.streetBet,
      });
      this._advanceAfterAction(seat);
      return { ok: true };
    }

    if (type === 'RAISE' || type === 'ALL_IN') {
      if (type === 'ALL_IN' && !ctx.canRaise) {
        // 筹码不足跟注额或禁止再加注时，若仅够跟注则当作全下跟注
        if (p.stack <= ctx.toCall && ctx.toCall > 0) {
          const paid = this._commitChips(p, p.stack);
          p.lastAction = { type: 'ALL_IN', amount: paid, streetBet: p.streetBet };
          p.lastActedRaiseSeq = this.fullRaiseSeq;
          this.actedSeats.add(seat);
          this._addEvent({
            type: 'TH_ACTION',
            seat,
            action: 'ALL_IN',
            amount: paid,
            streetBet: p.streetBet,
            street: this.phase,
          });
          this._recordAction({
            type: 'ACTION',
            street: this.phase,
            seat,
            action: 'ALL_IN',
            amount: paid,
            streetBet: p.streetBet,
          });
          this._advanceAfterAction(seat);
          return { ok: true };
        }
        return { ok: false, error: '当前不可再加注，仅可跟注或弃牌' };
      }

      if (!ctx.canRaise) {
        return { ok: false, error: '当前不可加注' };
      }

      const targetStreetBet =
        type === 'ALL_IN' ? ctx.maxRaiseTo : Math.floor(Number(action.amount));
      if (!Number.isFinite(targetStreetBet) || targetStreetBet <= this.currentBet) {
        return { ok: false, error: `加注额必须大于当前下注 ${this.currentBet}` };
      }
      if (targetStreetBet > ctx.maxRaiseTo) {
        return { ok: false, error: `筹码不足，最大可加注至 ${ctx.maxRaiseTo}` };
      }
      if (targetStreetBet < ctx.minRaiseTo && targetStreetBet < ctx.maxRaiseTo) {
        return { ok: false, error: `最小加注至 ${ctx.minRaiseTo}` };
      }

      const deltaNeeded = targetStreetBet - p.streetBet;
      const isOpeningBet = this.currentBet === 0;
      const raiseIncrement = targetStreetBet - this.currentBet;
      const isFullRaise = isOpeningBet
        ? targetStreetBet >= this.bigBlind
        : raiseIncrement >= this.lastRaiseSize;

      const paid = this._commitChips(p, deltaNeeded);
      this.currentBet = p.streetBet;

      if (isFullRaise) {
        this.fullRaiseSeq += 1;
        this.lastRaiseSize = Math.max(this.bigBlind, raiseIncrement);
        this.actedSeats.clear();
      } else {
        // 短码不完整全下加注：允许其余玩家跟注/弃牌，但不重开已表态者的加注权
        for (const other of this.players) {
          if (other.seat !== seat && !other.folded && !other.allIn) {
            this.actedSeats.delete(other.seat);
          }
        }
      }

      p.lastActedRaiseSeq = this.fullRaiseSeq;
      this.actedSeats.add(seat);

      const actLabel = p.allIn ? 'ALL_IN' : isOpeningBet ? 'BET' : 'RAISE';
      p.lastAction = { type: actLabel, amount: paid, streetBet: p.streetBet };
      this._addEvent({
        type: 'TH_ACTION',
        seat,
        action: actLabel,
        amount: paid,
        streetBet: p.streetBet,
        street: this.phase,
      });
      this._recordAction({
        type: 'ACTION',
        street: this.phase,
        seat,
        action: actLabel,
        amount: paid,
        streetBet: p.streetBet,
      });

      this._advanceAfterAction(seat);
      return { ok: true };
    }

    return { ok: false, error: '不支持的操作类型' };
  }

  _advanceAfterAction(lastSeat) {
    const alive = this.players.filter((p) => !p.folded);
    if (alive.length === 1) {
      this._finishByFold(alive[0].seat);
      return;
    }

    const activeBettors = alive.filter((p) => !p.allIn);
    const streetComplete = activeBettors.every(
      (p) => p.streetBet === this.currentBet && this.actedSeats.has(p.seat)
    );

    if (!streetComplete) {
      // 寻找下一位仍需行动的玩家
      for (let i = 1; i <= this.playerCount; i += 1) {
        const s = (lastSeat + i) % this.playerCount;
        const p = this.players[s];
        if (!p.folded && !p.allIn && (p.streetBet < this.currentBet || !this.actedSeats.has(s))) {
          this.currentTurnSeat = s;
          return;
        }
      }
    }

    // 本街下注结束
    if (activeBettors.length <= 1) {
      // 剩余可下注人数 <= 1（全员全下或只剩 1 人有码且已平注） -> 自动跑马发完公共牌摊牌
      this._runoutAndShowdown();
      return;
    }

    if (this.phase === 'PREFLOP') {
      this._startStreet('FLOP', 3);
    } else if (this.phase === 'FLOP') {
      this._startStreet('TURN', 1);
    } else if (this.phase === 'TURN') {
      this._startStreet('RIVER', 1);
    } else {
      this._finishByShowdown();
    }
  }

  _startStreet(street, dealCount) {
    this.phase = street;
    this.subPhase = 'BETTING';

    // 烧牌 1 张（还原实体德州流程）+ 发公共牌
    if (this.remainingWall > dealCount) {
      this._draw();
    }
    const dealt = [];
    for (let i = 0; i < dealCount; i += 1) {
      dealt.push(this._draw());
    }
    this.communityCards.push(...dealt);

    this.currentBet = 0;
    this.lastRaiseSize = this.bigBlind;
    this.fullRaiseSeq = 0;
    this.actedSeats.clear();

    for (const p of this.players) {
      p.streetBet = 0;
      p.lastActedRaiseSeq = -1;
      if (!p.folded && !p.allIn) {
        p.lastAction = null;
      }
    }

    this._addEvent({
      type: 'TH_STREET',
      street,
      cards: dealt,
      communityCards: [...this.communityCards],
    });
    this._recordAction({
      type: 'STREET',
      street,
      cards: [...dealt],
      isRunout: false,
    });

    // 翻后行动顺序：2 人桌 BB 先动，3~6 人桌庄家左手边第一位未弃牌非全下玩家先动
    const startSearch = this.playerCount === 2 ? this.bbSeat : (this.dealerSeat + 1) % this.playerCount;
    const first = this._findNextActionableSeat(startSearch, { inclusive: true });
    if (first === null) {
      this._runoutAndShowdown();
    } else {
      this.currentTurnSeat = first;
    }
  }

  _runoutAndShowdown() {
    while (this.communityCards.length < 5) {
      const nextStreet =
        this.communityCards.length === 0 ? 'FLOP' : this.communityCards.length === 3 ? 'TURN' : 'RIVER';
      const cnt = nextStreet === 'FLOP' ? 3 : 1;
      if (this.remainingWall > cnt) this._draw();
      const dealt = [];
      for (let i = 0; i < cnt; i += 1) dealt.push(this._draw());
      this.communityCards.push(...dealt);
      this._addEvent({
        type: 'TH_STREET',
        street: nextStreet,
        cards: dealt,
        communityCards: [...this.communityCards],
        isRunout: true,
      });
      this._recordAction({
        type: 'STREET',
        street: nextStreet,
        cards: [...dealt],
        isRunout: true,
      });
    }
    this._finishByShowdown();
  }

  _finishByFold(winnerSeat) {
    const potTotal = this.totalPot;
    const winner = this.players[winnerSeat];
    winner.stack += potTotal;
    winner.wonAmount = potTotal;
    winner.hasWon = true;
    winner.shownAtShowdown = true;
    winner.evaluated = evaluateHoleOrBestHand(winner.hand, this.communityCards);
    const winningHandDesc = winner.evaluated?.description || '';

    const deltas = this.players.map((p) => p.stack - p.startStack);
    this.roundDeltas = deltas;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.currentTurnSeat = null;
    this.endReason = 'all_fold';

    const potBreakdown = [
      {
        name: '底池',
        amount: potTotal,
        eligibleSeats: [winnerSeat],
        winnerSeats: [winnerSeat],
        winningHand: winningHandDesc ? `${winningHandDesc}（其余玩家弃牌）` : '其余玩家全部弃牌',
        bestFive: winner.evaluated?.bestFive || [],
      },
    ];

    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason: this.endReason,
      winnerSeats: [winnerSeat],
      communityCards: [...this.communityCards],
      totalPot: potTotal,
      pots: potBreakdown,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      deltas: [...deltas],
      nextDealerSeat: this.nextDealerSeat,
      notes: [
        `座位${winnerSeat + 1} 收下底池 ${potTotal}（其余玩家全部弃牌${winningHandDesc ? ` · 亮牌：${winningHandDesc}` : ''}）`,
      ],
      players: this.players.map((p) => {
        const isWinner = p.seat === winnerSeat;
        return {
          seat: p.seat,
          roles: [...p.roles],
          folded: p.folded,
          allIn: p.allIn,
          shownAtShowdown: isWinner,
          hand: isWinner ? [...p.hand] : null,
          evaluated: isWinner ? winner.evaluated : null,
          handType: isWinner ? winningHandDesc : '',
          totalContribution: p.totalContribution,
          wonAmount: p.wonAmount,
          hasWon: p.hasWon,
          delta: deltas[p.seat],
        };
      }),
    };

    this._addEvent({
      type: 'TH_FINISH',
      endReason: 'all_fold',
      winnerSeats: [winnerSeat],
      totalPot: potTotal,
      winningHand: winningHandDesc,
    });
  }

  _finishByShowdown() {
    const pots = this.computePots();
    const potResults = [];
    const allWinnerSeats = new Set();

    // 评估所有未弃牌玩家的成牌并亮牌
    for (const p of this.players) {
      if (!p.folded) {
        p.shownAtShowdown = true;
        p.evaluated = evaluateBestHand([...p.hand, ...this.communityCards]);
      }
    }

    const totalPot = this.totalPot;
    const notes = [];

    for (const pot of pots) {
      let bestEval = null;
      let winners = [];
      for (const s of pot.eligibleSeats) {
        const ev = this.players[s].evaluated;
        if (!bestEval) {
          bestEval = ev;
          winners = [s];
        } else {
          const cmp = compareEvaluated(ev, bestEval);
          if (cmp > 0) {
            bestEval = ev;
            winners = [s];
          } else if (cmp === 0) {
            winners.push(s);
          }
        }
      }

      // 平分底池 + 奇数筹码从庄家左手边顺时针分配
      const orderedWinners = [...winners].sort((a, b) => {
        const da = (((a - (this.dealerSeat + 1)) % this.playerCount) + this.playerCount) % this.playerCount;
        const db = (((b - (this.dealerSeat + 1)) % this.playerCount) + this.playerCount) % this.playerCount;
        return da - db;
      });
      const baseShare = Math.floor(pot.amount / orderedWinners.length);
      let rem = pot.amount - baseShare * orderedWinners.length;

      for (const ws of orderedWinners) {
        const extra = rem > 0 ? 1 : 0;
        if (rem > 0) rem -= 1;
        const award = baseShare + extra;
        this.players[ws].stack += award;
        this.players[ws].wonAmount += award;
        this.players[ws].hasWon = true;
        allWinnerSeats.add(ws);
      }

      const winnerLabels = orderedWinners.map((s) => `座位${s + 1}`).join('、');
      const handDesc = bestEval?.description || '';
      notes.push(
        `${pot.name}（${pot.amount}）：${winnerLabels} 获胜${orderedWinners.length > 1 ? '（平分）' : ''}${handDesc ? ` · ${handDesc}` : ''}`
      );

      potResults.push({
        name: pot.name,
        amount: pot.amount,
        eligibleSeats: [...pot.eligibleSeats],
        winnerSeats: orderedWinners,
        winningHand: handDesc,
        bestFive: bestEval?.bestFive || [],
      });
    }

    const deltas = this.players.map((p) => p.stack - p.startStack);
    this.roundDeltas = deltas;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.currentTurnSeat = null;
    this.endReason = 'showdown';

    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason: this.endReason,
      winnerSeats: [...allWinnerSeats],
      communityCards: [...this.communityCards],
      totalPot,
      pots: potResults,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      deltas: [...deltas],
      nextDealerSeat: this.nextDealerSeat,
      notes,
      players: this.players.map((p) => ({
        seat: p.seat,
        roles: [...p.roles],
        folded: p.folded,
        allIn: p.allIn,
        shownAtShowdown: p.shownAtShowdown,
        hand: p.shownAtShowdown ? [...p.hand] : null,
        evaluated: p.evaluated,
        handType: p.shownAtShowdown ? p.evaluated?.description || '' : '',
        totalContribution: p.totalContribution,
        wonAmount: p.wonAmount,
        hasWon: p.hasWon,
        delta: deltas[p.seat],
      })),
    };

    this._addEvent({
      type: 'TH_FINISH',
      endReason: 'showdown',
      winnerSeats: [...allWinnerSeats],
      totalPot,
      winningHand: potResults[0]?.winningHand || '',
    });
  }

  abortRound(endReason = 'ended_early') {
    if (this.phase === 'FINISHED' && this.settlement) return this.settlement;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.currentTurnSeat = null;
    this.endReason = endReason;
    this.roundDeltas = Array(this.playerCount).fill(0);
    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason,
      winnerSeats: [],
      communityCards: [...this.communityCards],
      totalPot: this.totalPot,
      pots: [],
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      deltas: Array(this.playerCount).fill(0),
      nextDealerSeat: this.nextDealerSeat,
      notes: ['本局提前结束，未完成小局作废'],
      players: this.players.map((p) => ({
        seat: p.seat,
        roles: [...p.roles],
        folded: p.folded,
        allIn: p.allIn,
        shownAtShowdown: false,
        hand: null,
        evaluated: null,
        handType: '',
        totalContribution: p.totalContribution,
        wonAmount: 0,
        hasWon: false,
        delta: 0,
      })),
    };
    return this.settlement;
  }

  /** 供后台持久化对局记录使用的完整快照（含已弃牌玩家的底牌与牌型） */
  getRecordSummary() {
    const finalStreet =
      this.communityCards.length === 0
        ? 'PREFLOP'
        : this.communityCards.length === 3
          ? 'FLOP'
          : this.communityCards.length === 4
            ? 'TURN'
            : 'RIVER';
    return {
      ...(this.settlement || {}),
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      ante: this.anteAmount,
      startingStack: this.startingStack,
      finalStreet,
      actionLog: [...this.actionHistory],
      players: this.players.map((p) => {
        const fullEval = p.evaluated || evaluateHoleOrBestHand(p.hand, this.communityCards);
        return {
          seat: p.seat,
          roles: [...p.roles],
          startStack: p.startStack,
          endStack: p.stack,
          folded: p.folded,
          allIn: p.allIn,
          shownAtShowdown: p.shownAtShowdown,
          hand: [...p.hand],
          evaluated: fullEval,
          handType: fullEval?.description || '',
          bestFive: fullEval?.bestFive || [],
          totalContribution: p.totalContribution,
          wonAmount: p.wonAmount,
          hasWon: p.hasWon,
          delta: this.roundDeltas[p.seat] ?? 0,
        };
      }),
    };
  }

  _buildView(viewerSeat, isAdmin) {
    let myHandHint = '';
    let myBestFive = [];
    if (!isAdmin && viewerSeat >= 0 && viewerSeat < this.playerCount) {
      const me = this.players[viewerSeat];
      if (!me.folded) {
        if (this.communityCards.length >= 3) {
          const ev = evaluateBestHand([...me.hand, ...this.communityCards]);
          if (ev) {
            myHandHint = ev.description;
            myBestFive = ev.bestFive;
          }
        } else {
          myHandHint = describeHoleCards(me.hand);
        }
      }
    }

    return {
      variantId: this.variantId,
      category: this.category,
      tableLayout: this.tableLayout,
      playerCount: this.playerCount,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.anteAmount,
      startingStack: this.startingStack,
      phase: this.phase,
      streetLabel: STREET_LABELS[this.phase] || this.phase,
      subPhase: this.subPhase,
      currentTurnSeat: this.currentTurnSeat,
      currentBet: this.currentBet,
      totalPot: this.totalPot,
      pots: this.computePots(),
      communityCards: [...this.communityCards],
      remainingWall: this.remainingWall,
      roundDeltas: [...this.roundDeltas],
      rules: this.rules,
      validActions: isAdmin ? [] : this.getValidActionsForSeat(viewerSeat),
      bettingContext: isAdmin ? null : this.getBettingContextForSeat(viewerSeat),
      myHandHint,
      myBestFive,
      players: this.players.map((p) => {
        const revealHand = isAdmin || p.seat === viewerSeat || p.shownAtShowdown;
        return {
          seat: p.seat,
          roles: [...p.roles],
          stack: p.stack,
          startStack: p.startStack,
          streetBet: p.streetBet,
          totalContribution: p.totalContribution,
          folded: p.folded,
          allIn: p.allIn,
          shownAtShowdown: p.shownAtShowdown,
          handCount: p.hand.length,
          hand: revealHand ? [...p.hand] : null,
          evaluated: revealHand
            ? !p.folded
              ? p.evaluated ||
                (this.communityCards.length >= 3
                  ? evaluateBestHand([...p.hand, ...this.communityCards])
                  : null)
              : isAdmin
                ? evaluateHoleOrBestHand(p.hand, this.communityCards)
                : null
            : null,
          lastAction: p.lastAction ? { ...p.lastAction } : null,
          wonAmount: p.wonAmount,
          hasWon: p.hasWon,
        };
      }),
      events: this.events.slice(-30),
      settlement: this.settlement,
    };
  }

  getPlayerView(viewerSeat) {
    return this._buildView(viewerSeat, false);
  }

  getAdminView() {
    return this._buildView(-1, true);
  }
}
