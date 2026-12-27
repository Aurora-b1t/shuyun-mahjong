import crypto from 'node:crypto';
import {
  SUITS,
  SUIT_NAMES,
  ALL_TILES,
  TILE_KIND_COUNT,
  TILE_SETS,
  codeToId,
  tileSuit,
  tileLabel,
  createDeck,
  shuffleDeck,
  sortHand,
  countsFromTiles,
} from '../../tiles.js';
import { evaluateHu, getTingOptions, getDiscardTingHints } from './scoring.js';

export const DEFAULT_GAME_RULES = {
  baseScore: 1,
  maxFan: 4,
  swapThree: true,
  zimoMode: 'add_fan', // 'add_fan' | 'add_base'
  dianGangHuaMode: 'dian_pao', // 'dian_pao' | 'zi_mo'
  totalRounds: 8,
  turnTimeoutSec: 30,
};

const SWAP_DIR_LABELS = {
  ccw: '逆时针换牌（传给下家）',
  cw: '顺时针换牌（传给上家）',
  across: '对家互换',
};

/**
 * 四川麻将（血战到底）单局状态机。
 *
 * 实现了房间层依赖的通用 Round 接口（见 variants/index.js 中的 MahjongRound typedef）：
 *   phase / subPhase / settlement / nextDealerSeat / remainingWall
 *   getPendingSeats() / performAction() / getPlayerView() / getAdminView() / abortRound()
 * 以及川麻特有的 submitSwapThree() / submitDingQue()。
 */
export class SichuanMahjongRound {
  static variantId = 'sichuan';

  constructor(options = {}) {
    this.variantId = SichuanMahjongRound.variantId;
    this.playerCount = 4;
    this.rules = { ...DEFAULT_GAME_RULES, ...(options.rules || {}) };
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % 4 + 4) % 4;
    this.roundNumber = Number(options.roundNumber) || 1;
    this.deck = options.deck ? [...options.deck] : shuffleDeck(createDeck(TILE_SETS.SICHUAN));
    this.wallCursor = 0;

    this.players = Array.from({ length: 4 }, (_, seat) => ({
      seat,
      hand: [],
      melds: [],
      discards: [],
      voidSuit: null,
      hasWon: false,
      winOrder: null,
      winInfo: null,
      passedHuMaxFan: null,
      lastDrawnTile: null,
    }));

    // Deal 14 to dealer, 13 to others
    for (let i = 0; i < 4; i += 1) {
      const seat = (this.dealerSeat + i) % 4;
      const count = seat === this.dealerSeat ? 14 : 13;
      this.players[seat].hand = sortHand(this.deck.slice(this.wallCursor, this.wallCursor + count));
      this.wallCursor += count;
    }

