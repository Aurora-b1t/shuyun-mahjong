import {
  ALL_TILES,
  HAND_KIND_COUNT,
  TILE_KIND_COUNT,
  TILE_SETS,
  codeToId,
  countsFromTiles,
  createDeck,
  isSuitId,
  shuffleDeck,
  sortHand,
  tileLabel,
  tileRank,
  tileSuit,
} from '../../tiles.js';
import {
  DEFAULT_WUHAN_RULES,
  HONGZHONG,
  calculateHuPayments,
  computeLaiziFromPizi,
  countKaiKou,
  evaluateHu,
  getDiscardTingHints,
  getTingOptions,
  isSpecialGangTile,
} from './scoring.js';

export { DEFAULT_WUHAN_RULES };

const SPECIAL_GANG_LABELS = {
  HONGZHONG_GANG: '红中杠',
  PIZI_GANG: '皮子杠',
  LAIZI_GANG: '赖子杠',
};

function getMeldTileCodes(meld) {
  if (Array.isArray(meld.tiles) && meld.tiles.length > 0) {
    return meld.tiles;
  }
  const count = meld.type === 'PENG' ? 3 : 4;
  return Array.from({ length: count }, () => meld.tile);
}

/**
 * 武汉麻将（红中赖子杠）单局状态机。
 */
export class WuhanMahjongRound {
  static variantId = 'wuhan';

  constructor(options = {}) {
    this.variantId = WuhanMahjongRound.variantId;
    this.playerCount = 4;
    this.rules = { ...DEFAULT_WUHAN_RULES, ...(options.rules || {}) };
    this.dealerSeat = ((Number(options.dealerSeat) || 0) % 4 + 4) % 4;
    this.roundNumber = Number(options.roundNumber) || 1;
    this.deck = options.deck ? [...options.deck] : shuffleDeck(createDeck(TILE_SETS.WITH_HONORS));
    this.wallCursor = 0;

    this.players = Array.from({ length: 4 }, (_, seat) => ({
      seat,
      hand: [],
      melds: [],
      bonusGangs: [],
      discards: [],
      hasWon: false,
      winOrder: null,
      winInfo: null,
      passedHuMaxFan: null,
      lastDrawnTile: null,
    }));

    // 发牌：庄家 14 张，闲家各 13 张
    for (let i = 0; i < 4; i += 1) {
      const seat = (this.dealerSeat + i) % 4;
      const count = seat === this.dealerSeat ? 14 : 13;
      this.players[seat].hand = this.deck.slice(this.wallCursor, this.wallCursor + count);
      this.wallCursor += count;
    }

    // 翻皮子定赖子
    if (options.piziTile) {
      this.piziTile = options.piziTile;
      const idx = this.deck.indexOf(options.piziTile, this.wallCursor);
      if (idx !== -1) {
        this.deck.splice(idx, 1);
      }
    } else if (this.wallCursor < this.deck.length) {
      this.piziTile = this.deck[this.wallCursor++];
    } else {
      this.piziTile = 'W1';
    }
    this.laiziTile = computeLaiziFromPizi(this.piziTile);

    for (const p of this.players) {
      p.hand = this._sortHand(p.hand);
    }

    this.phase = 'PLAYING';
    this.subPhase = 'TURN_ACTION';
    this.currentTurnSeat = this.dealerSeat;
    this.turnCount = 0;
    this.winCounter = 0;
    this.lastActionWasGang = false;
    this.lastGangEntry = null;
    this.roundDeltas = [0, 0, 0, 0];
    this.events = [];
    this.pendingClaim = null;
    this.endReason = null;
    this.settlement = null;
    this.nextDealerSeat = this.dealerSeat;
    this.lastDiscard = null;
    this.claimedHuTiles = [];

    this._addEvent({
      type: 'ROUND_START',
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      dealerSeat: this.dealerSeat,
    });
  }

  get remainingWall() {
    return Math.max(0, this.deck.length - this.wallCursor);
  }

  _tileSortGroup(tile) {
    if (this.laiziTile && tile === this.laiziTile) return 0;
    if (tile === HONGZHONG) return 1;
    if (this.piziTile && this.piziTile !== HONGZHONG && tile === this.piziTile) return 2;
    return 3;
  }

