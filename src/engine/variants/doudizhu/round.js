import {
  CARD_DECKS,
  createCardDeck,
  shuffleCards,
  sortCards,
} from '../../cards.js';
import {
  classifyHand,
  describePattern,
  findBeatingMoves,
} from './patterns.js';

export const DEFAULT_DOUDIZHU_RULES = Object.freeze({
  bidMode: 'rob', // 'rob' (叫地主/抢地主，默认) | 'score' (叫分 1/2/3 分)
  baseScore: 1,
  maxMultiplier: 64,
  allowFourWithTwo: 'both', // 'both' | 'singles_only' | 'none'
  allowDouble: false,
  enableSpring: true,
  totalRounds: 8,
  turnTimeoutSec: 30,
});

const MAX_AUTO_REDEAL = 3;

/**
 * 经典三人斗地主单局状态机。
 *
 * 阶段流转：
 *   BIDDING
 *     - bidMode='rob'（默认）：庄家先「叫地主 / 不叫」，有人叫后其余未放弃玩家依次「抢地主 / 不抢」，
 *       若有人抢则首叫者获得一次回抢机会；每次抢地主倍数 ×2；三家全不叫自动重发（最多 3 次保底）。
 *     - bidMode='score'（可选）：轮流叫分（不叫 / 1分 / 2分 / 3分），叫 3 分直接当选地主。
 *   DOUBLING（可选，allowDouble=true）：三家同时选择 不加倍 / 加倍×2
 *   PLAYING：地主先出；两家连续不出后由上手自由领出；任意一方出完手牌立即结算
 *   FINISHED：结算含底分、叫/抢倍数、炸弹/王炸翻倍、春天/反春天、加倍与封顶，严格零和
 */
export class DouDizhuRound {
  static variantId = 'doudizhu';

  constructor(options = {}) {
    this.variantId = DouDizhuRound.variantId;
    this.category = 'poker';
    this.tableLayout = 'doudizhu';
    this.playerCount = 3;
    this.rules = { ...DEFAULT_DOUDIZHU_RULES, ...(options.rules || {}) };
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % 3 + 3) % 3; // 本局庄家（先喊）
    this.roundNumber = Number(options.roundNumber) || 1;
    this._customDeck = Array.isArray(options.deck) && options.deck.length === 54 ? [...options.deck] : null;

    this.redealCount = 0;
    this.events = [];
    this.roundDeltas = [0, 0, 0];
    this.endReason = null;
    this.settlement = null;
    this.nextDealerSeat = (this.dealerSeat + 1) % 3;