    this.phase = this.rules.swapThree ? 'SWAP_THREE' : 'DING_QUE';
    this.subPhase = null;
    this.currentTurnSeat = this.dealerSeat;
    this.turnDirection = 1; // 1 = 逆时针, -1 = 顺时针
    this.turnCount = 0;
    this.winCounter = 0;
    this.lastActionWasGang = false;
    this.lastGangEntry = null;
    this.nextGangId = 1;
    this.gangLedger = [];
    this.roundDeltas = [0, 0, 0, 0];
    this.events = [];
    this.swapSubmissions = [null, null, null, null];
    this.swapResult = null;
    this.dingQueSubmissions = [null, null, null, null];
    this.pendingClaim = null;
    this.endReason = null;
    this.settlement = null;
    this.nextDealerSeat = this.dealerSeat;
    this.lastDiscard = null;
    this.claimedHuTiles = [];
  }

  get remainingWall() {
    return Math.max(0, this.deck.length - this.wallCursor);
  }

  get activeSeats() {
    return this.players.filter((p) => !p.hasWon).map((p) => p.seat);
  }

  _addEvent(ev) {
    this.events.push({ ...ev, ts: Date.now() });
    if (this.events.length > 60) {
      this.events.shift();
    }
  }

  _transfer(fromSeat, toSeat, amount) {
    if (fromSeat === toSeat || amount === 0) return;
    this.roundDeltas[fromSeat] -= amount;
    this.roundDeltas[toSeat] += amount;
  }

  _visibleCountsForSeat(viewerSeat) {
    const counts = new Int8Array(TILE_KIND_COUNT);
    // Count viewer's own hand
    if (viewerSeat >= 0 && viewerSeat < 4) {
      const hand = this.players[viewerSeat].hand;
      for (const t of hand) {
        const id = codeToId(t);
        if (id >= 0) counts[id] += 1;
      }
    }
    // Count claimed tiles taken via DianPao / QiangGang Hu
    for (const t of this.claimedHuTiles) {
      const id = codeToId(t);
      if (id >= 0) counts[id] += 1;
    }
    // Count all melds and discards on the table
    for (const p of this.players) {
      for (const m of p.melds) {
        const id = codeToId(m.tile);
        if (id >= 0) counts[id] += m.type === 'PENG' ? 3 : 4;
      }
      for (const t of p.discards) {
        const id = codeToId(t);
        if (id >= 0) counts[id] += 1;
      }
      // Won players' concealed hands are public once they win
      if (p.hasWon && p.seat !== viewerSeat && p.winInfo) {
        for (const t of p.winInfo.concealedHand) {
          const id = codeToId(t);
          if (id >= 0) counts[id] += 1;
        }
        if (p.winInfo.isZimo && p.winInfo.winTile) {
          const id = codeToId(p.winInfo.winTile);
          if (id >= 0) counts[id] += 1;
        }
      }
    }
    return counts;
  }

  _removeTilesFromHand(seat, tilesToRemove) {
    const hand = [...this.players[seat].hand];
    for (const tile of tilesToRemove) {
      const idx = hand.indexOf(tile);
      if (idx === -1) return null;
      hand.splice(idx, 1);
    }
    this.players[seat].hand = sortHand(hand, this.players[seat].voidSuit);
    this.players[seat].lastDrawnTile = null;
    return true;
  }

  _hasActiveDrawnTile(pl) {
    return Boolean(
      this.phase === 'PLAYING' &&
      !pl.hasWon &&
      pl.lastDrawnTile &&
      this.currentTurnSeat === pl.seat &&
      this.subPhase === 'TURN_ACTION'
    );
  }

  _formatDisplayHand(pl) {
    if (this._hasActiveDrawnTile(pl)) {
      const copy = [...pl.hand];
      const idx = copy.lastIndexOf(pl.lastDrawnTile);
      if (idx !== -1) {
        copy.splice(idx, 1);
        return [...sortHand(copy, pl.voidSuit), pl.lastDrawnTile];
      }
    }
    return sortHand(pl.hand, pl.voidSuit);
  }

  _hasTilesInHand(seat, tiles) {
    const counts = countsFromTiles(this.players[seat].hand);
    for (const t of tiles) {
      const id = codeToId(t);
      if (id < 0 || counts[id] <= 0) return false;
      counts[id] -= 1;
    }
    return true;
  }

  _allMeldsCount() {
    return this.players.reduce((s, p) => s + p.melds.length, 0);
  }

  // ---- 扩展钩子（供派生玩法覆盖，默认即标准川麻行为） ----

  _seatAtOffset(baseSeat, offset) {
    return (((baseSeat + offset * this.turnDirection) % 4) + 4) % 4;
  }

  /** 额外传给 evaluateHu / 听牌枚举的上下文，例如 { extraPatterns(shape) { return [...] } } */
  _huExtraContext(_seat = null) {
    return {};
  }

  /** 该座位生效的规则对象（允许派生玩法做按座位覆写，如个人封顶抬高） */
  _rulesForSeat(_seat = null) {
    return this.rules;
  }

  /** 是否允许该座位碰这张牌 */
  _canPeng(_seat, _tile) {
    return true;
  }

  /** 是否允许该座位杠这张牌 */
  _canGang(_seat, _gangType, _tile) {
    return true;
  }

  /** 单笔胡牌赔付金额修正钩子 */
  _huPaymentAmount(_payerSeat, _winnerSeat, baseAmount) {
    return baseAmount;
  }

  /** 每位付款人应付的杠钱：暗杠 2 倍、补杠 1 倍、点杠 2 倍底分 */
  _gangPayment(gangType) {
    const base = this.rules.baseScore;
    return gangType === 'BU_GANG' ? base : 2 * base;
  }

  /** 生命周期钩子：全部定缺完成进入 PLAYING */
  _onPlayingStarted() {}

  /** 生命周期钩子：某座位摸到回合牌并进入 TURN_ACTION 之后 */
  _onTurnDraw(_seat, _tile) {}

  /** 生命周期钩子：某座位打出一张牌加入牌河之后 */
  _onAfterDiscard(_seat, _tile) {}

  /** 生命周期钩子：某座位胡牌标记 hasWon = true 之后 */
  _onPlayerWon(_seat) {}

  /** 视图中是否向 viewerSeat 明牌展示 pl 的手牌 */
  _shouldRevealHand(pl, viewerSeat) {
    return pl.seat === viewerSeat || this.phase === 'FINISHED' || pl.hasWon;
  }

  _evalHu(handTiles, melds, context, seat = null) {
    const extra = this._huExtraContext(seat);
    const rules = extra.rules ? { ...this._rulesForSeat(seat), ...extra.rules } : this._rulesForSeat(seat);
    return evaluateHu(handTiles, melds, { ...extra, ...context, rules });
  }

  /**
   * 当前需要做出操作的座位（房间层据此调度人机、托管和超时）。
   * @returns {number[]}
   */
  getPendingSeats() {
    if (this.phase === 'FINISHED') return [];
    const seats = [0, 1, 2, 3];
    if (this.phase === 'SWAP_THREE') {
      return seats.filter((s) => this.swapSubmissions[s] === null);
    }
    if (this.phase === 'DING_QUE') {
      return seats.filter((s) => this.dingQueSubmissions[s] === null);
    }
    if (this.phase === 'PLAYING') {
      if (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') {
        return [this.currentTurnSeat];
      }
      if (this.subPhase === 'CLAIM_DISCARD' || this.subPhase === 'CLAIM_QIANG_GANG') {
        return seats.filter((s) => this.getValidActions(s).length > 0);
      }
    }
    return [];
  }

  // ---- Phase 1: 换三张 ----
  submitSwapThree(seat, tiles) {
    if (this.phase !== 'SWAP_THREE') {
      return { ok: false, error: '当前不在换三张阶段' };
    }
    if (seat < 0 || seat > 3) return { ok: false, error: '无效座位' };
    if (this.swapSubmissions[seat] !== null) {
      return { ok: false, error: '您已提交换三张' };
    }
    if (!Array.isArray(tiles) || tiles.length !== 3) {
      return { ok: false, error: '必须选择 3 张同花色的牌' };
    }
    const firstSuit = tileSuit(tiles[0]);
    if (!SUITS.includes(firstSuit) || tiles.some((t) => tileSuit(t) !== firstSuit)) {
      return { ok: false, error: '换三张必须选择同一花色' };
    }
    if (!this._hasTilesInHand(seat, tiles)) {
      return { ok: false, error: '手牌中没有选中的牌' };
    }

    this.swapSubmissions[seat] = [...tiles];
    this._addEvent({ type: 'SWAP_SUBMIT', seat });

    if (this.swapSubmissions.every((s) => s !== null)) {
      this._resolveSwapThree();
    }
    return { ok: true };
  }

  _resolveSwapThree() {
    const dirs = ['ccw', 'cw', 'across'];
    const dir = dirs[crypto.randomInt(0, dirs.length)];
    const shift = dir === 'ccw' ? 1 : dir === 'cw' ? 3 : 2;

    const sent = this.swapSubmissions.map((t) => [...t]);
    const receivedBySeat = Array(4).fill(null);

    for (let s = 0; s < 4; s += 1) {
      this._removeTilesFromHand(s, sent[s]);
    }
    for (let s = 0; s < 4; s += 1) {
      const target = (s + shift) % 4;
      receivedBySeat[target] = sent[s];
      this.players[target].hand = sortHand([...this.players[target].hand, ...sent[s]]);
    }

    this.swapResult = {
      direction: dir,
      directionLabel: SWAP_DIR_LABELS[dir],
      sentBySeat: sent,
      receivedBySeat,
    };

    this.phase = 'DING_QUE';
    this._addEvent({
      type: 'SWAP_DONE',
      direction: dir,
      directionLabel: SWAP_DIR_LABELS[dir],
    });
  }

  // ---- Phase 2: 定缺 ----
  submitDingQue(seat, suit) {
    if (this.phase !== 'DING_QUE') {
      return { ok: false, error: '当前不在定缺阶段' };
    }
    if (seat < 0 || seat > 3) return { ok: false, error: '无效座位' };
    if (this.dingQueSubmissions[seat] !== null) {
      return { ok: false, error: '您已完成定缺' };
    }
    if (!SUITS.includes(suit)) {
      return { ok: false, error: '无效定缺花色' };
    }

    this.dingQueSubmissions[seat] = suit;
    this._addEvent({ type: 'DING_QUE_SUBMIT', seat });

    if (this.dingQueSubmissions.every((s) => s !== null)) {
      for (let s = 0; s < 4; s += 1) {
        this.players[s].voidSuit = this.dingQueSubmissions[s];
        this.players[s].hand = sortHand(this.players[s].hand, this.players[s].voidSuit);
      }
      this.phase = 'PLAYING';
      this.subPhase = 'TURN_ACTION';
      this.currentTurnSeat = this.dealerSeat;
      this._addEvent({
        type: 'DING_QUE_DONE',
        voidSuits: this.players.map((p) => p.voidSuit),
      });
      this._onPlayingStarted();
    }

    return { ok: true };
  }

  // ---- Valid Actions & Discards ----
  getValidDiscards(seat) {
    const p = this.players[seat];
    if (!p || p.hasWon) return [];
    const voidTiles = p.voidSuit ? p.hand.filter((t) => tileSuit(t) === p.voidSuit) : [];
    const pool = voidTiles.length > 0 ? voidTiles : p.hand;
    return [...new Set(pool)];
  }

  _evalTurnHu(seat) {
    const p = this.players[seat];
    const isTianHu = this.turnCount === 0 && seat === this.dealerSeat && p.melds.length === 0;
    const isDiHu =
      !isTianHu &&
      seat !== this.dealerSeat &&
      this.turnCount <= 3 &&
      p.discards.length === 0 &&
      this._allMeldsCount() === 0;
    const isGangShangHua = this.lastActionWasGang && this.lastGangEntry?.gangSeat === seat;
    const isHaiDiLaoYue = this.remainingWall === 0;

    // Note: in 点杠花当点炮 mode, if gangType === 'MING_GANG' and dianGangHuaMode === 'dian_pao',
    // isZimo is false because 点杠花 counts as 点炮 by the gang feeder!
    const isPointGangPao =
      isGangShangHua &&
      this.lastGangEntry?.gangType === 'MING_GANG' &&
      this.rules.dianGangHuaMode === 'dian_pao';

    return this._evalHu(
      p.hand,
      p.melds,
      {
        voidSuit: p.voidSuit,
        isZimo: !isPointGangPao,
        isTianHu,
        isDiHu,
        isGangShangHua,
        isHaiDiLaoYue,
      },
      seat
    );
  }

  getValidActions(seat) {
    if (this.phase !== 'PLAYING') return [];
    const p = this.players[seat];
    if (!p || p.hasWon) return [];

    if (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') {
      if (seat !== this.currentTurnSeat) return [];
      const actions = [];

      if (this.subPhase === 'TURN_ACTION') {
        const huEval = this._evalTurnHu(seat);
        if (huEval.valid) {
          actions.push({
            type: 'HU',
            fan: huEval.fan,
            score: huEval.score,
            patterns: huEval.patterns,
          });
        }

        if (this.remainingWall > 0) {
          const counts = countsFromTiles(p.hand);
          for (let id = 0; id < TILE_KIND_COUNT; id += 1) {
            if (counts[id] === 4) {
              const code = ALL_TILES[id];
              if (tileSuit(code) !== p.voidSuit && this._canGang(seat, 'AN_GANG', code)) {
                actions.push({ type: 'AN_GANG', tile: code });
              }
            }
          }
          for (const meld of p.melds) {
            if (
              meld.type === 'PENG' &&
              p.hand.includes(meld.tile) &&
              tileSuit(meld.tile) !== p.voidSuit &&
              this._canGang(seat, 'BU_GANG', meld.tile)
            ) {
              actions.push({ type: 'BU_GANG', tile: meld.tile });
            }
          }
        }
      }

      actions.push({ type: 'DISCARD', tiles: this.getValidDiscards(seat) });
      return actions;
    }

    if (this.subPhase === 'CLAIM_DISCARD' && this.pendingClaim) {
      if (this.pendingClaim.responses[seat] !== undefined) return [];
      return this.pendingClaim.optionsBySeat[seat] || [];
    }

    if (this.subPhase === 'CLAIM_QIANG_GANG' && this.pendingClaim) {
      if (this.pendingClaim.responses[seat] !== undefined) return [];
      return this.pendingClaim.optionsBySeat[seat] || [];
    }

    return [];
  }

  // ---- Phase 3: Playing Actions ----
  performAction(seat, action) {
    if (this.phase !== 'PLAYING') {
      return { ok: false, error: '当前不在行牌阶段' };
    }
    if (!action || !action.type) {
      return { ok: false, error: '无效操作' };
    }

    if (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') {
      if (seat !== this.currentTurnSeat) {
        return { ok: false, error: '还没轮到您操作' };
      }

      if (action.type === 'DISCARD') {
        return this._handleDiscard(seat, action.tile);
      }

      if (this.subPhase === 'DISCARD_ONLY') {
        return { ok: false, error: '碰牌后只能打出一张牌' };
      }

      if (action.type === 'HU') {
        return this._handleSelfHu(seat);
      }
      if (action.type === 'AN_GANG') {
        return this._handleAnGang(seat, action.tile);
      }
      if (action.type === 'BU_GANG') {
        return this._handleBuGang(seat, action.tile);
      }

      return { ok: false, error: '当前不可执行此操作' };
    }

    if (this.subPhase === 'CLAIM_DISCARD' || this.subPhase === 'CLAIM_QIANG_GANG') {
      return this._handleClaimResponse(seat, action);
    }

    return { ok: false, error: '无效的游戏子状态' };
  }

  _handleDiscard(seat, tile) {
    const valid = this.getValidDiscards(seat);
    if (!valid.includes(tile)) {
      const p = this.players[seat];
      if (p.voidSuit && p.hand.some((t) => tileSuit(t) === p.voidSuit)) {
        return { ok: false, error: `请先打出定缺花色（${SUIT_NAMES[p.voidSuit]}）` };
      }
      return { ok: false, error: '无法打出该牌' };
    }

    const p = this.players[seat];
    this._removeTilesFromHand(seat, [tile]);
    p.discards.push(tile);
    p.passedHuMaxFan = null;
    this.turnCount += 1;
    this.lastDiscard = { seat, tile };

    const isGangShangPao = this.lastActionWasGang && this.lastGangEntry?.gangSeat === seat;
    const gangEntryForPao = isGangShangPao ? this.lastGangEntry : null;
    const isHaiDiPao = this.remainingWall === 0;
    const isFirstDealerDiscard = this.turnCount === 1 && seat === this.dealerSeat && this._allMeldsCount() === 0;

    // Clear gang status immediately once discard is inspected
    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    this._addEvent({ type: 'DISCARD', seat, tile, label: tileLabel(tile) });
    this._onAfterDiscard(seat, tile);

    // Check claim options for other active players
    const optionsBySeat = {};
    let anyClaim = false;

    for (let offset = 1; offset <= 3; offset += 1) {
      const s = this._seatAtOffset(seat, offset);
      const opp = this.players[s];
      if (opp.hasWon) continue;

      const opts = [];
      const huEval = this._evalHu(
        [...opp.hand, tile],
        opp.melds,
        {
          voidSuit: opp.voidSuit,
          isZimo: false,
          isDiHu: isFirstDealerDiscard,
          isGangShangPao,
          isHaiDiPao,
        },
        s
      );

      if (huEval.valid && huEval.fan > (opp.passedHuMaxFan ?? -1)) {
        opts.push({
          type: 'HU',
          fan: huEval.fan,
          score: huEval.score,
          patterns: huEval.patterns,
          evalRes: huEval,
        });
      }

      if (tileSuit(tile) !== opp.voidSuit) {
        const count = opp.hand.filter((t) => t === tile).length;
        if (count === 3 && this.remainingWall > 0 && this._canGang(s, 'MING_GANG', tile)) {
          opts.push({ type: 'MING_GANG', tile });
        }
        if (count >= 2 && this._canPeng(s, tile)) {
          opts.push({ type: 'PENG', tile });
        }
      }

      if (opts.length > 0) {
        opts.push({ type: 'PASS' });
        optionsBySeat[s] = opts;
        anyClaim = true;
      }
    }

    if (!anyClaim) {
      this._advanceTurnFrom(seat);
      return { ok: true };
    }

    this.subPhase = 'CLAIM_DISCARD';
    this.pendingClaim = {
      kind: 'DISCARD',
      fromSeat: seat,
      tile,
      isGangShangPao,
      gangEntryForPao,
      isHaiDiPao,
      optionsBySeat,
      responses: {},
    };
    return { ok: true };
  }

  _handleSelfHu(seat) {
    const p = this.players[seat];
    const huEval = this._evalTurnHu(seat);
    if (!huEval.valid) {
      return { ok: false, error: huEval.reason || '当前无法胡牌' };
    }

    const isGangShangHua = this.lastActionWasGang && this.lastGangEntry?.gangSeat === seat;
    const isPointGangPao =
      isGangShangHua &&
      this.lastGangEntry?.gangType === 'MING_GANG' &&
      this.rules.dianGangHuaMode === 'dian_pao';

    const winTile = p.lastDrawnTile || p.hand[p.hand.length - 1];
    const concealedBefore = [...p.hand];
    const winIdx = concealedBefore.lastIndexOf(winTile);
    if (winIdx !== -1) concealedBefore.splice(winIdx, 1);

    const payments = [];
    if (isPointGangPao) {
      const payer = this.lastGangEntry.sourceSeat;
      const payAmt = this._huPaymentAmount(payer, seat, huEval.score);
      this._transfer(payer, seat, payAmt);
      payments.push({ fromSeat: payer, toSeat: seat, amount: payAmt });
    } else {
      for (const opp of this.players) {
        if (opp.seat === seat || opp.hasWon) continue;
        const payAmt = this._huPaymentAmount(opp.seat, seat, huEval.score);
        this._transfer(opp.seat, seat, payAmt);
        payments.push({ fromSeat: opp.seat, toSeat: seat, amount: payAmt });
      }
    }

    this.winCounter += 1;
    p.hasWon = true;
    p.lastDrawnTile = null;
    p.winOrder = this.winCounter;
    this._onPlayerWon(seat);
    p.winInfo = {
      winOrder: this.winCounter,
      isZimo: !isPointGangPao,
      isDianGangHuaPao: isPointGangPao,
      fromSeat: isPointGangPao ? this.lastGangEntry.sourceSeat : seat,
      winTile,
      concealedHand: concealedBefore,
      fullHand: sortHand([...p.hand], p.voidSuit),
      melds: [...p.melds],
      patterns: huEval.patterns,
      fan: huEval.fan,
      rawFan: huEval.rawFan,
      scorePerPayer: huEval.score,
      totalGain: payments.reduce((s, x) => s + x.amount, 0),
      payments,
    };

    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    this._addEvent({
      type: 'HU',
      seat,
      isZimo: !isPointGangPao,
      fromSeat: p.winInfo.fromSeat,
      winTile,
      patterns: huEval.patterns,
      fan: huEval.fan,
      totalGain: p.winInfo.totalGain,
      isGangShangHua,
    });

    if (this.activeSeats.length <= 1) {
      this._finishRound('three_hu');
    } else {
      this._advanceTurnFrom(seat);
    }

    return { ok: true };
  }

  _handleAnGang(seat, tile) {
    if (this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，不能杠牌' };
    }
    const p = this.players[seat];
    if (tileSuit(tile) === p.voidSuit) {
      return { ok: false, error: '不能杠定缺花色' };
    }
    if (!this._canGang(seat, 'AN_GANG', tile)) {
      return { ok: false, error: '当前被封印，无法杠牌' };
    }
    const count = p.hand.filter((t) => t === tile).length;
    if (count !== 4) {
      return { ok: false, error: '手牌不足4张，无法暗杠' };
    }

    this._removeTilesFromHand(seat, [tile, tile, tile, tile]);
    p.melds.push({ type: 'AN_GANG', tile, fromSeat: seat });

    const payments = [];
    const amount = this._gangPayment('AN_GANG');
    for (const opp of this.players) {
      if (opp.seat === seat || opp.hasWon) continue;
      this._transfer(opp.seat, seat, amount);
      payments.push({ fromSeat: opp.seat, toSeat: seat, amount });
    }

    const entry = {
      id: this.nextGangId++,
      gangSeat: seat,
      gangType: 'AN_GANG',
      sourceSeat: seat,
      tile,
      payments,
      transferred: false,
    };
    this.gangLedger.push(entry);

    this._addEvent({
      type: 'GANG',
      gangType: 'AN_GANG',
      label: '下雨（暗杠）',
      seat,
      tile,
      payments,
    });

    this._drawAfterGang(seat, entry);
    return { ok: true };
  }

  _handleBuGang(seat, tile) {
    if (this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，不能补杠' };
    }
    const p = this.players[seat];
    if (tileSuit(tile) === p.voidSuit) {
      return { ok: false, error: '不能杠定缺花色' };
    }
    if (!this._canGang(seat, 'BU_GANG', tile)) {
      return { ok: false, error: '当前被封印，无法杠牌' };
    }
    const meldIdx = p.melds.findIndex((m) => m.type === 'PENG' && m.tile === tile);
    if (meldIdx === -1 || !p.hand.includes(tile)) {
      return { ok: false, error: '无法补杠该牌' };
    }

    // Check 抢杠胡
    const optionsBySeat = {};
    let anyQiang = false;
    for (let offset = 1; offset <= 3; offset += 1) {
      const s = this._seatAtOffset(seat, offset);
      const opp = this.players[s];
      if (opp.hasWon) continue;
      const huEval = this._evalHu(
        [...opp.hand, tile],
        opp.melds,
        {
          voidSuit: opp.voidSuit,
          isZimo: false,
          isQiangGang: true,
        },
        s
      );
      if (huEval.valid && huEval.fan > (opp.passedHuMaxFan ?? -1)) {
        optionsBySeat[s] = [
          {
            type: 'HU',
            fan: huEval.fan,
            score: huEval.score,
            patterns: huEval.patterns,
            evalRes: huEval,
          },
          { type: 'PASS' },
        ];
        anyQiang = true;
      }
    }

    if (anyQiang) {
      this.subPhase = 'CLAIM_QIANG_GANG';
      this.pendingClaim = {
        kind: 'QIANG_GANG',
        fromSeat: seat,
        tile,
        meldIdx,
        optionsBySeat,
        responses: {},
      };
      this._addEvent({ type: 'BU_GANG_WAIT', seat, tile });
      return { ok: true };
    }

    this._completeBuGang(seat, tile, meldIdx);
    return { ok: true };
  }

  _completeBuGang(seat, tile, meldIdx) {
    const p = this.players[seat];
    this._removeTilesFromHand(seat, [tile]);
    p.melds[meldIdx] = { ...p.melds[meldIdx], type: 'BU_GANG' };

    const payments = [];
    const amount = this._gangPayment('BU_GANG');
    for (const opp of this.players) {
      if (opp.seat === seat || opp.hasWon) continue;
      this._transfer(opp.seat, seat, amount);
      payments.push({ fromSeat: opp.seat, toSeat: seat, amount });
    }

    const entry = {
      id: this.nextGangId++,
      gangSeat: seat,
      gangType: 'BU_GANG',
      sourceSeat: seat,
      tile,
      payments,
      transferred: false,
    };
    this.gangLedger.push(entry);

    this._addEvent({
      type: 'GANG',
      gangType: 'BU_GANG',
      label: '刮风（补杠）',
      seat,
      tile,
      payments,
    });

    this._drawAfterGang(seat, entry);
  }

  _drawAfterGang(seat, gangEntry) {
    const p = this.players[seat];
    if (this.remainingWall <= 0) {
      this._finishRound('wall_empty');
      return;
    }
    const tile = this.deck[this.wallCursor++];
    p.hand.push(tile);
    p.lastDrawnTile = tile;
    p.passedHuMaxFan = null;
    this.currentTurnSeat = seat;
    this.subPhase = 'TURN_ACTION';
    this.lastActionWasGang = true;
    this.lastGangEntry = gangEntry;
    this._addEvent({ type: 'DRAW', seat, remainingWall: this.remainingWall });
  }

  _handleClaimResponse(seat, action) {
    const claim = this.pendingClaim;
    if (!claim || !claim.optionsBySeat[seat]) {
      return { ok: false, error: '您无需响应此操作' };
    }
    if (claim.responses[seat] !== undefined) {
      return { ok: false, error: '您已做出选择' };
    }

    const opts = claim.optionsBySeat[seat];
    const matched = opts.find((o) => o.type === action.type);
    if (!matched) {
      return { ok: false, error: '无效的响应操作' };
    }

    // Track 过手胡 if player had HU option and chose anything else
    const huOpt = opts.find((o) => o.type === 'HU');
    if (huOpt && action.type !== 'HU') {
      const p = this.players[seat];
      p.passedHuMaxFan = Math.max(p.passedHuMaxFan ?? -1, huOpt.fan);
    }

    claim.responses[seat] = action.type;

    // Check if all HU-eligible seats have responded
    const huEligibleSeats = Object.keys(claim.optionsBySeat)
      .map(Number)
      .filter((s) => claim.optionsBySeat[s].some((o) => o.type === 'HU'));

    const allHuAnswered = huEligibleSeats.every((s) => claim.responses[s] !== undefined);
    if (!allHuAnswered) {
      return { ok: true };
    }

    // Did anyone choose HU? (in turn direction order from fromSeat)
    const huWinners = [];
    for (let offset = 1; offset <= 3; offset += 1) {
      const s = this._seatAtOffset(claim.fromSeat, offset);
      if (claim.responses[s] === 'HU') {
        huWinners.push(s);
      }
    }

    if (huWinners.length > 0) {
      this._resolveClaimHu(claim, huWinners);
      return { ok: true };
    }

    // No HU winners: if QIANG_GANG, complete BU_GANG
    if (claim.kind === 'QIANG_GANG') {
      this.pendingClaim = null;
      this._completeBuGang(claim.fromSeat, claim.tile, claim.meldIdx);
      return { ok: true };
    }

    // For DISCARD claim: wait until all seats with PENG/MING_GANG have answered
    const nonHuSeats = Object.keys(claim.optionsBySeat).map(Number);
    const allAnswered = nonHuSeats.every((s) => claim.responses[s] !== undefined);
    if (!allAnswered) {
      return { ok: true };
    }

    // Check MING_GANG or PENG
    let gangSeat = null;
    let pengSeat = null;
    for (const s of nonHuSeats) {
      if (claim.responses[s] === 'MING_GANG') gangSeat = s;
      if (claim.responses[s] === 'PENG') pengSeat = s;
    }

    this.pendingClaim = null;

    if (gangSeat !== null) {
      const p = this.players[gangSeat];
      const fromSeat = claim.fromSeat;
      // Pop the discarded tile from discarder's river
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === claim.tile) river.pop();

      this._removeTilesFromHand(gangSeat, [claim.tile, claim.tile, claim.tile]);
      p.melds.push({ type: 'MING_GANG', tile: claim.tile, fromSeat });
      p.passedHuMaxFan = null;

      const amount = this._gangPayment('MING_GANG');
      this._transfer(fromSeat, gangSeat, amount);
      const payments = [{ fromSeat, toSeat: gangSeat, amount }];

      const entry = {
        id: this.nextGangId++,
        gangSeat,
        gangType: 'MING_GANG',
        sourceSeat: fromSeat,
        tile: claim.tile,
        payments,
        transferred: false,
      };
      this.gangLedger.push(entry);

      this._addEvent({
        type: 'GANG',
        gangType: 'MING_GANG',
        label: '刮风（点杠）',
        seat: gangSeat,
        fromSeat,
        tile: claim.tile,
        payments,
      });

      this._drawAfterGang(gangSeat, entry);
      return { ok: true };
    }

    if (pengSeat !== null) {
      const p = this.players[pengSeat];
      const fromSeat = claim.fromSeat;
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === claim.tile) river.pop();

      this._removeTilesFromHand(pengSeat, [claim.tile, claim.tile]);
      p.melds.push({ type: 'PENG', tile: claim.tile, fromSeat });
      p.passedHuMaxFan = null;
      this.currentTurnSeat = pengSeat;
      this.subPhase = 'DISCARD_ONLY';

      this._addEvent({
        type: 'PENG',
        seat: pengSeat,
        fromSeat,
        tile: claim.tile,
      });
      return { ok: true };
    }

    // Everyone passed
    this._advanceTurnFrom(claim.fromSeat);
    return { ok: true };
  }

  _resolveClaimHu(claim, huWinners) {
    const fromSeat = claim.fromSeat;
    const tile = claim.tile;
    this.pendingClaim = null;

    if (claim.kind === 'DISCARD') {
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === tile) {
        river.pop();
      }
      this.claimedHuTiles.push(tile);
    } else if (claim.kind === 'QIANG_GANG') {
      this._removeTilesFromHand(fromSeat, [tile]);
      this.claimedHuTiles.push(tile);
    }

    // 呼叫转移: if discard was 杠上炮, transfer gangEntryForPao profits to closest counterclockwise winner
    let transferredAmount = 0;
    if (claim.kind === 'DISCARD' && claim.gangEntryForPao && !claim.gangEntryForPao.transferred) {
      const gangIncome = claim.gangEntryForPao.payments.reduce((s, x) => s + x.amount, 0);
      if (gangIncome > 0) {
        const primaryWinner = huWinners[0];
        this._transfer(fromSeat, primaryWinner, gangIncome);
        claim.gangEntryForPao.transferred = true;
        transferredAmount = gangIncome;
        this._addEvent({
          type: 'HUJIAO_ZHUANYI',
          fromSeat,
          toSeat: primaryWinner,
          amount: gangIncome,
        });
      }
    }

    const isMulti = huWinners.length > 1;
    let lastWinnerSeat = huWinners[huWinners.length - 1];

    for (let idx = 0; idx < huWinners.length; idx += 1) {
      const winnerSeat = huWinners[idx];
      const p = this.players[winnerSeat];
      const huOpt = claim.optionsBySeat[winnerSeat].find((o) => o.type === 'HU');
      const huEval = huOpt.evalRes;
      const payAmt = this._huPaymentAmount(fromSeat, winnerSeat, huEval.score);

      this._transfer(fromSeat, winnerSeat, payAmt);
      const payments = [{ fromSeat, toSeat: winnerSeat, amount: payAmt }];

      this.winCounter += 1;
      p.hasWon = true;
      p.winOrder = this.winCounter;
      this._onPlayerWon(winnerSeat);
      p.winInfo = {
        winOrder: this.winCounter,
        isZimo: false,
        isQiangGang: claim.kind === 'QIANG_GANG',
        isGangShangPao: Boolean(claim.isGangShangPao),
        isMultiHu: isMulti,
        fromSeat,
        winTile: tile,
        concealedHand: [...p.hand],
        fullHand: sortHand([...p.hand, tile], p.voidSuit),
        melds: [...p.melds],
        patterns: huEval.patterns,
        fan: huEval.fan,
        rawFan: huEval.rawFan,
        scorePerPayer: huEval.score,
        hujiaoTransfer: idx === 0 ? transferredAmount : 0,
        totalGain: payAmt + (idx === 0 ? transferredAmount : 0),
        payments,
      };

      this._addEvent({
        type: 'HU',
        seat: winnerSeat,
        isZimo: false,
        isQiangGang: claim.kind === 'QIANG_GANG',
        isGangShangPao: Boolean(claim.isGangShangPao),
        isMultiHu: isMulti,
        fromSeat,
        winTile: tile,
        patterns: huEval.patterns,
        fan: huEval.fan,
        totalGain: p.winInfo.totalGain,
      });
    }

    if (this.activeSeats.length <= 1) {
      this._finishRound('three_hu');
    } else {
      this._advanceTurnFrom(lastWinnerSeat);
    }
  }

  _findNextTurnSeat(seat) {
    for (let offset = 1; offset <= 4; offset += 1) {
      const s = this._seatAtOffset(seat, offset);
      if (!this.players[s].hasWon) {
        return s;
      }
    }
    return null;
  }

  _advanceTurnFrom(seat) {
    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    if (this.activeSeats.length <= 1) {
      this._finishRound('three_hu');
      return;
    }

    const nextSeat = this._findNextTurnSeat(seat);
    if (nextSeat === null) {
      this._finishRound('three_hu');
      return;
    }

    if (this.remainingWall <= 0) {
      this._finishRound('wall_empty');
      return;
    }

    const tile = this.deck[this.wallCursor++];
    this.players[nextSeat].hand.push(tile);
    this.players[nextSeat].lastDrawnTile = tile;
    this.players[nextSeat].passedHuMaxFan = null;
    this.currentTurnSeat = nextSeat;
    this.subPhase = 'TURN_ACTION';
    this._addEvent({ type: 'DRAW', seat: nextSeat, remainingWall: this.remainingWall });
    this._onTurnDraw(nextSeat, tile);
  }

  _buildNonWinnerStatus(seat) {
    const p = this.players[seat];
    if (!p || p.hasWon) return null;
    const isHuaZhu =
      (p.voidSuit && p.hand.some((t) => tileSuit(t) === p.voidSuit)) ||
      (p.voidSuit && p.melds.some((m) => tileSuit(m.tile) === p.voidSuit));

    let waits = [];
    if (!isHuaZhu && p.hand.length + p.melds.length * 3 === 13) {
      waits = getTingOptions(
        p.hand,
        p.melds,
        p.voidSuit,
        this._visibleCountsForSeat(seat),
        this._rulesForSeat(seat),
        this._huExtraContext(seat)
      );
    }
    const isTing = !isHuaZhu && waits.length > 0;
    const maxTingScore = isTing ? Math.max(...waits.map((w) => w.score)) : 0;
    const maxTingFan = isTing ? Math.max(...waits.map((w) => w.fan)) : 0;
    return { isHuaZhu, isTing, waits, maxTingScore, maxTingFan };
  }

  _formatPlayerHandType(p, status) {
    if (p.hasWon && p.winInfo) {
      const method = p.winInfo.isZimo ? '自摸' : p.winInfo.isQiangGang ? '抢杠胡' : '接炮';
      const pats = (p.winInfo.patterns || []).map((x) => x.name).join(' + ') || '平胡';
      return `${p.winOrder}胡·${method} ${p.winInfo.fan}番（${pats}）`;
    }
    if (status?.isHuaZhu) {
      return `花猪（余缺${SUIT_NAMES[p.voidSuit] || ''}）`;
    }
    if (status?.isTing && status.waits.length > 0) {
      const sortedWaits = [...status.waits].sort((a, b) => (b.fan || 0) - (a.fan || 0));
      const bestWait = sortedWaits[0];
      const waitLabels = status.waits.slice(0, 6).map((w) => tileLabel(w.tile)).join('/');
      const waitStr = status.waits.length > 6 ? `${waitLabels}等${status.waits.length}张` : waitLabels;
      const bestPats = (bestWait.patterns || []).map((x) => x.name).join('+');
      return `听牌（听 ${waitStr} · 最高${status.maxTingFan}番${bestPats ? `·${bestPats}` : ''}）`;
    }
    return '未听牌';
  }

  _finishRound(endReason) {
    this.endReason = endReason;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.pendingClaim = null;

    const huaZhuList = [];
    const chaJiaoList = [];
    const tuiShuiList = [];
    const seatStatus = {};

    if (endReason === 'wall_empty' && this.activeSeats.length >= 2) {
      for (const s of this.activeSeats) {
        seatStatus[s] = this._buildNonWinnerStatus(s);
      }

      // 1. 查花猪
      const effectiveMaxFan = Number(this.rules.maxFan) > 0 ? Number(this.rules.maxFan) : 4;
      const huaZhuPenalty = (this.rules.baseScore || 1) * (2 ** effectiveMaxFan);
      const nonHuaZhuActive = this.activeSeats.filter((s) => !seatStatus[s].isHuaZhu);

      for (const hzSeat of this.activeSeats) {
        if (!seatStatus[hzSeat].isHuaZhu) continue;
        for (const toSeat of nonHuaZhuActive) {
          this._transfer(hzSeat, toSeat, huaZhuPenalty);
          huaZhuList.push({ fromSeat: hzSeat, toSeat, amount: huaZhuPenalty, fan: effectiveMaxFan });
        }
      }

      // 2. 查大叫 (non-HuaZhu without Ting pays each active Ting player)
      const tingActive = this.activeSeats.filter((s) => seatStatus[s].isTing);
      const noTingNonHz = this.activeSeats.filter(
        (s) => !seatStatus[s].isHuaZhu && !seatStatus[s].isTing
      );

      for (const payerSeat of noTingNonHz) {
        for (const tingSeat of tingActive) {
          const amt = seatStatus[tingSeat].maxTingScore;
          this._transfer(payerSeat, tingSeat, amt);
          chaJiaoList.push({
            fromSeat: payerSeat,
            toSeat: tingSeat,
            amount: amt,
            fan: seatStatus[tingSeat].maxTingFan,
          });
        }
      }

      // 3. 退税 (active 花猪 and 无叫 players refund non-transferred Gang income)
      for (const entry of this.gangLedger) {
        if (entry.transferred) continue;
        const st = seatStatus[entry.gangSeat];
        if (st && (st.isHuaZhu || !st.isTing)) {
          for (const pay of entry.payments) {
            this._transfer(entry.gangSeat, pay.fromSeat, pay.amount);
            tuiShuiList.push({
              fromSeat: entry.gangSeat,
              toSeat: pay.fromSeat,
              amount: pay.amount,
              gangType: entry.gangType,
            });
          }
          entry.refunded = true;
        }
      }
    }

    // Calculate next dealer
    const firstWinners = this.players.filter((p) => p.winOrder === 1);
    if (firstWinners.length === 1) {
      this.nextDealerSeat = firstWinners[0].seat;
    } else if (firstWinners.length > 1) {
      this.nextDealerSeat = firstWinners[0].winInfo.fromSeat;
    } else {
      this.nextDealerSeat = (this.dealerSeat + 1) % 4;
    }

    // 补全未纳入查叫集合的未胡玩家牌型状态（例如三家胡牌后的最后一家）
    for (const p of this.players) {
      if (!p.hasWon && !seatStatus[p.seat]) {
        seatStatus[p.seat] = this._buildNonWinnerStatus(p.seat);
      }
    }

    this.settlement = {
      variantId: this.variantId,
      category: 'mahjong',
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      nextDealerSeat: this.nextDealerSeat,
      remainingWall: this.remainingWall,
      endReason,
      deltas: [...this.roundDeltas],
      gangLedger: this.gangLedger.map((g) => ({ ...g })),
      huaZhuList,
      chaJiaoList,
      tuiShuiList,
      players: this.players.map((p) => {
        const st = seatStatus[p.seat] || null;
        return {
          seat: p.seat,
          voidSuit: p.voidSuit,
          hasWon: p.hasWon,
          winOrder: p.winOrder,
          winInfo: p.winInfo,
          hand: sortHand(p.hand, p.voidSuit),
          melds: [...p.melds],
          handType: this._formatPlayerHandType(p, st),
          isHuaZhu: Boolean(st?.isHuaZhu),
          isTing: Boolean(st?.isTing),
          tingWaits: (st?.waits || []).map((w) => ({
            tile: w.tile,
            fan: w.fan,
            patterns: (w.patterns || []).map((x) => x.name),
          })),
          delta: this.roundDeltas[p.seat],
        };
      }),
    };

    this._addEvent({
      type: 'ROUND_FINISHED',
      endReason,
      deltas: [...this.roundDeltas],
    });
  }

  abortRound(endReason = 'ended_early') {
    if (this.phase === 'FINISHED') return this.settlement;
    this.endReason = endReason;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.pendingClaim = null;
    for (const p of this.players) {
      p.lastDrawnTile = null;
    }

    this.settlement = {
      variantId: this.variantId,
      category: 'mahjong',
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      nextDealerSeat: this.dealerSeat,
      remainingWall: this.remainingWall,
      endReason,
      aborted: true,
      deltas: [0, 0, 0, 0],
      gangLedger: [],
      huaZhuList: [],
      chaJiaoList: [],
      tuiShuiList: [],
      players: this.players.map((p) => ({
        seat: p.seat,
        voidSuit: p.voidSuit,
        hasWon: p.hasWon,
        winOrder: p.winOrder,
        winInfo: p.winInfo,
        hand: sortHand(p.hand, p.voidSuit),
        melds: [...p.melds],
        handType: p.hasWon ? this._formatPlayerHandType(p, null) : '提前结束',
        isHuaZhu: false,
        isTing: false,
        tingWaits: [],
        delta: 0,
      })),
    };

    this._addEvent({
      type: 'ROUND_FINISHED',
      endReason,
      deltas: [0, 0, 0, 0],
    });
    return this.settlement;
  }

  /** 供后台持久化对局记录使用的完整快照 */
  getRecordSummary() {
    const base = this.settlement || {};
    return {
      ...base,
      variantId: this.variantId,
      category: 'mahjong',
      remainingWall: this.remainingWall,
      players: (base.players || []).map((sp) => {
        const p = this.players[sp.seat];
        return {
          ...sp,
          discards: [...(p?.discards || [])],
          discardCount: p?.discards?.length || 0,
        };
      }),
    };
  }

  // ---- View Serializers ----
  getPlayerView(viewerSeat) {
    const p = this.players[viewerSeat];
    const validActions = this.getValidActions(viewerSeat);
    const validDiscards =
      (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') &&
      this.currentTurnSeat === viewerSeat &&
      this.phase === 'PLAYING'
        ? this.getValidDiscards(viewerSeat)
        : [];

    let tingHints = {};
    let currentTingWaits = [];
    if (this.phase === 'PLAYING' && p && !p.hasWon) {
      const visible = this._visibleCountsForSeat(viewerSeat);
      const seatRules = this._rulesForSeat(viewerSeat);
      const seatExtra = this._huExtraContext(viewerSeat);
      if (
        (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') &&
        this.currentTurnSeat === viewerSeat
      ) {
        tingHints = getDiscardTingHints(p.hand, p.melds, p.voidSuit, visible, seatRules, seatExtra);
      } else if (p.hand.length + p.melds.length * 3 === 13) {
        currentTingWaits = getTingOptions(p.hand, p.melds, p.voidSuit, visible, seatRules, seatExtra);
      }
    }

    return {
      variantId: this.variantId,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      subPhase: this.subPhase,
      currentTurnSeat: this.currentTurnSeat,
      remainingWall: this.remainingWall,
      lastDiscard: this.lastDiscard,
      mySeat: viewerSeat,
      rules: this.rules,
      swapSubmitted: this.swapSubmissions.map((s) => s !== null),
      mySwapSelected: this.swapSubmissions[viewerSeat],
      mySwapResult: this.swapResult
        ? {
            direction: this.swapResult.direction,
            directionLabel: this.swapResult.directionLabel,
            sent: this.swapResult.sentBySeat[viewerSeat],
            received: this.swapResult.receivedBySeat[viewerSeat],
          }
        : null,
      dingQueSubmitted: this.dingQueSubmissions.map((s) => s !== null),
      myDingQue: this.dingQueSubmissions[viewerSeat],
      validActions,
      validDiscards,
      tingHints,
      currentTingWaits,
      roundDeltas: [...this.roundDeltas],
      events: this.events.slice(-15),
      settlement: this.settlement,
      players: this.players.map((pl) => {
        const isSelf = pl.seat === viewerSeat;
        const showHand = this._shouldRevealHand(pl, viewerSeat);
        return {
          seat: pl.seat,
          handCount: pl.hand.length,
          hand: showHand ? this._formatDisplayHand(pl) : null,
          hasDrawnTile: this._hasActiveDrawnTile(pl),
          melds: pl.melds,
          discards: pl.discards,
          voidSuit: this.phase === 'DING_QUE' && !isSelf ? null : pl.voidSuit,
          hasWon: pl.hasWon,
          winOrder: pl.winOrder,
          winInfo: pl.winInfo,
        };
      }),
    };
  }

  getAdminView() {
    return {
      variantId: this.variantId,
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      phase: this.phase,
      subPhase: this.subPhase,
      currentTurnSeat: this.currentTurnSeat,
      remainingWall: this.remainingWall,
      lastDiscard: this.lastDiscard,
      rules: this.rules,
      roundDeltas: [...this.roundDeltas],
      gangLedger: this.gangLedger,
      events: this.events.slice(-25),
      settlement: this.settlement,
      players: this.players.map((pl) => ({
        seat: pl.seat,
        handCount: pl.hand.length,
        hand: this._formatDisplayHand(pl),
        hasDrawnTile: this._hasActiveDrawnTile(pl),
        melds: pl.melds,
        discards: pl.discards,
        voidSuit: pl.voidSuit,
        hasWon: pl.hasWon,
        winOrder: pl.winOrder,
        winInfo: pl.winInfo,
      })),
    };
  }
}
