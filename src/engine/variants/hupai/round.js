import {
  CARD_DECKS,
  RANK_ORDER_ACE_HIGH,
  cardRank,
  createCardDeck,
  shuffleCards,
  sortCards,
} from '../../cards.js';

export const HUPAI_DECLARE_RANKS = Object.freeze([
  'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K',
]);

const VALID_DECLARE_RANK_SET = new Set(HUPAI_DECLARE_RANKS);

export const DEFAULT_HUPAI_RULES = Object.freeze({
  seatCount: 4, // 3 | 4 | 5 | 6
  deckMode: 'jokers_wild', // 'jokers_wild' (54张含万能大小王) | 'standard_52' (52张无王)
  maxPlayCount: 4, // 单手最多扣出张数 (4 或 6)
  baseScore: 1,
  penaltyMode: 'per_card', // 'per_card' (按剩余手牌数×底分) | 'flat' (固定 5×底分)
  totalRounds: 8,
  turnTimeoutSec: 30,
});

/**
 * 唬牌（吹牛扑克 / 说谎者扑克）单局状态机。
 *
 * 核心流程：
 *   - LEAD（领出）：当前玩家选 1~maxPlayCount 张牌扣到牌桌中央，并声明目标点数（A~K 任选），可真可假。
 *   - FOLLOW（跟出/过/开牌质疑）：轮到下家时可：
 *       1) CHALLENGE：翻开上一手扣牌验真——若有假牌则吹牛者收走中央全部牌堆并由质疑者领出；
 *          若全为真牌（含万能王）则质疑者收走全部牌堆并由清白者领出。
 *       2) PLAY：选 1~maxPlayCount 张牌扣入牌堆，继续声明为同一目标点数（可真可假）。
 *       3) PASS：过牌不跟也不质疑；若其余玩家全部过牌，中央牌堆作废移出本局，由最后出牌者重新领出。
 *   - FINAL_CHALLENGE（终局验牌）：当某玩家打出最后手牌（余 0 张）时，其余玩家依次选择开牌质疑或放行：
 *       被抓唬则收回全部牌堆继续对局；验牌清白或全员放行则正式获胜并结算。
 */
export class HuPaiRound {
  static variantId = 'hupai';

  constructor(options = {}) {
    this.variantId = HuPaiRound.variantId;
    this.category = 'poker';
    this.tableLayout = 'hupai';
    this.rules = { ...DEFAULT_HUPAI_RULES, ...(options.rules || {}) };

    const rawCount = Math.floor(Number(this.rules.seatCount) || 4);
    this.playerCount = Math.min(6, Math.max(3, rawCount));
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % this.playerCount + this.playerCount) % this.playerCount;
    this.roundNumber = Number(options.roundNumber) || 1;
    this.nextDealerSeat = (this.dealerSeat + 1) % this.playerCount;

    this.maxPlayCount = Math.min(8, Math.max(1, Math.floor(Number(this.rules.maxPlayCount) || 4)));
    this.jokersWild = this.rules.deckMode !== 'standard_52';

    const deckSpec = this.jokersWild ? CARD_DECKS.STANDARD_54 : CARD_DECKS.STANDARD_52;
    const expectedLen = this.jokersWild ? 54 : 52;
    this.deck =
      Array.isArray(options.deck) && options.deck.length === expectedLen
        ? [...options.deck]
        : shuffleCards(createCardDeck(deckSpec));

    this.players = Array.from({ length: this.playerCount }, (_, seat) => ({
      seat,
      hand: [],
      lastAction: null,
      playCount: 0,
      successfulBluffs: 0,
      caughtBluffs: 0,
      successfulCatches: 0,
      falseAccusations: 0,
      hasWon: false,
    }));

    // 从庄家开始轮发整副牌
    for (let i = 0; i < this.deck.length; i += 1) {
      const targetSeat = (this.dealerSeat + i) % this.playerCount;
      this.players[targetSeat].hand.push(this.deck[i]);
    }
    for (const p of this.players) {
      p.hand = sortCards(p.hand, { rankOrder: RANK_ORDER_ACE_HIGH, descending: true });
      p.initialHand = [...p.hand];
    }

    this.phase = 'PLAYING';
    this.subPhase = 'LEAD';
    this.currentTurnSeat = this.dealerSeat;