  _sortHand(tiles) {
    const normal = [];
    const special = [];
    for (const t of tiles) {
      if (this._tileSortGroup(t) < 3) special.push(t);
      else normal.push(t);
    }
    special.sort((a, b) => this._tileSortGroup(a) - this._tileSortGroup(b));
    return [...special, ...sortHand(normal)];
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
    if (this.piziTile) {
      const pid = codeToId(this.piziTile);
      if (pid >= 0) counts[pid] += 1;
    }
    if (viewerSeat >= 0 && viewerSeat < 4) {
      for (const t of this.players[viewerSeat].hand) {
        const id = codeToId(t);
        if (id >= 0) counts[id] += 1;
      }
    }
    for (const t of this.claimedHuTiles) {
      const id = codeToId(t);
      if (id >= 0) counts[id] += 1;
    }
    for (const p of this.players) {
      for (const m of p.melds) {
        for (const t of getMeldTileCodes(m)) {
          const id = codeToId(t);
          if (id >= 0) counts[id] += 1;
        }
      }
      for (const bg of p.bonusGangs) {
        const id = codeToId(bg.tile);
        if (id >= 0) counts[id] += 1;
      }
      for (const t of p.discards) {
        const id = codeToId(t);
        if (id >= 0) counts[id] += 1;
      }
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
      if (idx === -1) return false;
      hand.splice(idx, 1);
    }
    this.players[seat].hand = this._sortHand(hand);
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
        return [...this._sortHand(copy), pl.lastDrawnTile];
      }
    }
    return this._sortHand(pl.hand);
  }

  getPendingSeats() {
    if (this.phase === 'FINISHED') return [];
    const seats = [0, 1, 2, 3];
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

  getValidDiscards(seat) {
    const p = this.players[seat];
    if (!p || p.hasWon) return [];
    if (this.remainingWall > 0) {
      const normal = p.hand.filter((t) => !isSpecialGangTile(t, this.piziTile, this.laiziTile));
      return [...new Set(normal)];
    }
    return [...new Set(p.hand)];
  }

  _evalTurnHu(seat) {
    const p = this.players[seat];
    const isGangShangHua = this.lastActionWasGang && this.lastGangEntry?.gangSeat === seat;
    const isHaiDiLaoYue = this.remainingWall === 0;

    return evaluateHu(p.hand, p.melds, {
      isZimo: true,
      isGangShangHua,
      isHaiDiLaoYue,
      bonusGangs: p.bonusGangs,
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      rules: this.rules,
    });
  }

  _collectSpecialGangActions(p) {
    if (this.remainingWall <= 0) return [];
    const actions = [];
    if (p.hand.includes(HONGZHONG)) {
      actions.push({ type: 'HONGZHONG_GANG', tile: HONGZHONG });
    }
    if (this.piziTile && this.piziTile !== HONGZHONG && p.hand.includes(this.piziTile)) {
      actions.push({ type: 'PIZI_GANG', tile: this.piziTile });
    }
    if (this.laiziTile && p.hand.includes(this.laiziTile)) {
      actions.push({ type: 'LAIZI_GANG', tile: this.laiziTile });
    }
    return actions;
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
      }

      actions.push(...this._collectSpecialGangActions(p));

      if (this.subPhase === 'TURN_ACTION' && this.remainingWall > 0) {
        const counts = countsFromTiles(p.hand);
        for (let id = 0; id < HAND_KIND_COUNT; id += 1) {
          if (counts[id] === 4) {
            const code = ALL_TILES[id];
            if (!isSpecialGangTile(code, this.piziTile, this.laiziTile)) {
              actions.push({ type: 'AN_GANG', tile: code });
            }
          }
        }
        for (const meld of p.melds) {
          if (
            meld.type === 'PENG' &&
            p.hand.includes(meld.tile) &&
            !isSpecialGangTile(meld.tile, this.piziTile, this.laiziTile)
          ) {
            actions.push({ type: 'BU_GANG', tile: meld.tile });
          }
        }
      }

      const validDiscards = this.getValidDiscards(seat);
      if (validDiscards.length > 0) {
        actions.push({ type: 'DISCARD', tiles: validDiscards });
      }
      return actions;
    }

    if (
      (this.subPhase === 'CLAIM_DISCARD' || this.subPhase === 'CLAIM_QIANG_GANG') &&
      this.pendingClaim
    ) {
      if (this.pendingClaim.responses[seat] !== undefined) return [];
      return this.pendingClaim.optionsBySeat[seat] || [];
    }

    return [];
  }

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

      if (['HONGZHONG_GANG', 'PIZI_GANG', 'LAIZI_GANG'].includes(action.type)) {
        return this._handleSpecialGang(seat, action.type, action.tile);
      }

      if (this.subPhase === 'DISCARD_ONLY') {
        return { ok: false, error: '吃/碰后请打出一张牌或杠出特殊牌' };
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
      if (this.remainingWall > 0 && isSpecialGangTile(tile, this.piziTile, this.laiziTile)) {
        return { ok: false, error: '红中、皮子、赖子不可直接打出，请杠出' };
      }
      return { ok: false, error: '无法打出该牌' };
    }

    const p = this.players[seat];
    this._removeTilesFromHand(seat, [tile]);
    p.discards.push(tile);
    p.passedHuMaxFan = null;
    this.turnCount += 1;
    this.lastDiscard = { seat, tile };
    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    this._addEvent({ type: 'DISCARD', seat, tile, label: tileLabel(tile) });

    // 红中/皮子/赖子打出后（仅牌墙为空时可能发生）不可被吃碰杠胡
    if (isSpecialGangTile(tile, this.piziTile, this.laiziTile)) {
      this._advanceTurnFrom(seat);
      return { ok: true };
    }

    const optionsBySeat = {};
    let anyClaim = false;

    for (let offset = 1; offset <= 3; offset += 1) {
      const s = (seat + offset) % 4;
      const opp = this.players[s];
      if (opp.hasWon) continue;

      const opts = [];
      const huEval = evaluateHu([...opp.hand, tile], opp.melds, {
        isZimo: false,
        bonusGangs: opp.bonusGangs,
        piziTile: this.piziTile,
        laiziTile: this.laiziTile,
        rules: this.rules,
      });

      if (huEval.valid && huEval.fan > (opp.passedHuMaxFan ?? -1)) {
        opts.push({
          type: 'HU',
          fan: huEval.fan,
          score: huEval.score,
          patterns: huEval.patterns,
          evalRes: huEval,
        });
      }

      const count = opp.hand.filter((t) => t === tile).length;
      if (count === 3 && this.remainingWall > 0) {
        opts.push({ type: 'MING_GANG', tile });
      }
      if (count >= 2) {
        opts.push({ type: 'PENG', tile });
      }

      // 仅下家可吃牌（仅限数牌且非皮子/赖子）
      if (offset === 1 && isSuitId(codeToId(tile))) {
        const chiOpts = this._findChiOptions(opp.hand, tile);
        opts.push(...chiOpts);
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
      optionsBySeat,
      responses: {},
    };
    return { ok: true };
  }

  _findChiOptions(hand, tile) {
    const s = tileSuit(tile);
    const r = tileRank(tile);
    const candidates = [];
    if (r >= 3) candidates.push([r - 2, r - 1]);
    if (r >= 2 && r <= 8) candidates.push([r - 1, r + 1]);
    if (r <= 7) candidates.push([r + 1, r + 2]);

    const res = [];
    for (const [r1, r2] of candidates) {
      const t1 = `${s}${r1}`;
      const t2 = `${s}${r2}`;
      if (isSpecialGangTile(t1, this.piziTile, this.laiziTile)) continue;
      if (isSpecialGangTile(t2, this.piziTile, this.laiziTile)) continue;
      if (hand.includes(t1) && hand.includes(t2)) {
        const tiles = [t1, t2, tile].sort((a, b) => tileRank(a) - tileRank(b));
        res.push({ type: 'CHI', tile, useTiles: [t1, t2], tiles });
      }
    }
    return res;
  }

  _handleSpecialGang(seat, gangType, requestedTile) {
    if (this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，不能杠牌' };
    }
    const p = this.players[seat];
    let expectedTile = null;
    if (gangType === 'HONGZHONG_GANG') expectedTile = HONGZHONG;
    else if (gangType === 'PIZI_GANG' && this.piziTile !== HONGZHONG) expectedTile = this.piziTile;
    else if (gangType === 'LAIZI_GANG') expectedTile = this.laiziTile;

    if (!expectedTile || (requestedTile && requestedTile !== expectedTile)) {
      return { ok: false, error: '无效的杠牌类型' };
    }
    if (!p.hand.includes(expectedTile)) {
      return { ok: false, error: '手牌中没有该杠牌' };
    }

    this._removeTilesFromHand(seat, [expectedTile]);
    p.bonusGangs.push({ type: gangType, tile: expectedTile });

    const label = SPECIAL_GANG_LABELS[gangType];
    this._addEvent({
      type: 'GANG',
      gangType,
      label,
      seat,
      tile: expectedTile,
    });

    this._drawAfterGang(seat, { gangSeat: seat, gangType });
    return { ok: true };
  }

  _handleSelfHu(seat) {
    const p = this.players[seat];
    const huEval = this._evalTurnHu(seat);
    if (!huEval.valid) {
      return { ok: false, error: huEval.reason || '当前无法胡牌' };
    }

    const isGangShangHua = this.lastActionWasGang && this.lastGangEntry?.gangSeat === seat;
    const winTile = p.lastDrawnTile || p.hand[p.hand.length - 1];
    const concealedBefore = [...p.hand];
    const winIdx = concealedBefore.lastIndexOf(winTile);
    if (winIdx !== -1) concealedBefore.splice(winIdx, 1);

    const payRes = calculateHuPayments({
      winnerSeat: seat,
      fromSeat: seat,
      isZimo: true,
      isQiangGang: false,
      huEval,
      players: this.players,
      rules: this.rules,
    });

    for (const pay of payRes.payments) {
      this._transfer(pay.fromSeat, seat, pay.amount);
    }

    this.winCounter += 1;
    p.hasWon = true;
    p.lastDrawnTile = null;
    p.winOrder = this.winCounter;
    p.winInfo = {
      winOrder: this.winCounter,
      isZimo: true,
      isGangShangHua,
      isDaHu: huEval.isDaHu,
      isHard: huEval.isHard,
      isJinDing: payRes.isJinDing,
      baoSeat: payRes.baoSeat,
      baoReason: payRes.baoReason,
      fromSeat: seat,
      winTile,
      concealedHand: concealedBefore,
      fullHand: this._sortHand([...p.hand]),
      melds: [...p.melds],
      bonusGangs: [...p.bonusGangs],
      patterns: huEval.patterns,
      fan: huEval.fan,
      totalGain: payRes.totalGain,
      payments: payRes.payments,
      breakdown: payRes.breakdown,
    };

    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    this._addEvent({
      type: 'HU',
      seat,
      isZimo: true,
      isGangShangHua,
      isJinDing: payRes.isJinDing,
      fromSeat: seat,
      winTile,
      patterns: huEval.patterns,
      fan: huEval.fan,
      totalGain: payRes.totalGain,
    });

    this._finishRound('hu');
    return { ok: true };
  }

  _handleAnGang(seat, tile) {
    if (this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，不能杠牌' };
    }
    if (isSpecialGangTile(tile, this.piziTile, this.laiziTile)) {
      return { ok: false, error: '特殊牌请直接杠出，不可暗杠' };
    }
    const p = this.players[seat];
    const count = p.hand.filter((t) => t === tile).length;
    if (count !== 4) {
      return { ok: false, error: '手牌不足4张，无法暗杠' };
    }

    this._removeTilesFromHand(seat, [tile, tile, tile, tile]);
    p.melds.push({ type: 'AN_GANG', tile, fromSeat: seat });

    this._addEvent({
      type: 'GANG',
      gangType: 'AN_GANG',
      label: '暗杠',
      seat,
      tile,
    });

    this._drawAfterGang(seat, { gangSeat: seat, gangType: 'AN_GANG' });
    return { ok: true };
  }

  _handleBuGang(seat, tile) {
    if (this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，不能补杠' };
    }
    if (isSpecialGangTile(tile, this.piziTile, this.laiziTile)) {
      return { ok: false, error: '特殊牌不可补杠' };
    }
    const p = this.players[seat];
    const meldIdx = p.melds.findIndex((m) => m.type === 'PENG' && m.tile === tile);
    if (meldIdx === -1 || !p.hand.includes(tile)) {
      return { ok: false, error: '无法补杠该牌' };
    }

    const optionsBySeat = {};
    let anyQiang = false;
    for (let offset = 1; offset <= 3; offset += 1) {
      const s = (seat + offset) % 4;
      const opp = this.players[s];
      if (opp.hasWon) continue;
      const huEval = evaluateHu([...opp.hand, tile], opp.melds, {
        isZimo: false,
        isQiangGang: true,
        bonusGangs: opp.bonusGangs,
        piziTile: this.piziTile,
        laiziTile: this.laiziTile,
        rules: this.rules,
      });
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

    this._addEvent({
      type: 'GANG',
      gangType: 'BU_GANG',
      label: '补杠',
      seat,
      tile,
    });

    this._drawAfterGang(seat, { gangSeat: seat, gangType: 'BU_GANG' });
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
    let matched = null;
    if (action.type === 'CHI') {
      const chiOpts = opts.filter((o) => o.type === 'CHI');
      if (Array.isArray(action.useTiles) && action.useTiles.length === 2) {
        const req = [...action.useTiles].sort();
        matched = chiOpts.find((o) => {
          const cur = [...o.useTiles].sort();
          return cur[0] === req[0] && cur[1] === req[1];
        });
      } else {
        matched = chiOpts[0] || null;
      }
    } else {
      matched = opts.find((o) => o.type === action.type) || null;
    }

    if (!matched) {
      return { ok: false, error: '无效的响应操作' };
    }

    const huOpt = opts.find((o) => o.type === 'HU');
    if (huOpt && action.type !== 'HU') {
      const p = this.players[seat];
      p.passedHuMaxFan = Math.max(p.passedHuMaxFan ?? -1, huOpt.fan);
    }

    claim.responses[seat] = matched;

    // 1. 先检查全部可胡玩家是否响应
    const huEligibleSeats = Object.keys(claim.optionsBySeat)
      .map(Number)
      .filter((s) => claim.optionsBySeat[s].some((o) => o.type === 'HU'));

    if (!huEligibleSeats.every((s) => claim.responses[s] !== undefined)) {
      return { ok: true };
    }

    const huWinners = [];
    for (let offset = 1; offset <= 3; offset += 1) {
      const s = (claim.fromSeat + offset) % 4;
      if (claim.responses[s]?.type === 'HU') {
        huWinners.push(s);
      }
    }

    if (huWinners.length > 0) {
      this._resolveClaimHu(claim, huWinners);
      return { ok: true };
    }

    // 2. 无人抢杠胡则完成补杠
    if (claim.kind === 'QIANG_GANG') {
      this.pendingClaim = null;
      this._completeBuGang(claim.fromSeat, claim.tile, claim.meldIdx);
      return { ok: true };
    }

    // 3. 等待其余可吃/碰/杠玩家答复
    const allSeats = Object.keys(claim.optionsBySeat).map(Number);
    if (!allSeats.every((s) => claim.responses[s] !== undefined)) {
      return { ok: true };
    }

    let gangSeat = null;
    let pengSeat = null;
    let chiSeat = null;
    let chiOpt = null;
    for (const s of allSeats) {
      const resp = claim.responses[s];
      if (resp.type === 'MING_GANG') gangSeat = s;
      else if (resp.type === 'PENG') pengSeat = s;
      else if (resp.type === 'CHI') {
        chiSeat = s;
        chiOpt = resp;
      }
    }

    this.pendingClaim = null;

    if (gangSeat !== null) {
      const p = this.players[gangSeat];
      const fromSeat = claim.fromSeat;
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === claim.tile) river.pop();

      this._removeTilesFromHand(gangSeat, [claim.tile, claim.tile, claim.tile]);
      p.melds.push({ type: 'MING_GANG', tile: claim.tile, fromSeat });
      p.passedHuMaxFan = null;

      this._addEvent({
        type: 'GANG',
        gangType: 'MING_GANG',
        label: '明杠',
        seat: gangSeat,
        fromSeat,
        tile: claim.tile,
      });

      this._drawAfterGang(gangSeat, { gangSeat, gangType: 'MING_GANG' });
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

    if (chiSeat !== null && chiOpt) {
      const p = this.players[chiSeat];
      const fromSeat = claim.fromSeat;
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === claim.tile) river.pop();

      this._removeTilesFromHand(chiSeat, chiOpt.useTiles);
      p.melds.push({ type: 'CHI', tile: claim.tile, tiles: chiOpt.tiles, fromSeat });
      p.passedHuMaxFan = null;
      this.currentTurnSeat = chiSeat;
      this.subPhase = 'DISCARD_ONLY';

      this._addEvent({
        type: 'CHI',
        seat: chiSeat,
        fromSeat,
        tile: claim.tile,
        tiles: chiOpt.tiles,
      });
      return { ok: true };
    }

    this._advanceTurnFrom(claim.fromSeat);
    return { ok: true };
  }

  _resolveClaimHu(claim, huWinners) {
    const fromSeat = claim.fromSeat;
    const tile = claim.tile;
    const isQiangGang = claim.kind === 'QIANG_GANG';
    this.pendingClaim = null;

    if (claim.kind === 'DISCARD') {
      const river = this.players[fromSeat].discards;
      if (river[river.length - 1] === tile) river.pop();
      this.claimedHuTiles.push(tile);
    } else if (isQiangGang) {
      this._removeTilesFromHand(fromSeat, [tile]);
      this.claimedHuTiles.push(tile);
    }

    const isMulti = huWinners.length > 1;
    for (const winnerSeat of huWinners) {
      const p = this.players[winnerSeat];
      const huOpt = claim.optionsBySeat[winnerSeat].find((o) => o.type === 'HU');
      const huEval = huOpt.evalRes;

      const payRes = calculateHuPayments({
        winnerSeat,
        fromSeat,
        isZimo: false,
        isQiangGang,
        huEval,
        players: this.players,
        rules: this.rules,
      });

      for (const pay of payRes.payments) {
        this._transfer(pay.fromSeat, winnerSeat, pay.amount);
      }

      this.winCounter += 1;
      p.hasWon = true;
      p.winOrder = this.winCounter;
      p.winInfo = {
        winOrder: this.winCounter,
        isZimo: false,
        isQiangGang,
        isMultiHu: isMulti,
        isDaHu: huEval.isDaHu,
        isHard: huEval.isHard,
        isJinDing: payRes.isJinDing,
        baoSeat: payRes.baoSeat,
        baoReason: payRes.baoReason,
        fromSeat,
        winTile: tile,
        concealedHand: [...p.hand],
        fullHand: this._sortHand([...p.hand, tile]),
        melds: [...p.melds],
        bonusGangs: [...p.bonusGangs],
        patterns: huEval.patterns,
        fan: huEval.fan,
        totalGain: payRes.totalGain,
        payments: payRes.payments,
        breakdown: payRes.breakdown,
      };

      this._addEvent({
        type: 'HU',
        seat: winnerSeat,
        isZimo: false,
        isQiangGang,
        isMultiHu: isMulti,
        isJinDing: payRes.isJinDing,
        fromSeat,
        winTile: tile,
        patterns: huEval.patterns,
        fan: huEval.fan,
        totalGain: payRes.totalGain,
      });
    }

    this._finishRound('hu');
  }

  _advanceTurnFrom(seat) {
    this.lastActionWasGang = false;
    this.lastGangEntry = null;

    if (this.remainingWall <= 0) {
      this._finishRound('wall_empty');
      return;
    }

    const nextSeat = (seat + 1) % 4;
    const tile = this.deck[this.wallCursor++];
    this.players[nextSeat].hand.push(tile);
    this.players[nextSeat].lastDrawnTile = tile;
    this.players[nextSeat].passedHuMaxFan = null;
    this.currentTurnSeat = nextSeat;
    this.subPhase = 'TURN_ACTION';
    this._addEvent({ type: 'DRAW', seat: nextSeat, remainingWall: this.remainingWall });
  }

  _buildSettlementNotes() {
    const notes = [`🎲 皮子：${tileLabel(this.piziTile)} → 赖子：${tileLabel(this.laiziTile)}`];
    const winners = this.players.filter((p) => p.hasWon && p.winInfo);
    if (winners.length === 0) {
      notes.push('💨 荒庄流局，本局不扣分，下局连庄');
      return notes;
    }

    for (const w of winners) {
      const info = w.winInfo;
      if (info.isJinDing) {
        const capScore = (this.rules.baseScore || 1) * (this.rules.capMultiplier || 40);
        notes.push(`🏆 触发金顶！三家均满封顶，按 ${Math.round(capScore * 1.25)} 分/家结算`);
      }
      if (info.baoSeat !== null && info.baoSeat !== undefined) {
        notes.push(
          `⚠️ ${info.baoReason}：由座位${info.baoSeat + 1} 独自赔付全部 ${info.totalGain} 分`
        );
      }
      const loserDesc = (info.breakdown || [])
        .map((b) => {
          const tags = [];
          if (b.dianPaoFan > 0) tags.push('点炮+1');
          if (b.loserKaiKouFan > 0) tags.push(`开口+${b.loserKaiKouFan}`);
          if (b.loserGangFan > 0) tags.push(`杠+${b.loserGangFan}`);
          if (b.isJinDing) tags.push('金顶');
          else if (b.isCapped) tags.push('封顶');
          const tagStr = tags.length > 0 ? `（${tags.join(' · ')}）` : '';
          return `座位${b.seat + 1} ${b.fan}番=${b.amount}分${tagStr}`;
        })
        .join('；');
      if (loserDesc) {
        notes.push(`📊 算番明细：${loserDesc}`);
      }
    }
    return notes;
  }

  _formatPlayerHandType(p, waits, kaiKouCount) {
    if (p.hasWon && p.winInfo) {
      const method = p.winInfo.isZimo ? '自摸' : p.winInfo.isQiangGang ? '抢杠胡' : '接炮';
      const hardLbl = p.winInfo.isHard ? '硬胡' : '软胡';
      const pats = (p.winInfo.patterns || []).map((x) => x.name).join(' + ') || '屁胡';
      return `${method}·${hardLbl} ${p.winInfo.fan}番${p.winInfo.isJinDing ? '·金顶' : ''}（${pats}）`;
    }
    if (Array.isArray(waits) && waits.length > 0) {
      const sortedWaits = [...waits].sort((a, b) => (b.fan || 0) - (a.fan || 0));
      const bestWait = sortedWaits[0];
      const maxFan = bestWait.fan || 0;
      const waitLabels = waits.slice(0, 6).map((w) => tileLabel(w.tile)).join('/');
      const waitStr = waits.length > 6 ? `${waitLabels}等${waits.length}张` : waitLabels;
      const bestPats = (bestWait.patterns || []).map((x) => x.name).join('+');
      return `听牌（听 ${waitStr} · 最高${maxFan}番${bestPats ? `·${bestPats}` : ''}）`;
    }
    return kaiKouCount === 0 ? '未开口（未听牌）' : '已开口·未听牌';
  }

  _finishRound(endReason) {
    this.endReason = endReason;
    this.phase = 'FINISHED';
    this.subPhase = null;
    this.pendingClaim = null;

    const firstWinners = this.players.filter((p) => p.winOrder === 1);
    if (firstWinners.length >= 1) {
      this.nextDealerSeat = firstWinners[0].seat;
    } else {
      // 荒庄连庄
      this.nextDealerSeat = this.dealerSeat;
    }

    const firstWinInfo = firstWinners[0]?.winInfo || null;
    const isJinDing = this.players.some((p) => p.winInfo?.isJinDing);
    const baoInfo =
      firstWinInfo && firstWinInfo.baoSeat !== null && firstWinInfo.baoSeat !== undefined
        ? {
            winnerSeat: firstWinners[0].seat,
            baoSeat: firstWinInfo.baoSeat,
            reason: firstWinInfo.baoReason,
            amount: firstWinInfo.totalGain,
          }
        : null;

    this.settlement = {
      variantId: this.variantId,
      category: 'mahjong',
      roundNumber: this.roundNumber,
      dealerSeat: this.dealerSeat,
      nextDealerSeat: this.nextDealerSeat,
      remainingWall: this.remainingWall,
      endReason,
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      isJinDing,
      baoInfo,
      notes: this._buildSettlementNotes(),
      deltas: [...this.roundDeltas],
      players: this.players.map((p) => {
        const kaiKouCount = countKaiKou(p.melds);
        let waits = [];
        if (!p.hasWon && p.hand.length + p.melds.length * 3 === 13) {
          waits = getTingOptions(
            p.hand,
            p.melds,
            {
              bonusGangs: p.bonusGangs,
              piziTile: this.piziTile,
              laiziTile: this.laiziTile,
              rules: this.rules,
            },
            this._visibleCountsForSeat(p.seat)
          );
        }
        return {
          seat: p.seat,
          hasWon: p.hasWon,
          winOrder: p.winOrder,
          winInfo: p.winInfo,
          kaiKouCount,
          hand: this._sortHand(p.hand),
          melds: [...p.melds],
          bonusGangs: [...p.bonusGangs],
          handType: this._formatPlayerHandType(p, waits, kaiKouCount),
          isTing: !p.hasWon && waits.length > 0,
          tingWaits: waits.map((w) => ({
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
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      isJinDing: false,
      baoInfo: null,
      notes: [],
      deltas: [0, 0, 0, 0],
      players: this.players.map((p) => ({
        seat: p.seat,
        hasWon: p.hasWon,
        winOrder: p.winOrder,
        winInfo: p.winInfo,
        kaiKouCount: countKaiKou(p.melds),
        hand: this._sortHand(p.hand),
        melds: [...p.melds],
        bonusGangs: [...p.bonusGangs],
        handType: p.hasWon ? this._formatPlayerHandType(p, [], countKaiKou(p.melds)) : '提前结束',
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
      const ctx = {
        bonusGangs: p.bonusGangs,
        piziTile: this.piziTile,
        laiziTile: this.laiziTile,
        rules: this.rules,
        validDiscards,
      };
      if (
        (this.subPhase === 'TURN_ACTION' || this.subPhase === 'DISCARD_ONLY') &&
        this.currentTurnSeat === viewerSeat
      ) {
        tingHints = getDiscardTingHints(p.hand, p.melds, ctx, visible);
      } else if (p.hand.length + p.melds.length * 3 === 13) {
        currentTingWaits = getTingOptions(p.hand, p.melds, ctx, visible);
      }
    }

    const revealAllHands = this.phase === 'FINISHED';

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
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      hongzhongTile: HONGZHONG,
      validActions,
      validDiscards,
      tingHints,
      currentTingWaits,
      roundDeltas: [...this.roundDeltas],
      events: this.events.slice(-15),
      settlement: this.settlement,
      players: this.players.map((pl) => {
        const isSelf = pl.seat === viewerSeat;
        const showHand = isSelf || revealAllHands || pl.hasWon;
        return {
          seat: pl.seat,
          handCount: pl.hand.length,
          hand: showHand ? this._formatDisplayHand(pl) : null,
          hasDrawnTile: this._hasActiveDrawnTile(pl),
          melds: pl.melds,
          bonusGangs: pl.bonusGangs,
          kaiKouCount: countKaiKou(pl.melds),
          discards: pl.discards,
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
      piziTile: this.piziTile,
      laiziTile: this.laiziTile,
      hongzhongTile: HONGZHONG,
      roundDeltas: [...this.roundDeltas],
      events: this.events.slice(-25),
      settlement: this.settlement,
      players: this.players.map((pl) => ({
        seat: pl.seat,
        handCount: pl.hand.length,
        hand: this._formatDisplayHand(pl),
        hasDrawnTile: this._hasActiveDrawnTile(pl),
        melds: pl.melds,
        bonusGangs: pl.bonusGangs,
        kaiKouCount: countKaiKou(pl.melds),
        discards: pl.discards,
        hasWon: pl.hasWon,
        winOrder: pl.winOrder,
        winInfo: pl.winInfo,
      })),
    };
  }
}