    this._dealNewCards(this._customDeck);
  }

  get remainingWall() {
    if (this.phase === 'BIDDING') return this.bottomCards.length;
    return this.players.reduce((sum, p) => sum + p.hand.length, 0);
  }

  _dealNewCards(presetDeck = null) {
    this.deck = presetDeck ? [...presetDeck] : shuffleCards(createCardDeck(CARD_DECKS.STANDARD_54));
    this.players = Array.from({ length: 3 }, (_, seat) => {
      const hand = sortCards(this.deck.slice(seat * 17, seat * 17 + 17), { descending: true });
      return {
        seat,
        initialHand: [...hand],
        hand,
        role: null, // 'landlord' | 'farmer'
        bid: null,
        passedCall: false,
        doubled: null, // null=未表态, false=不加倍, true=加倍
        playCount: 0,
        lastAction: null,
        playedHistory: [],
        hasWon: false,
      };
    });

    this.bottomCards = sortCards(this.deck.slice(51, 54), { descending: true });
    this.bottomRevealed = false;
    this.landlordSeat = null;

    this.phase = 'BIDDING';
    this.subPhase = this.rules.bidMode === 'score' ? 'CALL_SCORE' : 'CALL_LANDLORD';
    this.currentTurnSeat = this.dealerSeat;

    // 叫/抢地主状态
    this.callerSeat = null;
    this.lastClaimSeat = null;
    this.robCount = 0;
    this.robQueue = [];

    // 叫分状态
    this.highestBid = 0;
    this.highestBidder = null;
    this.biddersDone = 0;

    this.bombCount = 0;
    this.rocketCount = 0;
    this.springType = null; // null | 'spring' | 'anti_spring'
    this.lastPlay = null; // { seat, cards, pattern }
    this.passCount = 0;
    this.winnerSeat = null;

    this._addEvent({
      type: this.redealCount > 0 ? 'DDZ_REDEAL' : 'DDZ_ROUND_START',
      seat: this.dealerSeat,
      redealCount: this.redealCount,
    });
  }

  _addEvent(ev) {
    this.events.push({ ...ev, ts: Date.now() });
    if (this.events.length > 60) {
      this.events.shift();
    }
  }

  /** 叫/抢阶段产生的底倍（叫分模式为 1/2/3；叫抢模式为 2^robCount） */
  getBidMultiplier() {
    if (this.rules.bidMode === 'score') {
      return Math.max(1, this.highestBid || 1);
    }
    return 2 ** this.robCount;
  }

  /** 当前公共基础倍数（叫/抢底倍 × 炸弹/王炸翻倍 × 春天翻倍，含封顶） */
  getPublicMultiplier() {
    const bidMult = this.getBidMultiplier();
    const bombFactor = 2 ** (this.bombCount + this.rocketCount);
    const springFactor = this.springType ? 2 : 1;
    const raw = bidMult * bombFactor * springFactor;
    const cap = Number(this.rules.maxMultiplier) || 0;
    return cap > 0 ? Math.min(cap, raw) : raw;
  }

  /** 计算地主与某位农民之间的有效倍数（含双方加倍与封顶） */
  _effectiveMultiplierForFarmer(farmerSeat) {
    const bidMult = this.getBidMultiplier();
    const bombFactor = 2 ** (this.bombCount + this.rocketCount);
    const springFactor = this.springType ? 2 : 1;
    const landlordDouble = this.landlordSeat !== null && this.players[this.landlordSeat].doubled ? 2 : 1;
    const farmerDouble = this.players[farmerSeat]?.doubled ? 2 : 1;
    const raw = bidMult * bombFactor * springFactor * landlordDouble * farmerDouble;
    const cap = Number(this.rules.maxMultiplier) || 0;
    return cap > 0 ? Math.min(cap, raw) : raw;
  }

  getPendingSeats() {
    if (this.phase === 'FINISHED') return [];
    if (this.phase === 'BIDDING') return [this.currentTurnSeat];
    if (this.phase === 'DOUBLING') {
      return this.players.filter((p) => p.doubled === null).map((p) => p.seat);
    }
    if (this.phase === 'PLAYING') return [this.currentTurnSeat];
    return [];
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

    if (this.phase === 'BIDDING') {
      return this.rules.bidMode === 'score'
        ? this._handleScoreBidAction(seat, action)
        : this._handleRobBidAction(seat, action);
    }
    if (this.phase === 'DOUBLING') {
      return this._handleDoubleAction(seat, action);
    }
    if (this.phase === 'PLAYING') {
      return this._handlePlayAction(seat, action);
    }
    return { ok: false, error: '当前阶段不可操作' };
  }

  /** 叫地主 / 抢地主模式（庄家先喊，后家再抢，首叫可回抢一次） */
  _handleRobBidAction(seat, action) {
    if (seat !== this.currentTurnSeat) {
      return { ok: false, error: this.subPhase === 'ROB_LANDLORD' ? '还没轮到您抢地主' : '还没轮到您叫地主' };
    }

    const player = this.players[seat];

    if (this.subPhase === 'CALL_LANDLORD') {
      if (action.type === 'PASS_BID') {
        player.bid = 0;
        player.passedCall = true;
        player.lastAction = { type: 'BID', action: 'pass_call' };
        this.biddersDone += 1;
        this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'rob', action: 'pass_call' });

        if (this.biddersDone >= 3) {
          if (this.redealCount < MAX_AUTO_REDEAL) {
            this.redealCount += 1;
            this._dealNewCards(null);
            return { ok: true };
          }
          this.players[this.dealerSeat].bid = 1;
          this.callerSeat = this.dealerSeat;
          this.lastClaimSeat = this.dealerSeat;
          this._assignLandlord(this.dealerSeat, { forced: true });
          return { ok: true };
        }

        this.currentTurnSeat = (seat + 1) % 3;
        return { ok: true };
      }

      if (action.type === 'CALL') {
        player.bid = 1;
        player.lastAction = { type: 'BID', action: 'call' };
        this.callerSeat = seat;
        this.lastClaimSeat = seat;
        this.robCount = 0;
        this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'rob', action: 'call' });

        // 尚未表态的后家依次获得抢地主机会（此前已「不叫」的玩家不可抢）
        this.robQueue = [];
        const remainingCallers = 2 - this.biddersDone;
        for (let k = 1; k <= remainingCallers; k += 1) {
          this.robQueue.push((seat + k) % 3);
        }

        if (this.robQueue.length === 0) {
          this._assignLandlord(seat);
          return { ok: true };
        }

        this.subPhase = 'ROB_LANDLORD';
        this.currentTurnSeat = this.robQueue.shift();
        return { ok: true };
      }

      return { ok: false, error: '当前为叫地主阶段，请选择叫地主或不叫' };
    }

    // ROB_LANDLORD
    if (action.type === 'ROB') {
      this.robCount += 1;
      this.lastClaimSeat = seat;
      player.lastAction = { type: 'BID', action: 'rob', robCount: this.robCount };
      this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'rob', action: 'rob', robCount: this.robCount });
    } else if (action.type === 'PASS_BID') {
      player.lastAction = { type: 'BID', action: 'pass_rob' };
      this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'rob', action: 'pass_rob' });
    } else {
      return { ok: false, error: '当前为抢地主阶段，请选择抢地主或不抢' };
    }

    // 若本次为首叫者最终回抢决策，直接定地主
    if (seat === this.callerSeat) {
      this._assignLandlord(this.lastClaimSeat);
      return { ok: true };
    }

    if (this.robQueue.length > 0) {
      this.currentTurnSeat = this.robQueue.shift();
      return { ok: true };
    }

    // 所有后家均已表态：若有人抢过，回到首叫者做最终回抢；若无人抢，首叫者直接当选
    if (this.robCount > 0) {
      this.currentTurnSeat = this.callerSeat;
    } else {
      this._assignLandlord(this.callerSeat);
    }
    return { ok: true };
  }

  /** 经典叫分模式（1/2/3 分，可选规则） */
  _handleScoreBidAction(seat, action) {
    if (seat !== this.currentTurnSeat) {
      return { ok: false, error: '还没轮到您叫分' };
    }

    let score;
    if (action.type === 'PASS_BID') {
      score = 0;
    } else if (action.type === 'BID') {
      score = Number(action.score);
      if (![0, 1, 2, 3].includes(score)) {
        return { ok: false, error: '叫分必须是 1、2、3 分或不叫' };
      }
      if (score > 0 && score <= this.highestBid) {
        return { ok: false, error: `必须叫高于当前 ${this.highestBid} 分的分数` };
      }
    } else {
      return { ok: false, error: '当前为叫分阶段' };
    }

    const player = this.players[seat];
    player.bid = score;
    player.lastAction = { type: 'BID', action: score > 0 ? 'score' : 'pass_call', score };
    this.biddersDone += 1;

    if (score > this.highestBid) {
      this.highestBid = score;
      this.highestBidder = seat;
    }

    this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'score', score });

    if (score === 3) {
      this._assignLandlord(seat);
      return { ok: true };
    }

    if (this.biddersDone >= 3) {
      if (this.highestBidder !== null) {
        this._assignLandlord(this.highestBidder);
        return { ok: true };
      }
      if (this.redealCount < MAX_AUTO_REDEAL) {
        this.redealCount += 1;
        this._dealNewCards(null);
        return { ok: true };
      }
      this.highestBid = 1;
      this.players[this.dealerSeat].bid = 1;
      this._assignLandlord(this.dealerSeat, { forced: true });
      return { ok: true };
    }

    this.currentTurnSeat = (seat + 1) % 3;
    return { ok: true };
  }

  _assignLandlord(landlordSeat, { forced = false } = {}) {
    this.landlordSeat = landlordSeat;
    this.bottomRevealed = true;

    for (const p of this.players) {
      p.role = p.seat === landlordSeat ? 'landlord' : 'farmer';
      p.lastAction = null;
    }

    this.players[landlordSeat].hand = sortCards(
      [...this.players[landlordSeat].hand, ...this.bottomCards],
      { descending: true }
    );

    this._addEvent({
      type: 'DDZ_LANDLORD',
      seat: landlordSeat,
      bidMode: this.rules.bidMode,
      bidScore: this.highestBid,
      robCount: this.robCount,
      multiplier: this.getPublicMultiplier(),
      bottomCards: [...this.bottomCards],
      forced,
    });

    if (this.rules.allowDouble) {
      this.phase = 'DOUBLING';
      this.subPhase = 'DOUBLE_CHOICE';
      this.currentTurnSeat = landlordSeat;
    } else {
      for (const p of this.players) p.doubled = false;
      this.phase = 'PLAYING';
      this.subPhase = 'LEAD';
      this.currentTurnSeat = landlordSeat;
    }
  }

  _handleDoubleAction(seat, action) {
    const player = this.players[seat];
    if (player.doubled !== null) {
      return { ok: false, error: '您已选择过是否加倍' };
    }
    let doubled;
    if (action.type === 'DOUBLE') {
      doubled = true;
    } else if (action.type === 'NO_DOUBLE') {
      doubled = false;
    } else {
      return { ok: false, error: '当前为加倍选择阶段' };
    }

    player.doubled = doubled;
    player.lastAction = { type: 'DOUBLE', doubled };
    this._addEvent({ type: 'DDZ_DOUBLE', seat, doubled });

    if (this.players.every((p) => p.doubled !== null)) {
      for (const p of this.players) p.lastAction = null;
      this.phase = 'PLAYING';
      this.subPhase = 'LEAD';
      this.currentTurnSeat = this.landlordSeat;
    }
    return { ok: true };
  }

  _handlePlayAction(seat, action) {
    if (seat !== this.currentTurnSeat) {
      return { ok: false, error: '还没轮到您出牌' };
    }

    const player = this.players[seat];

    if (action.type === 'PASS') {
      if (!this.lastPlay || this.lastPlay.seat === seat) {
        return { ok: false, error: '当前为您自由领出，必须出牌' };
      }
      player.lastAction = { type: 'PASS' };
      this.passCount += 1;
      this._addEvent({ type: 'DDZ_PASS', seat });

      const nextSeat = (seat + 1) % 3;
      if (this.passCount >= 2 || nextSeat === this.lastPlay.seat) {
        const leaderSeat = this.lastPlay.seat;
        this.lastPlay = null;
        this.passCount = 0;
        this.currentTurnSeat = leaderSeat;
        this.subPhase = 'LEAD';
        for (const p of this.players) {
          p.lastAction = null;
        }
      } else {
        this.currentTurnSeat = nextSeat;
        this.subPhase = 'FOLLOW';
      }
      return { ok: true };
    }

    if (action.type !== 'PLAY') {
      return { ok: false, error: '不支持的操作类型' };
    }

    const rawCards = Array.isArray(action.cards) ? action.cards : [];
    if (rawCards.length === 0) {
      return { ok: false, error: '请选择要打出的牌' };
    }

    const handSet = new Set(player.hand);
    const playSet = new Set();
    for (const c of rawCards) {
      if (!handSet.has(c) || playSet.has(c)) {
        return { ok: false, error: '所选牌不在手牌中或存在重复' };
      }
      playSet.add(c);
    }

    const target = this.lastPlay && this.lastPlay.seat !== seat ? this.lastPlay.pattern : null;
    const sortedPlay = sortCards(rawCards, { descending: true });
    const pattern = classifyHand(sortedPlay, this.rules, target);
    if (!pattern) {
      const anyValid = classifyHand(sortedPlay, this.rules, null);
      if (!anyValid) {
        return { ok: false, error: '所选牌无法组成合法牌型' };
      }
      return { ok: false, error: '所选牌型无法压过上手' };
    }

    player.hand = player.hand.filter((c) => !playSet.has(c));
    player.playCount += 1;
    player.lastAction = { type: 'PLAY', cards: sortedPlay, pattern };
    player.playedHistory.push({ cards: sortedPlay, pattern });

    if (pattern.type === 'BOMB') {
      this.bombCount += 1;
    } else if (pattern.type === 'ROCKET') {
      this.rocketCount += 1;
    }

    this.lastPlay = { seat, cards: sortedPlay, pattern };
    this.passCount = 0;

    this._addEvent({
      type: 'DDZ_PLAY',
      seat,
      cards: sortedPlay,
      pattern,
      description: describePattern(pattern),
      remaining: player.hand.length,
    });

    if (player.hand.length === 0) {
      this._finishRound(seat);
      return { ok: true };
    }

    const nextSeat = (seat + 1) % 3;
    this.players[nextSeat].lastAction = null;
    this.currentTurnSeat = nextSeat;
    this.subPhase = 'FOLLOW';
    return { ok: true };
  }

  _finishRound(winnerSeat) {
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.winnerSeat = winnerSeat;
    const landlordWon = winnerSeat === this.landlordSeat;
    this.endReason = landlordWon ? 'landlord_win' : 'farmer_win';

    this.springType = null;
    if (this.rules.enableSpring) {
      const farmers = this.players.filter((p) => p.seat !== this.landlordSeat);
      const landlord = this.players[this.landlordSeat];
      if (landlordWon && farmers.every((f) => f.playCount === 0)) {
        this.springType = 'spring';
      } else if (!landlordWon && landlord.playCount <= 1) {
        this.springType = 'anti_spring';
      }
    }

    if (this.springType) {
      this._addEvent({
        type: 'DDZ_SPRING',
        seat: winnerSeat,
        springType: this.springType,
      });
    }

    const baseScore = Number(this.rules.baseScore) || 1;
    const deltas = [0, 0, 0];
    const farmerMultipliers = {};

    for (const p of this.players) {
      if (p.seat === this.landlordSeat) continue;
      const mult = this._effectiveMultiplierForFarmer(p.seat);
      farmerMultipliers[p.seat] = mult;
      const amount = baseScore * mult;
      if (landlordWon) {
        deltas[p.seat] -= amount;
        deltas[this.landlordSeat] += amount;
      } else {
        deltas[p.seat] += amount;
        deltas[this.landlordSeat] -= amount;
      }
    }

    this.roundDeltas = deltas;
    for (const p of this.players) {
      p.hasWon = landlordWon ? p.seat === this.landlordSeat : p.seat !== this.landlordSeat;
    }

    const notes = [];
    const bidPart =
      this.rules.bidMode === 'score'
        ? `叫分 ${this.highestBid} 分`
        : this.robCount > 0
          ? `抢地主 ${this.robCount} 次（×${2 ** this.robCount}）`
          : '直接叫地主';
    notes.push(
      `${bidPart} · 公共倍数 ×${this.getPublicMultiplier()}${
        this.bombCount + this.rocketCount > 0
          ? `（炸弹 ${this.bombCount} 个${this.rocketCount > 0 ? `，王炸 ${this.rocketCount} 个` : ''}）`
          : ''
      }`
    );
    if (this.springType === 'spring') {
      notes.push('🌸 触发【春天】！（农民一张未出，倍数 ×2）');
    } else if (this.springType === 'anti_spring') {
      notes.push('⚡ 触发【反春天】！（地主仅出一手，倍数 ×2）');
    }
    if (this.rules.allowDouble) {
      const doubledSeats = this.players.filter((p) => p.doubled).map((p) => `座位${p.seat + 1}`);
      if (doubledSeats.length > 0) {
        notes.push(`🔥 加倍玩家：${doubledSeats.join('、')}`);
      }
    }

    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason: this.endReason,
      winnerSeat,
      landlordSeat: this.landlordSeat,
      landlordWon,
      bidMode: this.rules.bidMode,
      bidScore: this.highestBid,
      robCount: this.robCount,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: this.springType,
      baseScore,
      publicMultiplier: this.getPublicMultiplier(),
      farmerMultipliers,
      bottomCards: [...this.bottomCards],
      deltas: [...deltas],
      nextDealerSeat: this.nextDealerSeat,
      notes,
      players: this.players.map((p) => {
        const bombsPlayed = p.playedHistory.filter(
          (h) => h.pattern?.type === 'BOMB' || h.pattern?.type === 'ROCKET'
        ).length;
        return {
          seat: p.seat,
          role: p.role,
          bid: p.bid,
          doubled: Boolean(p.doubled),
          hasWon: p.hasWon,
          remainingCount: p.hand.length,
          hand: [...p.hand],
          playCount: p.playCount,
          bombsPlayed,
          handType: this._formatPlayerHandType(p, winnerSeat),
          delta: deltas[p.seat],
        };
      }),
    };

    this._addEvent({
      type: 'DDZ_FINISH',
      seat: winnerSeat,
      landlordWon,
      springType: this.springType,
      multiplier: this.getPublicMultiplier(),
    });
  }

  abortRound(endReason = 'ended_early') {
    if (this.phase === 'FINISHED' && this.settlement) {
      return this.settlement;
    }
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.endReason = endReason;
    this.roundDeltas = [0, 0, 0];
    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason,
      winnerSeat: null,
      landlordSeat: this.landlordSeat,
      landlordWon: null,
      bidMode: this.rules.bidMode,
      bidScore: this.highestBid,
      robCount: this.robCount,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: null,
      baseScore: Number(this.rules.baseScore) || 1,
      publicMultiplier: this.getPublicMultiplier(),
      farmerMultipliers: {},
      bottomCards: [...this.bottomCards],
      deltas: [0, 0, 0],
      nextDealerSeat: this.nextDealerSeat,
      notes: ['本局提前结束，未完成小局作废'],
      players: this.players.map((p) => {
        const bombsPlayed = p.playedHistory.filter(
          (h) => h.pattern?.type === 'BOMB' || h.pattern?.type === 'ROCKET'
        ).length;
        return {
          seat: p.seat,
          role: p.role,
          bid: p.bid,
          doubled: Boolean(p.doubled),
          hasWon: false,
          remainingCount: p.hand.length,
          hand: [...p.hand],
          playCount: p.playCount,
          bombsPlayed,
          handType: this._formatPlayerHandType(p, null),
          delta: 0,
        };
      }),
    };
    return this.settlement;
  }

  _formatPlayerHandType(p, winnerSeat) {
    const bombsPlayed = p.playedHistory.filter(
      (h) => h.pattern?.type === 'BOMB' || h.pattern?.type === 'ROCKET'
    ).length;
    const lastEntry = p.playedHistory[p.playedHistory.length - 1];
    const lastDesc = lastEntry?.pattern ? describePattern(lastEntry.pattern) : '';
    const bombSuffix = bombsPlayed > 0 ? ` · 炸弹×${bombsPlayed}` : '';
    if (p.seat === winnerSeat && p.hand.length === 0) {
      return `出完获胜${lastDesc ? `（收尾：${lastDesc}）` : ''}${bombSuffix}`;
    }
    const remPat = p.hand.length > 0 ? classifyHand(p.hand, this.rules) : null;
    const remDesc = remPat ? `（可一手出：${describePattern(remPat)}）` : '';
    if (p.hasWon) {
      return `阵营胜 · 余${p.hand.length}张${remDesc}${bombSuffix}`;
    }
    return `余${p.hand.length}张${remDesc} · 出${p.playCount}手${bombSuffix}`;
  }

  /** 供后台持久化对局记录使用的完整快照 */
  getRecordSummary() {
    const base = this.settlement || {};
    const winner =
      this.winnerSeat !== null && this.winnerSeat !== undefined
        ? this.players[this.winnerSeat]
        : null;
    const winLast = winner?.playedHistory?.at(-1) || null;
    const winningPlay = winLast
      ? {
          seat: this.winnerSeat,
          cards: [...winLast.cards],
          description: winLast.pattern ? describePattern(winLast.pattern) : '',
        }
      : null;
    return {
      ...base,
      dealerSeat: this.dealerSeat,
      winningPlay,
      players: (base.players || []).map((sp) => {
        const p = this.players[sp.seat];
        return {
          ...sp,
          initialHand: [...(p?.initialHand || [])],
          playCount: p?.playCount || 0,
          playedHistory: (p?.playedHistory || []).map((h) => ({
            cards: [...h.cards],
            type: h.pattern?.type || '',
            name: h.pattern?.name || '',
            description: h.pattern ? describePattern(h.pattern) : '',
          })),
        };
      }),
    };
  }

  getValidActionsForSeat(seat) {
    if (this.phase === 'FINISHED') return [];
    if (this.phase === 'BIDDING') {
      if (seat !== this.currentTurnSeat) return [];
      if (this.rules.bidMode === 'score') {
        const acts = [{ type: 'PASS_BID' }];
        for (let s = this.highestBid + 1; s <= 3; s += 1) {
          acts.push({ type: 'BID', score: s });
        }
        return acts;
      }
      if (this.subPhase === 'CALL_LANDLORD') {
        return [{ type: 'PASS_BID' }, { type: 'CALL' }];
      }
      return [{ type: 'PASS_BID' }, { type: 'ROB' }];
    }
    if (this.phase === 'DOUBLING') {
      if (this.players[seat]?.doubled !== null) return [];
      return [{ type: 'NO_DOUBLE' }, { type: 'DOUBLE' }];
    }
    if (this.phase === 'PLAYING') {
      if (seat !== this.currentTurnSeat) return [];
      const isFreeLead = !this.lastPlay || this.lastPlay.seat === seat;
      const acts = [{ type: 'PLAY' }];
      if (!isFreeLead) acts.push({ type: 'PASS' });
      return acts;
    }
    return [];
  }

  _buildView(viewerSeat, isAdmin) {
    const showAllHands = isAdmin || this.phase === 'FINISHED';
    const isMyTurnPlaying =
      !isAdmin &&
      this.phase === 'PLAYING' &&
      this.currentTurnSeat === viewerSeat &&
      viewerSeat >= 0 &&
      viewerSeat < this.playerCount;

    let playHints = [];
    let canBeatLastPlay = true;
    if (isMyTurnPlaying) {
      const target = this.lastPlay && this.lastPlay.seat !== viewerSeat ? this.lastPlay.pattern : null;
      const moves = findBeatingMoves(this.players[viewerSeat].hand, target, this.rules);
      playHints = moves.slice(0, 24).map((m) => ({
        cards: m.cards,
        type: m.pattern.type,
        description: describePattern(m.pattern),
      }));
      canBeatLastPlay = target ? playHints.length > 0 : true;
    }

    return {
      variantId: this.variantId,
      category: this.category,
      tableLayout: this.tableLayout,
      playerCount: this.playerCount,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      subPhase: this.subPhase,
      bidMode: this.rules.bidMode,
      currentTurnSeat: this.currentTurnSeat,
      landlordSeat: this.landlordSeat,
      callerSeat: this.callerSeat,
      lastClaimSeat: this.lastClaimSeat,
      robCount: this.robCount,
      highestBid: this.highestBid,
      highestBidder: this.highestBidder,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: this.springType,
      multiplier: this.getPublicMultiplier(),
      remainingWall: this.remainingWall,
      bottomRevealed: this.bottomRevealed || isAdmin,
      bottomCards: this.bottomRevealed || isAdmin ? [...this.bottomCards] : null,
      bottomCardCount: this.bottomCards.length,
      lastPlay: this.lastPlay
        ? {
            seat: this.lastPlay.seat,
            cards: [...this.lastPlay.cards],
            pattern: { ...this.lastPlay.pattern },
            description: describePattern(this.lastPlay.pattern),
          }
        : null,
      roundDeltas: [...this.roundDeltas],
      rules: this.rules,
      validActions: isAdmin ? [] : this.getValidActionsForSeat(viewerSeat),
      playHints,
      canBeatLastPlay,
      players: this.players.map((p) => {
        const revealHand = showAllHands || p.seat === viewerSeat;
        return {
          seat: p.seat,
          role: p.role,
          bid: p.bid,
          doubled: p.doubled,
          handCount: p.hand.length,
          hand: revealHand ? [...p.hand] : null,
          lastAction: p.lastAction
            ? {
                ...p.lastAction,
                ...(p.lastAction.cards ? { cards: [...p.lastAction.cards] } : {}),
                ...(p.lastAction.pattern ? { description: describePattern(p.lastAction.pattern) } : {}),
              }
            : null,
          playCount: p.playCount,
          hasWon: p.hasWon,
        };
      }),
      events: this.events.slice(-25),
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