    this.declaredRank = null;
    this.pile = []; // 牌桌中央当前未结算牌堆（对玩家保密）
    this.discardedPile = []; // 已过一圈安全作废移出的牌（仅用于计数与统计）
    this.lastPlay = null; // { seat, cards, count, declaredRank, wasBluff }
    this.passCount = 0;
    this.lastReveal = null;
    this.revealSeq = 0;
    this.turnSeq = 0;

    this.events = [];
    this.challengeHistory = [];
    this.totalPlays = 0;
    this.roundDeltas = Array(this.playerCount).fill(0);
    this.winnerSeat = null;
    this.endReason = null;
    this.settlement = null;

    this._addEvent({
      type: 'HP_ROUND_START',
      seat: this.dealerSeat,
      deckSize: this.deck.length,
      jokersWild: this.jokersWild,
    });
  }

  get remainingWall() {
    return this.pile.length;
  }

  _isWild(code) {
    return this.jokersWild && (code === 'BJ' || code === 'RJ');
  }

  _isCardTruthful(code, declaredRank) {
    if (this._isWild(code)) return true;
    return cardRank(code) === declaredRank;
  }

  _addEvent(ev) {
    this.events.push({ ...ev, ts: Date.now() });
    if (this.events.length > 80) this.events.shift();
  }

  getPendingSeats() {
    if (this.phase === 'FINISHED' || this.currentTurnSeat === null) return [];
    return [this.currentTurnSeat];
  }

  getValidActionsForSeat(seat) {
    if (this.phase === 'FINISHED' || seat !== this.currentTurnSeat) return [];
    if (this.subPhase === 'LEAD') {
      return [{ type: 'PLAY', mustDeclareRank: true, maxCount: this.maxPlayCount }];
    }
    if (this.subPhase === 'FINAL_CHALLENGE') {
      return [{ type: 'CHALLENGE' }, { type: 'PASS' }];
    }
    return [
      { type: 'PLAY', mustDeclareRank: false, declaredRank: this.declaredRank, maxCount: this.maxPlayCount },
      { type: 'CHALLENGE' },
      { type: 'PASS' },
    ];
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

    const type = action.type;
    if (type === 'PLAY') return this._handlePlay(seat, action);
    if (type === 'PASS') return this._handlePass(seat);
    if (type === 'CHALLENGE') return this._handleChallenge(seat);
    return { ok: false, error: '不支持的操作类型' };
  }

  _handlePlay(seat, action) {
    if (this.subPhase === 'FINAL_CHALLENGE') {
      return { ok: false, error: '上家已出完最后手牌，请表态「开牌抓唬」或「放行」' };
    }

    const player = this.players[seat];
    const rawCards = Array.isArray(action.cards) ? action.cards : [];
    if (rawCards.length === 0) {
      return { ok: false, error: '请至少选择 1 张牌扣出' };
    }
    if (rawCards.length > this.maxPlayCount) {
      return { ok: false, error: `单手最多扣出 ${this.maxPlayCount} 张牌` };
    }

    const handSet = new Set(player.hand);
    const playSet = new Set();
    for (const c of rawCards) {
      if (!handSet.has(c) || playSet.has(c)) {
        return { ok: false, error: '所选牌不在手牌中或存在重复' };
      }
      playSet.add(c);
    }

    let declaredRank;
    if (this.subPhase === 'LEAD') {
      declaredRank = String(action.declaredRank || '').toUpperCase();
      if (!VALID_DECLARE_RANK_SET.has(declaredRank)) {
        return { ok: false, error: '领出时必须声明一个合法点数（A~K）' };
      }
      this.declaredRank = declaredRank;
      // 新一轮开始，清理各座位上一轮的临时动作标签
      for (const p of this.players) p.lastAction = null;
    } else {
      declaredRank = this.declaredRank;
      if (action.declaredRank && String(action.declaredRank).toUpperCase() !== declaredRank) {
        return { ok: false, error: `跟出必须声明为当前点数 ${declaredRank}` };
      }
    }

    const sortedPlay = sortCards(rawCards, { rankOrder: RANK_ORDER_ACE_HIGH, descending: true });
    const wasBluff = sortedPlay.some((c) => !this._isCardTruthful(c, declaredRank));

    player.hand = player.hand.filter((c) => !playSet.has(c));
    player.playCount += 1;
    this.totalPlays += 1;
    player.lastAction = {
      type: 'PLAY',
      count: sortedPlay.length,
      declaredRank,
      isLead: this.subPhase === 'LEAD',
    };

    this.pile.push(...sortedPlay);
    this.lastPlay = {
      seat,
      cards: sortedPlay,
      count: sortedPlay.length,
      declaredRank,
      wasBluff,
    };
    this.passCount = 0;
    this.turnSeq += 1;

    this._addEvent({
      type: 'HP_PLAY',
      seat,
      count: sortedPlay.length,
      declaredRank,
      pileCount: this.pile.length,
      remaining: player.hand.length,
      isFinalPlay: player.hand.length === 0,
    });

    const nextSeat = (seat + 1) % this.playerCount;
    this.currentTurnSeat = nextSeat;
    this.subPhase = player.hand.length === 0 ? 'FINAL_CHALLENGE' : 'FOLLOW';
    if (this.subPhase === 'FOLLOW') {
      this.players[nextSeat].lastAction = null;
    }
    return { ok: true };
  }

  _handlePass(seat) {
    if (this.subPhase === 'LEAD' || !this.lastPlay) {
      return { ok: false, error: '当前为您领出，必须扣牌并声明点数' };
    }

    const player = this.players[seat];
    player.lastAction = { type: 'PASS', isFinal: this.subPhase === 'FINAL_CHALLENGE' };
    this.passCount += 1;
    this.turnSeq += 1;

    this._addEvent({
      type: 'HP_PASS',
      seat,
      isFinal: this.subPhase === 'FINAL_CHALLENGE',
    });

    const nextSeat = (seat + 1) % this.playerCount;

    if (this.passCount >= this.playerCount - 1 || nextSeat === this.lastPlay.seat) {
      // 全员放行，无人质疑
      const leaderSeat = this.lastPlay.seat;
      if (this.lastPlay.wasBluff) {
        this.players[leaderSeat].successfulBluffs += 1;
      }

      if (this.subPhase === 'FINAL_CHALLENGE' || this.players[leaderSeat].hand.length === 0) {
        // 最后一手成功过关，正式获胜！
        this._finishRound(leaderSeat, 'escaped');
        return { ok: true };
      }

      // 常规过一圈：牌堆安全移出弃牌堆，由最后出牌者开启新一轮
      const clearedCount = this.pile.length;
      this.discardedPile.push(...this.pile);
      this.pile = [];
      this.declaredRank = null;
      this.lastPlay = null;
      this.passCount = 0;
      this.subPhase = 'LEAD';
      this.currentTurnSeat = leaderSeat;
      for (const p of this.players) p.lastAction = null;

      this._addEvent({
        type: 'HP_PILE_CLEARED',
        seat: leaderSeat,
        clearedCount,
      });
      return { ok: true };
    }

    this.currentTurnSeat = nextSeat;
    if (this.subPhase === 'FOLLOW') {
      this.players[nextSeat].lastAction = null;
    }
    return { ok: true };
  }

  _handleChallenge(seat) {
    if (this.subPhase === 'LEAD' || !this.lastPlay) {
      return { ok: false, error: '当前牌桌没有可质疑的扣牌' };
    }
    if (this.lastPlay.seat === seat) {
      return { ok: false, error: '不能质疑自己打出的牌' };
    }

    const challenger = this.players[seat];
    const accusedSeat = this.lastPlay.seat;
    const accused = this.players[accusedSeat];
    const declaredRank = this.lastPlay.declaredRank;
    const revealedCards = [...this.lastPlay.cards];
    const wasBluff = this.lastPlay.wasBluff;
    const pileCount = this.pile.length;

    const cardChecks = revealedCards.map((c) => ({
      code: c,
      isWild: this._isWild(c),
      isTruth: this._isCardTruthful(c, declaredRank),
    }));

    let penaltySeat;
    let nextLeaderSeat;

    if (wasBluff) {
      // 抓唬成功！吹牛者收走整个牌堆
      penaltySeat = accusedSeat;
      nextLeaderSeat = seat;
      challenger.successfulCatches += 1;
      accused.caughtBluffs += 1;
    } else {
      // 质疑失败！误抓者收走整个牌堆
      penaltySeat = seat;
      nextLeaderSeat = accusedSeat;
      challenger.falseAccusations += 1;
    }

    this.players[penaltySeat].hand = sortCards(
      [...this.players[penaltySeat].hand, ...this.pile],
      { rankOrder: RANK_ORDER_ACE_HIGH, descending: true }
    );

    this.revealSeq += 1;
    this.challengeHistory.push({
      id: this.revealSeq,
      challengerSeat: seat,
      accusedSeat,
      declaredRank,
      revealedCards: [...revealedCards],
      wasBluff,
      penaltySeat,
      penaltyCount: pileCount,
    });
    if (this.challengeHistory.length > 100) this.challengeHistory.shift();
    this.lastReveal = {
      id: this.revealSeq,
      challengerSeat: seat,
      accusedSeat,
      declaredRank,
      revealedCards,
      cardChecks,
      wasBluff,
      penaltySeat,
      penaltyCount: pileCount,
      ts: Date.now(),
    };

    this.pile = [];
    this.declaredRank = null;
    this.lastPlay = null;
    this.passCount = 0;
    this.turnSeq += 1;

    for (const p of this.players) p.lastAction = null;
    challenger.lastAction = {
      type: 'CHALLENGE',
      wasBluff,
      penaltySeat,
      penaltyCount: pileCount,
    };

    this._addEvent({
      type: 'HP_CHALLENGE',
      seat,
      accusedSeat,
      declaredRank,
      revealedCards,
      wasBluff,
      penaltySeat,
      penaltyCount: pileCount,
    });

    // 若被质疑者清白且已出完手牌，则立即获胜！
    if (!wasBluff && accused.hand.length === 0) {
      this._finishRound(accusedSeat, 'challenge_failed_win');
      return { ok: true };
    }

    this.subPhase = 'LEAD';
    this.currentTurnSeat = nextLeaderSeat;
    return { ok: true };
  }

  _finishRound(winnerSeat, reason = 'escaped') {
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.currentTurnSeat = null;
    this.winnerSeat = winnerSeat;
    this.endReason = reason;

    const baseScore = Math.max(1, Number(this.rules.baseScore) || 1);
    const flatMode = this.rules.penaltyMode === 'flat';
    const deltas = Array(this.playerCount).fill(0);

    for (const p of this.players) {
      if (p.seat === winnerSeat) {
        p.hasWon = true;
        continue;
      }
      p.hasWon = false;
      const penalty = flatMode ? baseScore * 5 : Math.max(1, p.hand.length) * baseScore;
      deltas[p.seat] -= penalty;
      deltas[winnerSeat] += penalty;
    }

    this.roundDeltas = deltas;

    const notes = [];
    notes.push(
      reason === 'challenge_failed_win'
        ? `座位${winnerSeat + 1} 终局验牌全真过关，精彩夺冠！`
        : `座位${winnerSeat + 1} 清空手牌安然跑路，成功获胜！`
    );
    notes.push(
      flatMode
        ? `计分方式：固定底分（每位输家赔 ${baseScore * 5} 分）`
        : `计分方式：按余牌张数结算（每张 ${baseScore} 分）`
    );

    const topBluffer = [...this.players].sort((a, b) => b.successfulBluffs - a.successfulBluffs)[0];
    if (topBluffer && topBluffer.successfulBluffs > 0) {
      notes.push(`🎭 唬牌影帝：座位${topBluffer.seat + 1}（成功唬过 ${topBluffer.successfulBluffs} 次）`);
    }
    const topCatcher = [...this.players].sort((a, b) => b.successfulCatches - a.successfulCatches)[0];
    if (topCatcher && topCatcher.successfulCatches > 0) {
      notes.push(`🕵️ 人形测谎仪：座位${topCatcher.seat + 1}（抓唬成功 ${topCatcher.successfulCatches} 次）`);
    }

    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason: this.endReason,
      winnerSeat,
      baseScore,
      penaltyMode: this.rules.penaltyMode,
      jokersWild: this.jokersWild,
      discardedCount: this.discardedPile.length,
      pileCount: this.pile.length,
      finalDeclaredRank: this.declaredRank,
      totalPlays: this.totalPlays,
      lastReveal: this.lastReveal,
      deltas: [...deltas],
      nextDealerSeat: this.nextDealerSeat,
      notes,
      players: this.players.map((p) => ({
        seat: p.seat,
        hasWon: p.hasWon,
        remainingCount: p.hand.length,
        hand: [...p.hand],
        playCount: p.playCount,
        successfulBluffs: p.successfulBluffs,
        caughtBluffs: p.caughtBluffs,
        successfulCatches: p.successfulCatches,
        falseAccusations: p.falseAccusations,
        handType: this._formatPlayerHandType(p, reason),
        delta: deltas[p.seat],
      })),
    };

    this._addEvent({
      type: 'HP_FINISH',
      seat: winnerSeat,
      endReason: reason,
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
      winnerSeat: null,
      baseScore: Number(this.rules.baseScore) || 1,
      penaltyMode: this.rules.penaltyMode,
      jokersWild: this.jokersWild,
      discardedCount: this.discardedPile.length,
      pileCount: this.pile.length,
      finalDeclaredRank: this.declaredRank,
      totalPlays: this.totalPlays,
      lastReveal: this.lastReveal,
      deltas: Array(this.playerCount).fill(0),
      nextDealerSeat: this.nextDealerSeat,
      notes: ['本局提前结束，未完成小局作废'],
      players: this.players.map((p) => ({
        seat: p.seat,
        hasWon: false,
        remainingCount: p.hand.length,
        hand: [...p.hand],
        playCount: p.playCount,
        successfulBluffs: p.successfulBluffs,
        caughtBluffs: p.caughtBluffs,
        successfulCatches: p.successfulCatches,
        falseAccusations: p.falseAccusations,
        handType: this._formatPlayerHandType(p, endReason),
        delta: 0,
      })),
    };
    return this.settlement;
  }

  _formatPlayerHandType(p, reason) {
    const bits = [
      p.successfulBluffs > 0 ? `唬过×${p.successfulBluffs}` : '',
      p.successfulCatches > 0 ? `抓唬×${p.successfulCatches}` : '',
      p.caughtBluffs > 0 ? `被抓×${p.caughtBluffs}` : '',
      p.falseAccusations > 0 ? `误抓×${p.falseAccusations}` : '',
    ].filter(Boolean);
    const base = p.hasWon
      ? reason === 'challenge_failed_win'
        ? '验牌清白获胜'
        : '清空手牌获胜'
      : `余 ${p.hand.length} 张`;
    return bits.length > 0 ? `${base} · ${bits.join('/')}` : base;
  }

  /** 供后台持久化对局记录使用的完整快照 */
  getRecordSummary() {
    const base = this.settlement || {};
    return {
      ...base,
      dealerSeat: this.dealerSeat,
      discardedCount: this.discardedPile.length,
      pileCount: this.pile.length,
      finalDeclaredRank: this.declaredRank,
      totalPlays: this.totalPlays,
      challengeHistory: [...this.challengeHistory],
      players: (base.players || []).map((sp) => {
        const p = this.players[sp.seat];
        return {
          ...sp,
          initialHand: [...(p?.initialHand || [])],
          playCount: p?.playCount || 0,
        };
      }),
    };
  }

  _buildView(viewerSeat, isAdmin) {
    const showAllHands = isAdmin || this.phase === 'FINISHED';
    return {
      variantId: this.variantId,
      category: this.category,
      tableLayout: this.tableLayout,
      playerCount: this.playerCount,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      subPhase: this.subPhase,
      currentTurnSeat: this.currentTurnSeat,
      declaredRank: this.declaredRank,
      jokersWild: this.jokersWild,
      maxPlayCount: this.maxPlayCount,
      pileCount: this.pile.length,
      pileCards: isAdmin ? [...this.pile] : null,
      discardedCount: this.discardedPile.length,
      remainingWall: this.remainingWall,
      lastPlay: this.lastPlay
        ? {
            seat: this.lastPlay.seat,
            count: this.lastPlay.count,
            declaredRank: this.lastPlay.declaredRank,
            ...(isAdmin ? { cards: [...this.lastPlay.cards], wasBluff: this.lastPlay.wasBluff } : {}),
          }
        : null,
      lastReveal: this.lastReveal ? { ...this.lastReveal } : null,
      roundDeltas: [...this.roundDeltas],
      rules: this.rules,
      validActions: isAdmin ? [] : this.getValidActionsForSeat(viewerSeat),
      players: this.players.map((p) => {
        const revealHand = showAllHands || p.seat === viewerSeat;
        return {
          seat: p.seat,
          handCount: p.hand.length,
          hand: revealHand ? [...p.hand] : null,
          lastAction: p.lastAction ? { ...p.lastAction } : null,
          playCount: p.playCount,
          successfulBluffs: p.successfulBluffs,
          caughtBluffs: p.caughtBluffs,
          successfulCatches: p.successfulCatches,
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
