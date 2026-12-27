import {
  ALL_54_CARDS,
  CARD_DECKS,
  RANK_ORDER_DOUDIZHU,
  cardLabel,
  createCardDeck,
  isValidCard,
  shuffleCards,
  sortCards,
} from '../../cards.js';
import {
  classifyHand,
  describePattern,
  findBeatingMoves,
} from '../doudizhu/patterns.js';

export const DEFAULT_DOUDIZHU4_ALLY_RULES = Object.freeze({
  bidMode: 'rob', // 'rob' (叫/抢地主，默认) | 'score' (1/2/3 分)
  baseScore: 1,
  maxMultiplier: 64,
  allowSoloCall: true, // 允许地主自选独打 1v3（倍数 ×2）或喊自己手牌暗独打
  allowFourWithTwo: 'both', // 'both' | 'singles_only' | 'none'
  allowDouble: false,
  enableSpring: true,
  totalRounds: 8,
  turnTimeoutSec: 30,
});

const MAX_AUTO_REDEAL = 3;

/**
 * 四人单副牌·找朋友斗地主单局状态机。
 *
 * 规则要点：
 *   - 使用一副标准 54 张扑克牌（含大小王），4 人开局：每人发 12 张，留 6 张底牌（地主拿底牌后 18 张）。
 *   - 阶段流转：
 *       BIDDING（叫/抢地主或叫分）
 *       -> CALL_ALLY（地主喊一张牌找队友，或选择独打 1v3 倍数 ×2）
 *       -> DOUBLING（可选，四家同时选加倍/不加倍）
 *       -> PLAYING（地主先出，3 家连过由上手自由领出；谁打出盟友牌即全桌揭晓队友身份）
 *       -> FINISHED（2v2 阵营对决或 1v3 独打对决，严格零和结算）。
 *   - 严格隐私防作弊：盟友牌打出前，除盟友本人和管理员上帝视角外，其他玩家无法得知谁是暗队友。
 */
export class DouDizhu4AllyRound {
  static variantId = 'doudizhu4_ally';

  constructor(options = {}) {
    this.variantId = DouDizhu4AllyRound.variantId;
    this.category = 'poker';
    this.tableLayout = 'doudizhu';
    this.playerCount = 4;
    this.rules = { ...DEFAULT_DOUDIZHU4_ALLY_RULES, ...(options.rules || {}) };
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % 4 + 4) % 4;
    this.roundNumber = Number(options.roundNumber) || 1;
    this._customDeck = Array.isArray(options.deck) && options.deck.length === 54 ? [...options.deck] : null;

    this.redealCount = 0;
    this.events = [];
    this.roundDeltas = [0, 0, 0, 0];
    this.endReason = null;
    this.settlement = null;
    this.nextDealerSeat = (this.dealerSeat + 1) % 4;

    this._dealNewCards(this._customDeck);
  }

  get remainingWall() {
    if (this.phase === 'BIDDING') return this.bottomCards.length;
    return this.players.reduce((sum, p) => sum + p.hand.length, 0);
  }

  _dealNewCards(presetDeck = null) {
    this.deck = presetDeck ? [...presetDeck] : shuffleCards(createCardDeck(CARD_DECKS.STANDARD_54));
    this.players = Array.from({ length: 4 }, (_, seat) => {
      const hand = sortCards(this.deck.slice(seat * 12, seat * 12 + 12), { descending: true });
      return {
        seat,
        initialHand: [...hand],
        hand,
        role: null, // 'landlord' | 'ally' | 'farmer'
        bid: null,
        passedCall: false,
        doubled: null,
        playCount: 0,
        lastAction: null,
        playedHistory: [],
        hasWon: false,
      };
    });

    this.bottomCards = sortCards(this.deck.slice(48, 54), { descending: true });
    this.bottomRevealed = false;
    this.landlordSeat = null;

    // 找朋友核心状态
    this.allyCard = null; // 指定的盟友牌编码（如 'SA', 'RJ'），明牌独打时为 null
    this.allySeat = null; // 实际持有盟友牌的座位（独打时等于 landlordSeat）
    this.isSolo = false; // 地主是否 1v3 独打
    this.allyRevealed = false; // 盟友身份是否已全桌公开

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
    this.springType = null;
    this.lastPlay = null;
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
    if (this.events.length > 80) this.events.shift();
  }

  getBidMultiplier() {
    if (this.rules.bidMode === 'score') {
      return Math.max(1, this.highestBid || 1);
    }
    return 2 ** this.robCount;
  }

  /** 对外公开的公共倍数（暗独打在揭晓前不提前泄露 ×2 倍数） */
  getPublicMultiplier({ revealSecretSolo = false } = {}) {
    const bidMult = this.getBidMultiplier();
    const bombFactor = 2 ** (this.bombCount + this.rocketCount);
    const springFactor = this.springType ? 2 : 1;
    const showSolo = this.isSolo && (revealSecretSolo || this.allyRevealed || this.phase === 'FINISHED');
    const soloFactor = showSolo ? 2 : 1;
    const raw = bidMult * bombFactor * springFactor * soloFactor;
    const cap = Number(this.rules.maxMultiplier) || 0;
    return cap > 0 ? Math.min(cap, raw) : raw;
  }

  _cappedPairMultiplier(seatA, seatB) {
    const bidMult = this.getBidMultiplier();
    const bombFactor = 2 ** (this.bombCount + this.rocketCount);
    const springFactor = this.springType ? 2 : 1;
    const soloFactor = this.isSolo ? 2 : 1;
    const dA = this.players[seatA]?.doubled ? 2 : 1;
    const dB = this.players[seatB]?.doubled ? 2 : 1;
    const raw = bidMult * bombFactor * springFactor * soloFactor * dA * dB;
    const cap = Number(this.rules.maxMultiplier) || 0;
    return cap > 0 ? Math.min(cap, raw) : raw;
  }

  getPendingSeats() {
    if (this.phase === 'FINISHED') return [];
    if (this.phase === 'BIDDING') return [this.currentTurnSeat];
    if (this.phase === 'CALL_ALLY') return [this.landlordSeat];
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
    if (this.phase === 'CALL_ALLY') {
      return this._handleCallAllyAction(seat, action);
    }
    if (this.phase === 'DOUBLING') {
      return this._handleDoubleAction(seat, action);
    }
    if (this.phase === 'PLAYING') {
      return this._handlePlayAction(seat, action);
    }
    return { ok: false, error: '当前阶段不可操作' };
  }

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

        if (this.biddersDone >= 4) {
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

        this.currentTurnSeat = (seat + 1) % 4;
        return { ok: true };
      }

      if (action.type === 'CALL') {
        player.bid = 1;
        player.lastAction = { type: 'BID', action: 'call' };
        this.callerSeat = seat;
        this.lastClaimSeat = seat;
        this.robCount = 0;
        this._addEvent({ type: 'DDZ_BID', seat, bidMode: 'rob', action: 'call' });

        this.robQueue = [];
        const remainingCallers = 3 - this.biddersDone;
        for (let k = 1; k <= remainingCallers; k += 1) {
          this.robQueue.push((seat + k) % 4);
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

    if (seat === this.callerSeat) {
      this._assignLandlord(this.lastClaimSeat);
      return { ok: true };
    }

    if (this.robQueue.length > 0) {
      this.currentTurnSeat = this.robQueue.shift();
      return { ok: true };
    }

    if (this.robCount > 0) {
      this.currentTurnSeat = this.callerSeat;
    } else {
      this._assignLandlord(this.callerSeat);
    }
    return { ok: true };
  }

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

    if (this.biddersDone >= 4) {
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

    this.currentTurnSeat = (seat + 1) % 4;
    return { ok: true };
  }

  _assignLandlord(landlordSeat, { forced = false } = {}) {
    this.landlordSeat = landlordSeat;
    this.bottomRevealed = true;

    for (const p of this.players) {
      p.role = p.seat === landlordSeat ? 'landlord' : null;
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

    // 进入地主喊队友阶段
    this.phase = 'CALL_ALLY';
    this.subPhase = 'PICK_ALLY_CARD';
    this.currentTurnSeat = landlordSeat;
  }

  _handleCallAllyAction(seat, action) {
    if (seat !== this.landlordSeat) {
      return { ok: false, error: '只有地主可以喊队友' };
    }
    if (action.type !== 'CALL_ALLY') {
      return { ok: false, error: '请指定一张盟友牌或选择独打' };
    }

    const landlord = this.players[this.landlordSeat];

    // 明牌独打（1v3 ×2）
    if (action.solo === true) {
      if (!this.rules.allowSoloCall) {
        return { ok: false, error: '当前房间规则未开启独打，请指定一张不在手里的牌喊队友' };
      }
      this.allyCard = null;
      this.allySeat = this.landlordSeat;
      this.isSolo = true;
      this.allyRevealed = true;
      for (const p of this.players) {
        p.role = p.seat === this.landlordSeat ? 'landlord' : 'farmer';
      }
      this._addEvent({
        type: 'DDZ_ALLY_CALLED',
        seat: this.landlordSeat,
        card: null,
        solo: true,
        multiplier: this.getPublicMultiplier(),
      });
      this._afterAllyChosen();
      return { ok: true };
    }

    const card = String(action.card || '').trim();
    if (!isValidCard(card) || !ALL_54_CARDS.includes(card)) {
      return { ok: false, error: '请选择一张合法的扑克牌作为盟友牌' };
    }

    const landlordHasCard = landlord.hand.includes(card);
    if (landlordHasCard && !this.rules.allowSoloCall) {
      return { ok: false, error: '当前规则禁独打，不能喊自己手里已有的牌' };
    }

    const holder = this.players.find((p) => p.hand.includes(card));
    if (!holder) {
      return { ok: false, error: '牌局中找不到该盟友牌' };
    }

    this.allyCard = card;
    this.allySeat = holder.seat;
    this.isSolo = holder.seat === this.landlordSeat;
    this.allyRevealed = false; // 暗庄悬念，打出该牌时才全桌揭晓

    for (const p of this.players) {
      if (p.seat === this.landlordSeat) p.role = 'landlord';
      else if (p.seat === this.allySeat) p.role = 'ally';
      else p.role = 'farmer';
    }

    this._addEvent({
      type: 'DDZ_ALLY_CALLED',
      seat: this.landlordSeat,
      card,
      cardLabel: cardLabel(card),
      solo: false, // 即使暗喊自己手里牌，也不提前暴露给全桌
    });

    this._afterAllyChosen();
    return { ok: true };
  }

  _afterAllyChosen() {
    if (this.rules.allowDouble) {
      this.phase = 'DOUBLING';
      this.subPhase = 'DOUBLE_CHOICE';
      this.currentTurnSeat = this.landlordSeat;
    } else {
      for (const p of this.players) p.doubled = false;
      this.phase = 'PLAYING';
      this.subPhase = 'LEAD';
      this.currentTurnSeat = this.landlordSeat;
    }
  }

  _handleDoubleAction(seat, action) {
    const player = this.players[seat];
    if (player.doubled !== null) {
      return { ok: false, error: '您已选择过是否加倍' };
    }
    let doubled;
    if (action.type === 'DOUBLE') doubled = true;
    else if (action.type === 'NO_DOUBLE') doubled = false;
    else return { ok: false, error: '当前为加倍选择阶段' };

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

      const nextSeat = (seat + 1) % 4;
      if (this.passCount >= 3 || nextSeat === this.lastPlay.seat) {
        const leaderSeat = this.lastPlay.seat;
        this.lastPlay = null;
        this.passCount = 0;
        this.currentTurnSeat = leaderSeat;
        this.subPhase = 'LEAD';
        for (const p of this.players) p.lastAction = null;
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

    if (pattern.type === 'BOMB') this.bombCount += 1;
    else if (pattern.type === 'ROCKET') this.rocketCount += 1;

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

    // 若本手包含盟友牌且此前未公开 -> 立刻全桌揭晓身份！
    if (!this.allyRevealed && this.allyCard && playSet.has(this.allyCard)) {
      this.allyRevealed = true;
      this._addEvent({
        type: 'DDZ_ALLY_REVEALED',
        seat,
        card: this.allyCard,
        cardLabel: cardLabel(this.allyCard),
        isSolo: this.isSolo,
        multiplier: this.getPublicMultiplier(),
      });
    }

    if (player.hand.length === 0) {
      this._finishRound(seat);
      return { ok: true };
    }

    const nextSeat = (seat + 1) % 4;
    this.players[nextSeat].lastAction = null;
    this.currentTurnSeat = nextSeat;
    this.subPhase = 'FOLLOW';
    return { ok: true };
  }

  _finishRound(winnerSeat) {
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.winnerSeat = winnerSeat;
    this.allyRevealed = true;

    const landlordTeamSeats = this.isSolo ? [this.landlordSeat] : [this.landlordSeat, this.allySeat];
    const farmerTeamSeats = this.players
      .filter((p) => !landlordTeamSeats.includes(p.seat))
      .map((p) => p.seat);

    const landlordWon = landlordTeamSeats.includes(winnerSeat);
    this.endReason = landlordWon ? 'landlord_win' : 'farmer_win';

    this.springType = null;
    if (this.rules.enableSpring) {
      const farmers = farmerTeamSeats.map((s) => this.players[s]);
      const landlord = this.players[this.landlordSeat];
      const ally = !this.isSolo ? this.players[this.allySeat] : null;
      if (landlordWon && farmers.every((f) => f.playCount === 0)) {
        this.springType = 'spring';
      } else if (!landlordWon && landlord.playCount <= 1 && (!ally || ally.playCount === 0)) {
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
    const deltas = [0, 0, 0, 0];

    // 严格零和配对结算：
    //   - 2v2: 胜方 2 人与负方 2 人两两对决（共 4 组，均等支持个人加倍且保持整洁整数零和）
    //   - 1v3 独打 (×2): 地主与 3 位农民逐一结算
    const winners = landlordWon ? landlordTeamSeats : farmerTeamSeats;
    const losers = landlordWon ? farmerTeamSeats : landlordTeamSeats;

    for (const w of winners) {
      for (const l of losers) {
        const mult = this._cappedPairMultiplier(w, l);
        const amt = baseScore * mult;
        deltas[w] += amt;
        deltas[l] -= amt;
      }
    }

    this.roundDeltas = deltas;
    for (const p of this.players) {
      p.hasWon = winners.includes(p.seat);
    }

    const notes = [];
    const bidPart =
      this.rules.bidMode === 'score'
        ? `叫分 ${this.highestBid} 分`
        : this.robCount > 0
          ? `抢地主 ${this.robCount} 次（×${2 ** this.robCount}）`
          : '直接叫地主';
    const allyDesc = this.isSolo
      ? `🔥 1v3 独打（倍数 ×2${this.allyCard ? ` · 暗喊己牌 ${cardLabel(this.allyCard)}` : ''}）`
      : `🤝 2v2 找朋友：盟友牌 ${cardLabel(this.allyCard)}（队友：座位${this.allySeat + 1}）`;
    notes.push(allyDesc);
    notes.push(
      `${bidPart} · 公共倍数 ×${this.getPublicMultiplier({ revealSecretSolo: true })}${
        this.bombCount + this.rocketCount > 0
          ? `（炸弹 ${this.bombCount} 个${this.rocketCount > 0 ? `，王炸 ${this.rocketCount} 个` : ''}）`
          : ''
      }`
    );
    if (this.springType === 'spring') {
      notes.push('🌸 触发【春天】！（农民阵营一张未出，倍数 ×2）');
    } else if (this.springType === 'anti_spring') {
      notes.push('⚡ 触发【反春天】！（地主阵营仅出一手，倍数 ×2）');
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
      allyMode: true,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason: this.endReason,
      winnerSeat,
      landlordSeat: this.landlordSeat,
      allySeat: this.allySeat,
      allyCard: this.allyCard,
      isSolo: this.isSolo,
      landlordWon,
      bidMode: this.rules.bidMode,
      bidScore: this.highestBid,
      robCount: this.robCount,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: this.springType,
      baseScore,
      publicMultiplier: this.getPublicMultiplier({ revealSecretSolo: true }),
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
      isSolo: this.isSolo,
      allySeat: this.allySeat,
      springType: this.springType,
      multiplier: this.getPublicMultiplier({ revealSecretSolo: true }),
    });
  }

  abortRound(endReason = 'ended_early') {
    if (this.phase === 'FINISHED' && this.settlement) return this.settlement;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.endReason = endReason;
    this.allyRevealed = true;
    this.roundDeltas = [0, 0, 0, 0];
    this.settlement = {
      variantId: this.variantId,
      category: this.category,
      allyMode: true,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      endReason,
      winnerSeat: null,
      landlordSeat: this.landlordSeat,
      allySeat: this.allySeat,
      allyCard: this.allyCard,
      isSolo: this.isSolo,
      landlordWon: null,
      bidMode: this.rules.bidMode,
      bidScore: this.highestBid,
      robCount: this.robCount,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: null,
      baseScore: Number(this.rules.baseScore) || 1,
      publicMultiplier: this.getPublicMultiplier(),
      bottomCards: [...this.bottomCards],
      deltas: [0, 0, 0, 0],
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
    if (this.phase === 'CALL_ALLY') {
      if (seat !== this.landlordSeat) return [];
      return [{ type: 'CALL_ALLY', allowSolo: Boolean(this.rules.allowSoloCall) }];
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

  _buildAllyRecommendations() {
    if (this.landlordSeat === null) return [];
    const landlordSet = new Set(this.players[this.landlordSeat].hand);
    const missing = ALL_54_CARDS.filter((c) => !landlordSet.has(c));
    return sortCards(missing, { rankOrder: RANK_ORDER_DOUDIZHU, descending: true }).slice(0, 6);
  }

  _buildView(viewerSeat, isAdmin) {
    const showAllHands = isAdmin || this.phase === 'FINISHED';
    const revealAllyInfo = isAdmin || this.allyRevealed || this.phase === 'FINISHED';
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

    const allyRecommendations =
      !isAdmin && this.phase === 'CALL_ALLY' && viewerSeat === this.landlordSeat
        ? this._buildAllyRecommendations()
        : [];

    const visibleAllySeat = revealAllyInfo
      ? this.allySeat
      : viewerSeat === this.allySeat
        ? this.allySeat
        : null;

    const visibleIsSolo = revealAllyInfo
      ? this.isSolo
      : viewerSeat === this.landlordSeat
        ? this.isSolo
        : false;

    return {
      variantId: this.variantId,
      category: this.category,
      tableLayout: this.tableLayout,
      playerCount: this.playerCount,
      isDoubleDeck: false,
      allyMode: true,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      subPhase: this.subPhase,
      bidMode: this.rules.bidMode,
      currentTurnSeat: this.currentTurnSeat,
      landlordSeat: this.landlordSeat,
      allyCard: this.allyCard,
      allyCardLabel: this.allyCard ? cardLabel(this.allyCard) : null,
      allySeat: visibleAllySeat,
      allyRevealed: this.allyRevealed,
      isSolo: visibleIsSolo,
      allowSoloCall: Boolean(this.rules.allowSoloCall),
      allyRecommendations,
      callerSeat: this.callerSeat,
      lastClaimSeat: this.lastClaimSeat,
      robCount: this.robCount,
      highestBid: this.highestBid,
      highestBidder: this.highestBidder,
      bombCount: this.bombCount,
      rocketCount: this.rocketCount,
      springType: this.springType,
      multiplier: this.getPublicMultiplier({ revealSecretSolo: isAdmin }),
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
        let visibleRole = null;
        if (this.landlordSeat !== null) {
          if (p.seat === this.landlordSeat) {
            visibleRole = 'landlord';
          } else if (revealAllyInfo) {
            visibleRole = p.role;
          } else if (p.seat === viewerSeat && p.seat === this.allySeat) {
            visibleRole = 'ally';
          } else if (this.phase !== 'BIDDING' && this.phase !== 'CALL_ALLY') {
            visibleRole = 'unknown';
          }
        }
        return {
          seat: p.seat,
          role: visibleRole,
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
