import crypto from 'node:crypto';
import {
  SUITS,
  SUIT_NAMES,
  TILE_KIND_COUNT,
  codeToId,
  countsFromTiles,
  shuffleDeck,
  sortHand,
  tileRank,
  tileSuit,
  tileLabel,
} from '../../tiles.js';
import { SichuanMahjongRound } from '../sichuan/round.js';
import { getTingOptions } from '../sichuan/scoring.js';
import { SKILL_CATALOG_PUBLIC, SKILL_MAP, dealSkillsForRound } from './skills.js';

function randomInt(max) {
  return crypto.randomInt(0, max);
}

function randomPick(list) {
  return list[randomInt(list.length)];
}

/** 评估每张手牌的局部协同分（高分=核心好牌，低分=孤张/废牌） */
export function tileSynergyScore(tile, counts, voidSuit) {
  if (voidSuit && tileSuit(tile) === voidSuit) return -100;
  const id = codeToId(tile);
  if (id < 0) return -50;
  const rank = tileRank(tile);
  let syn = (counts[id] - 1) * 8;
  if (rank > 1 && counts[id - 1] > 0) syn += 4;
  if (rank < 9 && counts[id + 1] > 0) syn += 4;
  if (rank > 2 && counts[id - 2] > 0) syn += 2;
  if (rank < 8 && counts[id + 2] > 0) syn += 2;
  if (rank >= 3 && rank <= 7) syn += 1;
  return syn;
}

/** 评估 13 张手牌的整体向听潜力分（用于神抽挑选非立即胡听时的最优牌） */
function evaluateDrawPotential(hand14, melds, voidSuit) {
  const counts = countsFromTiles(hand14);
  let score = 0;
  if (voidSuit) {
    for (const t of hand14) {
      if (tileSuit(t) === voidSuit) score -= 90;
    }
  }
  let pairs = 0;
  for (let id = 0; id < 27; id += 1) {
    if (counts[id] >= 2) pairs += Math.floor(counts[id] / 2);
  }
  if (melds.length === 0 && pairs >= 4) score += pairs * 18;

  const work = Int8Array.from(counts);
  for (let id = 0; id < 27; id += 1) {
    if (work[id] >= 3) {
      work[id] -= 3;
      score += 34;
    }
  }
  for (let s = 0; s < 3; s += 1) {
    const base = s * 9;
    for (let r = 0; r <= 6; r += 1) {
      const id = base + r;
      while (work[id] > 0 && work[id + 1] > 0 && work[id + 2] > 0) {
        work[id] -= 1;
        work[id + 1] -= 1;
        work[id + 2] -= 1;
        score += 30;
      }
    }
  }
  for (let id = 0; id < 27; id += 1) {
    if (work[id] >= 2) {
      work[id] -= 2;
      score += 16;
    }
  }
  for (let s = 0; s < 3; s += 1) {
    const base = s * 9;
    for (let r = 0; r < 9; r += 1) {
      const id = base + r;
      if (work[id] <= 0) continue;
      if (r <= 7 && work[id + 1] > 0) score += r === 0 || r === 7 ? 7 : 13;
      if (r <= 6 && work[id + 2] > 0) score += 6;
    }
  }
  return score;
}

function emptyDebuffs() {
  return {
    blindDiscard: false,
    frozenTurns: 0,
    sealTurns: 0,
    exposedTurns: 0,
    bounty: false,
  };
}

/**
 * 技能麻将（恶搞技能牌）单局状态机。
 * 完整沿用四川麻将（血战到底）流程，每人开局抽取若干技能牌，行牌回合内限主动释放 1 张。
 */
export class SkillMahjongRound extends SichuanMahjongRound {
  static variantId = 'skill';

  /**
   * @param {Object} options 同 SichuanMahjongRound，另支持（主要用于测试）：
   *   fixedSkillHands  长度为 4 的 skillId[][] 数组，强制指定每位玩家的初始技能牌
   */
  constructor(options = {}) {
    super(options);
    this.variantId = SkillMahjongRound.variantId;
    this.nextSkillInstanceId = 1;
    const makeId = () => `sk_${this.nextSkillInstanceId++}`;

    const forced =
      Array.isArray(options.fixedSkillHands) && options.fixedSkillHands.length === 4
        ? options.fixedSkillHands
        : null;

    if (forced) {
      this.skills = forced.map((list) =>
        (Array.isArray(list) ? list : [])
          .filter((id) => SKILL_MAP[id])
          .map((skillId) => ({ instanceId: makeId(), skillId }))
      );
    } else {
      this.skills = dealSkillsForRound(this.rules.skillsPerPlayer, this.rules.skillPool, makeId);
    }

    this.debuffs = [emptyDebuffs(), emptyDebuffs(), emptyDebuffs(), emptyDebuffs()];
    this.buffs = [
      { fanBoost: 0 },
      { fanBoost: 0 },
      { fanBoost: 0 },
      { fanBoost: 0 },
    ];
    this.skillUsedThisTurn = false;
    this.skillLog = [];
    this.skillTransfers = [];
    this.privateNoteSeq = 1;
    this.privateNotes = [null, null, null, null];
    this._skillNotesAttached = false;
  }

  _setPrivateNote(seat, text) {
    if (seat < 0 || seat > 3 || !text) return;
    this.privateNotes[seat] = {
      seq: this.privateNoteSeq++,
      ts: Date.now(),
      text,
    };
  }

  _recordSkillLog(entry) {
    this.skillLog.push({ ...entry, ts: Date.now() });
    if (this.skillLog.length > 80) this.skillLog.shift();
  }

  // ---- 派生钩子实现 ----
  _rulesForSeat(seat = null) {
    if (seat === null || seat === undefined || seat < 0 || seat > 3) return this.rules;
    const boost = this.buffs[seat]?.fanBoost || 0;
    if (boost <= 0) return this.rules;
    const baseMax = Number(this.rules.maxFan) > 0 ? Number(this.rules.maxFan) : 4;
    return { ...this.rules, maxFan: baseMax + boost };
  }

  _huExtraContext(seat = null) {
    if (seat === null || seat === undefined || seat < 0 || seat > 3) return {};
    const boost = this.buffs[seat]?.fanBoost || 0;
    if (boost <= 0) return {};
    return {
      extraPatterns: () => [{ name: `狂暴+${boost}番`, fan: boost, skill: true }],
    };
  }

  _canPeng(seat, _tile) {
    if (this.debuffs[seat]?.sealTurns > 0) return false;
    return true;
  }

  _canGang(seat, _gangType, _tile) {
    if (this.debuffs[seat]?.sealTurns > 0) return false;
    return true;
  }

  _huPaymentAmount(payerSeat, _winnerSeat, baseAmount) {
    if (this.debuffs[payerSeat]?.bounty) {
      return baseAmount * 2;
    }
    return baseAmount;
  }

  _onPlayingStarted() {
    this.skillUsedThisTurn = false;
  }

  _onTurnDraw(seat, _tile) {
    this.skillUsedThisTurn = false;
    if (this.phase === 'PLAYING' && this.subPhase === 'TURN_ACTION' && this.debuffs[seat]?.blindDiscard) {
      this.debuffs[seat].blindDiscard = false;
      const valid = this.getValidDiscards(seat);
      if (valid.length > 0) {
        const picked = randomPick(valid);
        this._addEvent({
          type: 'SKILL_TRIGGER',
          skillId: 'blind_discard',
          icon: SKILL_MAP.blind_discard.icon,
          name: SKILL_MAP.blind_discard.name,
          seat,
          summary: `🤪 手滑魔咒发作！不受控制随机打出了【${tileLabel(picked)}】`,
        });
        this._recordSkillLog({
          type: 'TRIGGER',
          skillId: 'blind_discard',
          icon: SKILL_MAP.blind_discard.icon,
          name: SKILL_MAP.blind_discard.name,
          seat,
          summary: `手滑魔咒发作，随机打出 ${tileLabel(picked)}`,
        });
        this._handleDiscard(seat, picked);
      }
    }
  }

  _onAfterDiscard(seat, _tile) {
    const d = this.debuffs[seat];
    if (!d) return;
    if (d.sealTurns > 0) d.sealTurns -= 1;
    if (d.exposedTurns > 0) d.exposedTurns -= 1;
  }

  _onPlayerWon(seat) {
    this.debuffs[seat] = emptyDebuffs();
  }

  _shouldRevealHand(pl, viewerSeat) {
    if (super._shouldRevealHand(pl, viewerSeat)) return true;
    return this.debuffs[pl.seat]?.exposedTurns > 0;
  }

  _visibleCountsForSeat(viewerSeat) {
    const counts = super._visibleCountsForSeat(viewerSeat);
    // 明牌对手的手牌对全桌公开，同步计入听牌剩余张数统计
    for (const p of this.players) {
      if (p.seat !== viewerSeat && !p.hasWon && this.debuffs[p.seat]?.exposedTurns > 0) {
        for (const t of p.hand) {
          const id = codeToId(t);
          if (id >= 0) counts[id] += 1;
        }
      }
    }
    return counts;
  }

  _findNextTurnSeat(seat) {
    let cursor = seat;
    for (let step = 0; step < 16; step += 1) {
      let nextSeat = null;
      for (let offset = 1; offset <= 4; offset += 1) {
        const s = this._seatAtOffset(cursor, offset);
        if (!this.players[s].hasWon) {
          nextSeat = s;
          break;
        }
      }
      if (nextSeat === null) return null;
      if (this.debuffs[nextSeat]?.frozenTurns > 0) {
        this.debuffs[nextSeat].frozenTurns -= 1;
        this._addEvent({
          type: 'SKILL_TRIGGER',
          skillId: 'freeze_turn',
          icon: SKILL_MAP.freeze_turn.icon,
          name: SKILL_MAP.freeze_turn.name,
          seat: nextSeat,
          summary: '🧊 冰封跳过生效！本回合被冻住跳过',
        });
        this._recordSkillLog({
          type: 'TRIGGER',
          skillId: 'freeze_turn',
          icon: SKILL_MAP.freeze_turn.icon,
          name: SKILL_MAP.freeze_turn.name,
          seat: nextSeat,
          summary: '冰封跳过生效，跳过本回合',
        });
        cursor = nextSeat;
        continue;
      }
      return nextSeat;
    }
    return null;
  }

  // ---- 技能可用性校验与目标枚举 ----
  _getValidTargetsForSkill(seat, skillId) {
    const def = SKILL_MAP[skillId];
    if (!def || def.passive) return [];
    const opps = this.players.filter((p) => p.seat !== seat && !p.hasWon).map((p) => p.seat);
    switch (skillId) {
      case 'force_reque':
        return opps.filter((s) => this.players[s].voidSuit !== null);
      case 'steal_swap':
        return opps.filter((s) => this.players[s].hand.length > 0);
      case 'blind_discard':
        return opps.filter((s) => !this.debuffs[s].blindDiscard);
      case 'freeze_turn':
        return opps.filter((s) => this.debuffs[s].frozenTurns <= 0);
      case 'seal_melds':
        return opps;
      case 'expose_hand':
        return opps;
      case 'bounty_mark':
        return opps.filter((s) => !this.debuffs[s].bounty);
      case 'steal_skill':
        return opps.filter((s) => this.skills[s].length > 0);
      default:
        return [];
    }
  }

  _canCastSkillNow(seat, entry) {
    if (!entry) return false;
    const def = SKILL_MAP[entry.skillId];
    if (!def || def.passive) return false;
    if (this.phase !== 'PLAYING' || this.subPhase !== 'TURN_ACTION') return false;
    if (seat !== this.currentTurnSeat || this.players[seat].hasWon || this.skillUsedThisTurn) return false;

    if (def.targetType === 'opponent' || def.targetType === 'opponent_and_tile') {
      if (this._getValidTargetsForSkill(seat, def.id).length === 0) return false;
    }
    if (def.targetType === 'self_tile' || def.targetType === 'opponent_and_tile') {
      if (this.players[seat].hand.length === 0) return false;
    }
    if (def.id === 'god_draw' && this.remainingWall <= 0) return false;
    if (def.id === 'extort_tax' && !this.players.some((p) => p.seat !== seat && !p.hasWon)) return false;
    if (def.id === 'chaos_shuffle' && this.activeSeats.length < 2) return false;
    return true;
  }

  getValidActions(seat) {
    const actions = super.getValidActions(seat);
    if (
      this.phase === 'PLAYING' &&
      this.subPhase === 'TURN_ACTION' &&
      seat === this.currentTurnSeat &&
      !this.players[seat].hasWon &&
      !this.skillUsedThisTurn
    ) {
      const castable = this.skills[seat]
        .filter((entry) => this._canCastSkillNow(seat, entry))
        .map((entry) => {
          const def = SKILL_MAP[entry.skillId];
          return {
            instanceId: entry.instanceId,
            skillId: def.id,
            targetType: def.targetType,
            validTargets:
              def.targetType === 'opponent' || def.targetType === 'opponent_and_tile'
                ? this._getValidTargetsForSkill(seat, def.id)
                : [],
          };
        });
      if (castable.length > 0) {
        actions.push({ type: 'CAST_SKILL', skills: castable });
      }
    }
    return actions;
  }

  performAction(seat, action) {
    if (action?.type === 'CAST_SKILL') {
      return this._handleCastSkill(seat, action);
    }
    return super.performAction(seat, action);
  }

  // ---- 技能释放核心逻辑 ----
  _pickWorstTile(seat) {
    const p = this.players[seat];
    const counts = countsFromTiles(p.hand);
    let bestTile = p.hand[0];
    let bestScore = Infinity;
    for (const t of p.hand) {
      const sc = tileSynergyScore(t, counts, p.voidSuit);
      if (sc < bestScore) {
        bestScore = sc;
        bestTile = t;
      }
    }
    return bestTile;
  }

  _pickBestTile(seat) {
    const p = this.players[seat];
    const counts = countsFromTiles(p.hand);
    let bestTile = p.hand[0];
    let bestScore = -Infinity;
    for (const t of p.hand) {
      const sc = tileSynergyScore(t, counts, p.voidSuit);
      if (sc > bestScore) {
        bestScore = sc;
        bestTile = t;
      }
    }
    return bestTile;
  }

  _computeRequeSuit(targetSeat) {
    const p = this.players[targetSeat];
    const currentVoid = p.voidSuit;
    const suitCounts = { W: 0, T: 0, B: 0 };
    const meldSuits = new Set();
    for (const t of p.hand) {
      const s = tileSuit(t);
      if (suitCounts[s] !== undefined) suitCounts[s] += 1;
    }
    for (const m of p.melds) {
      meldSuits.add(tileSuit(m.tile));
    }
    const candidates = SUITS.filter((s) => s !== currentVoid);
    const nonMeldCandidates = candidates.filter((s) => !meldSuits.has(s));
    const pool = nonMeldCandidates.length > 0 ? nonMeldCandidates : candidates;
    pool.sort((a, b) => suitCounts[b] - suitCounts[a]);
    return pool[0] || currentVoid;
  }

  _handleCastSkill(seat, action) {
    if (this.phase !== 'PLAYING' || this.subPhase !== 'TURN_ACTION') {
      return { ok: false, error: '仅在自己摸牌后的出牌回合可释放技能' };
    }
    if (seat !== this.currentTurnSeat) {
      return { ok: false, error: '还没轮到您操作' };
    }
    if (this.players[seat].hasWon) {
      return { ok: false, error: '已胡牌不可释放技能' };
    }
    if (this.skillUsedThisTurn) {
      return { ok: false, error: '本回合已释放过技能，下回合再用吧' };
    }

    const idx = this.skills[seat].findIndex((s) => s.instanceId === action.instanceId);
    if (idx === -1) {
      return { ok: false, error: '没有该技能牌' };
    }
    const entry = this.skills[seat][idx];
    const def = SKILL_MAP[entry.skillId];
    if (!def || def.passive) {
      return { ok: false, error: '被动技能会自动触发，无需手动释放' };
    }

    // 校验目标
    const needsOpponent = def.targetType === 'opponent' || def.targetType === 'opponent_and_tile';
    let targetSeat = null;
    if (needsOpponent) {
      targetSeat = Number(action.targetSeat);
      const validTargets = this._getValidTargetsForSkill(seat, def.id);
      if (!Number.isInteger(targetSeat) || !validTargets.includes(targetSeat)) {
        return { ok: false, error: '请选择有效的目标对手' };
      }
    }

    // 校验换出/塞出的手牌
    const needsTile = def.targetType === 'self_tile' || def.targetType === 'opponent_and_tile';
    let giveTile = null;
    if (needsTile) {
      giveTile = action.giveTile;
      if (!giveTile || !this.players[seat].hand.includes(giveTile)) {
        return { ok: false, error: '请先选择手里要交出的一张牌' };
      }
    }

    if (def.id === 'god_draw' && this.remainingWall <= 0) {
      return { ok: false, error: '牌墙已空，无法使用钦点神抽' };
    }
    if (def.id === 'extort_tax' && !this.players.some((p) => p.seat !== seat && !p.hasWon)) {
      return { ok: false, error: '没有可收保护费的对手' };
    }
    if (def.id === 'chaos_shuffle' && this.activeSeats.length < 2) {
      return { ok: false, error: '场上剩余玩家不足' };
    }

    // 消耗技能牌并锁定本回合释放额度
    this.skills[seat].splice(idx, 1);
    this.skillUsedThisTurn = true;

    // 检查反弹符
    let reflected = false;
    let effTarget = targetSeat;
    if (def.reflectable && targetSeat !== null) {
      const shieldIdx = this.skills[targetSeat].findIndex((s) => s.skillId === 'reflect_shield');
      if (shieldIdx !== -1) {
        this.skills[targetSeat].splice(shieldIdx, 1);
        reflected = true;
        effTarget = seat;
        this._addEvent({
          type: 'SKILL_REFLECT',
          skillId: def.id,
          icon: SKILL_MAP.reflect_shield.icon,
          name: def.name,
          seat: targetSeat,
          targetSeat: seat,
          summary: `🪞 反弹符自动触发！把【${def.name}】原路弹回了施法者！`,
        });
        this._recordSkillLog({
          type: 'REFLECT',
          skillId: def.id,
          icon: SKILL_MAP.reflect_shield.icon,
          name: def.name,
          seat: targetSeat,
          targetSeat: seat,
          summary: `用反弹符弹回了 ${def.name}`,
        });
      }
    }

    let summary = def.shortDesc;

    switch (def.id) {
      case 'force_reque': {
        const tp = this.players[effTarget];
        const newSuit = this._computeRequeSuit(effTarget);
        const oldSuit = tp.voidSuit;
        tp.voidSuit = newSuit;
        tp.hand = sortHand(tp.hand, newSuit);
        summary = `${SUIT_NAMES[oldSuit] || '?'} → 强改成缺【${SUIT_NAMES[newSuit]}】`;
        this._setPrivateNote(effTarget, `🔀 你被强行改缺：从【${SUIT_NAMES[oldSuit] || '?'}】改成【${SUIT_NAMES[newSuit]}】！`);
        break;
      }

      case 'steal_swap': {
        const giver = seat;
        const receiver = targetSeat;
        if (!reflected) {
          const stolen = this._pickBestTile(receiver);
          this._removeTilesFromHand(giver, [giveTile]);
          this._removeTilesFromHand(receiver, [stolen]);
          this.players[giver].hand = sortHand([...this.players[giver].hand, stolen], this.players[giver].voidSuit);
          this.players[giver].lastDrawnTile = stolen;
          this.players[receiver].hand = sortHand([...this.players[receiver].hand, giveTile], this.players[receiver].voidSuit);
          summary = '完成一次恶毒的换牌交易';
          this._setPrivateNote(giver, `🦝 顺手牵羊成功！送出【${tileLabel(giveTile)}】，换来【${tileLabel(stolen)}】`);
          this._setPrivateNote(receiver, `🦝 你被顺手牵羊了！被拿走【${tileLabel(stolen)}】，收到【${tileLabel(giveTile)}】`);
        } else {
          // 反弹：施法者失去自己最好的一张牌，换回原目标最差/定缺牌
          const casterBest = this._pickBestTile(giver);
          const victimWorst = this._pickWorstTile(receiver);
          this._removeTilesFromHand(giver, [casterBest]);
          this._removeTilesFromHand(receiver, [victimWorst]);
          this.players[giver].hand = sortHand([...this.players[giver].hand, victimWorst], this.players[giver].voidSuit);
          this.players[giver].lastDrawnTile = victimWorst;
          this.players[receiver].hand = sortHand([...this.players[receiver].hand, casterBest], this.players[receiver].voidSuit);
          summary = '顺手牵羊被弹反！施法者反被掏走好牌';
          this._setPrivateNote(giver, `🪞 顺手牵羊被弹反！痛失【${tileLabel(casterBest)}】，换回【${tileLabel(victimWorst)}】`);
          this._setPrivateNote(receiver, `🪞 反弹立功！用【${tileLabel(victimWorst)}】换走对方【${tileLabel(casterBest)}】`);
        }
        break;
      }

      case 'blind_discard': {
        if (reflected && effTarget === seat) {
          const valid = this.getValidDiscards(seat);
          const picked = randomPick(valid);
          summary = `手滑魔咒弹回！当场随机打出【${tileLabel(picked)}】`;
          this._addEvent({
            type: 'SKILL_CAST',
            skillId: def.id,
            icon: def.icon,
            name: def.name,
            seat,
            targetSeat: effTarget,
            reflected,
            summary,
          });
          this._recordSkillLog({
            type: 'CAST',
            skillId: def.id,
            icon: def.icon,
            name: def.name,
            seat,
            targetSeat: effTarget,
            reflected,
            summary,
          });
          // 直接触发随机合法出牌，结束施法者本回合
          this._handleDiscard(seat, picked);
          return { ok: true };
        }
        this.debuffs[effTarget].blindDiscard = true;
        summary = '下回合将被迫随机盲出一张牌';
        break;
      }

      case 'freeze_turn': {
        this.debuffs[effTarget].frozenTurns = 1;
        summary = '下次轮到时将被冰封跳过回合';
        break;
      }

      case 'seal_melds': {
        // 弹回给自己时多加 1 回合，抵消本回合出牌后的立即扣减
        const add = reflected && effTarget === seat ? 3 : 2;
        this.debuffs[effTarget].sealTurns += add;
        summary = '封印碰牌与杠牌 2 回合';
        break;
      }

      case 'expose_hand': {
        const add = reflected && effTarget === seat ? 3 : 2;
        this.debuffs[effTarget].exposedTurns += add;
        summary = '掀桌明牌给全桌围观 2 回合';
        break;
      }

      case 'bounty_mark': {
        this.debuffs[effTarget].bounty = true;
        summary = '贴上通缉令：本局胡牌赔付全翻倍 ×2';
        break;
      }

      case 'steal_skill': {
        if (!reflected) {
          const oppSkills = this.skills[targetSeat];
          if (oppSkills.length > 0) {
            const pickIdx = randomInt(oppSkills.length);
            const [stolen] = oppSkills.splice(pickIdx, 1);
            this.skills[seat].push(stolen);
            const sDef = SKILL_MAP[stolen.skillId];
            summary = '成功从对手手里摸走 1 张技能牌';
            this._setPrivateNote(seat, `🥷 顺手摸技成功！偷到了【${sDef.icon} ${sDef.name}】`);
            this._setPrivateNote(targetSeat, `🥷 你被偷走了技能牌【${sDef.icon} ${sDef.name}】！`);
          } else {
            summary = '摸了个空';
          }
        } else {
          // 反弹：原目标从施法者剩余技能中偷 1 张
          const casterSkills = this.skills[seat];
          if (casterSkills.length > 0) {
            const pickIdx = randomInt(casterSkills.length);
            const [stolen] = casterSkills.splice(pickIdx, 1);
            this.skills[targetSeat].push(stolen);
            const sDef = SKILL_MAP[stolen.skillId];
            summary = '顺手摸技被弹反！施法者反被偷走 1 张技能牌';
            this._setPrivateNote(targetSeat, `🪞 反弹立功！反偷了对方【${sDef.icon} ${sDef.name}】`);
            this._setPrivateNote(seat, `🪞 反偷了！你失去了技能牌【${sDef.icon} ${sDef.name}】`);
          } else {
            summary = '顺手摸技被弹反，但施法者已没有其他技能牌';
          }
        }
        break;
      }

      case 'chaos_shuffle': {
        const active = this.players.filter((p) => !p.hasWon);
        const takeCounts = new Map();
        const pool = [];
        for (const p of active) {
          const k = Math.min(2, p.hand.length);
          takeCounts.set(p.seat, k);
          const taken = [];
          for (let i = 0; i < k; i += 1) {
            const rIdx = randomInt(p.hand.length);
            taken.push(p.hand[rIdx]);
            p.hand.splice(rIdx, 1);
          }
          p.lastDrawnTile = null;
          pool.push(...taken);
        }
        const shuffled = shuffleDeck(pool);
        let cursor = 0;
        for (const p of active) {
          const k = takeCounts.get(p.seat);
          const back = shuffled.slice(cursor, cursor + k);
          cursor += k;
          p.hand = sortHand([...p.hand, ...back], p.voidSuit);
          if (p.seat === seat && back.length > 0) {
            p.lastDrawnTile = back[back.length - 1];
          }
        }
        summary = '全桌未胡玩家各交出 2 张牌混匀重发！';
        break;
      }

      case 'extort_tax': {
        const amount = Math.max(1, Number(this.rules.baseScore) || 1) * 2;
        let total = 0;
        for (const opp of this.players) {
          if (opp.seat === seat || opp.hasWon) continue;
          this._transfer(opp.seat, seat, amount);
          this.skillTransfers.push({ fromSeat: opp.seat, toSeat: seat, amount, skillId: def.id });
          total += amount;
        }
        summary = `强收全桌未胡对手保护费，共入账 +${total} 分`;
        break;
      }

      case 'reverse_order': {
        this.turnDirection = -this.turnDirection;
        summary = this.turnDirection === 1 ? '出牌方向已逆转为【↺ 逆时针】' : '出牌方向已逆转为【↻ 顺时针】';
        break;
      }

      case 'god_draw': {
        const p = this.players[seat];
        const remWall = this.deck.slice(this.wallCursor);
        const removeIdx = p.hand.indexOf(giveTile);
        const base13 = [...p.hand.slice(0, removeIdx), ...p.hand.slice(removeIdx + 1)];
        const seatRules = this._rulesForSeat(seat);
        const seatExtra = this._huExtraContext(seat);

        // 优先：1. 立刻胡牌最高番 → 2. 摸完后能听牌 → 3. 最高协同分 → 4. 牌墙顶
        const seen = new Set();
        let bestWallOffset = 0;
        let bestRank = -Infinity;
        for (let i = 0; i < remWall.length; i += 1) {
          const code = remWall[i];
          if (seen.has(code)) continue;
          seen.add(code);
          const candidate14 = [...base13, code];
          let score = 0;
          const huRes = this._evalHu(candidate14, p.melds, { voidSuit: p.voidSuit, isZimo: true }, seat);
          if (huRes.valid) {
            score = 100000 + huRes.fan * 1000 + huRes.score;
          } else {
            // 简单估测能否打出一张即听牌
            let bestTing = 0;
            const testedDiscard = new Set();
            for (let j = 0; j < candidate14.length; j += 1) {
              const dt = candidate14[j];
              if (testedDiscard.has(dt)) continue;
              testedDiscard.add(dt);
              if (p.voidSuit && candidate14.some((x) => tileSuit(x) === p.voidSuit) && tileSuit(dt) !== p.voidSuit) {
                continue;
              }
              const sub13 = [...candidate14.slice(0, j), ...candidate14.slice(j + 1)];
              const waits = getTingOptions(sub13, p.melds, p.voidSuit, null, seatRules, seatExtra);
              if (waits.length > 0) {
                const tv = 10000 + waits.length * 100 + Math.max(...waits.map((w) => w.fan)) * 40;
                if (tv > bestTing) bestTing = tv;
              }
            }
            if (bestTing > 0) {
              score = bestTing;
            } else {
              score = evaluateDrawPotential(candidate14, p.melds, p.voidSuit);
            }
          }
          if (score > bestRank) {
            bestRank = score;
            bestWallOffset = i;
          }
        }

        const picked = remWall[bestWallOffset];
        remWall[bestWallOffset] = giveTile;
        const reshuffled = shuffleDeck(remWall);
        for (let i = 0; i < reshuffled.length; i += 1) {
          this.deck[this.wallCursor + i] = reshuffled[i];
        }

        this._removeTilesFromHand(seat, [giveTile]);
        p.hand = sortHand([...p.hand, picked], p.voidSuit);
        p.lastDrawnTile = picked;
        summary = '神抽换牌完成！神秘气息笼罩了牌桌';
        this._setPrivateNote(seat, `🔮 钦点神抽成功！塞回【${tileLabel(giveTile)}】，摸出【${tileLabel(picked)}】`);
        break;
      }

      case 'fan_boost': {
        this.buffs[seat].fanBoost += 2;
        summary = `狂暴开启！本局胡牌 +${this.buffs[seat].fanBoost} 番（个人封顶同步抬高）`;
        break;
      }

      default:
        break;
    }

    this._addEvent({
      type: 'SKILL_CAST',
      skillId: def.id,
      icon: def.icon,
      name: def.name,
      seat,
      targetSeat: effTarget,
      reflected,
      summary,
    });
    this._recordSkillLog({
      type: 'CAST',
      skillId: def.id,
      icon: def.icon,
      name: def.name,
      seat,
      targetSeat: effTarget,
      reflected,
      summary,
    });
    return { ok: true };
  }

  // ---- 结算与视图 ----
  _buildSkillSummary() {
    const casts = this.skillLog.filter((x) => x.type === 'CAST');
    const reflects = this.skillLog.filter((x) => x.type === 'REFLECT');
    const taxTotal = this.skillTransfers.reduce((s, x) => s + x.amount, 0);
    return {
      castCount: casts.length,
      reflectCount: reflects.length,
      taxTotal,
      turnDirection: this.turnDirection,
      logs: this.skillLog.slice(-20),
    };
  }

  _attachSkillToSettlement() {
    if (!this.settlement || this._skillNotesAttached) return;
    this._skillNotesAttached = true;
    const summary = this._buildSkillSummary();
    this.settlement.skillSummary = summary;
    const extraNotes = [
      `⚡ 技能麻将战报：本局共释放 ${summary.castCount} 次技能，触发反弹符 ${summary.reflectCount} 次${summary.taxTotal > 0 ? `，共收缴保护费 ${summary.taxTotal} 分` : ''}`,
    ];
    for (const tr of this.skillTransfers) {
      extraNotes.push(`💸 保护费：座位${tr.fromSeat + 1} 交给 座位${tr.toSeat + 1} ${tr.amount} 分`);
    }
    this.settlement.notes = [...extraNotes, ...(this.settlement.notes || [])];
  }

  _finishRound(endReason) {
    super._finishRound(endReason);
    this._attachSkillToSettlement();
  }

  abortRound(endReason) {
    const alreadyFinished = this.phase === 'FINISHED';
    super.abortRound(endReason);
    if (!alreadyFinished) this._attachSkillToSettlement();
    return this.settlement;
  }

  getRecordSummary() {
    const base = super.getRecordSummary();
    return {
      ...base,
      players: (base.players || []).map((sp) => ({
        ...sp,
        remainingSkills: (this.skills[sp.seat] || []).map((entry) => ({
          skillId: entry.skillId,
          icon: SKILL_MAP[entry.skillId]?.icon || '🃏',
          name: SKILL_MAP[entry.skillId]?.name || entry.skillId,
        })),
        finalDebuffs: { ...(this.debuffs[sp.seat] || {}) },
        finalBuffs: { ...(this.buffs[sp.seat] || {}) },
      })),
    };
  }

  _buildSkillStateForSeat(viewerSeat) {
    const isSelf = viewerSeat >= 0 && viewerSeat < 4;
    const canCastNow =
      isSelf &&
      this.phase === 'PLAYING' &&
      this.subPhase === 'TURN_ACTION' &&
      this.currentTurnSeat === viewerSeat &&
      !this.players[viewerSeat].hasWon &&
      !this.skillUsedThisTurn;

    return {
      skillsPerPlayer: Number(this.rules.skillsPerPlayer) || 3,
      skillPool: this.rules.skillPool || 'all',
      turnDirection: this.turnDirection,
      skillUsedThisTurn: this.skillUsedThisTurn,
      canCastNow,
      mySkills: isSelf
        ? this.skills[viewerSeat].map((entry) => ({
            instanceId: entry.instanceId,
            skillId: entry.skillId,
            canCast: this._canCastSkillNow(viewerSeat, entry),
            validTargets:
              SKILL_MAP[entry.skillId]?.targetType === 'opponent' ||
              SKILL_MAP[entry.skillId]?.targetType === 'opponent_and_tile'
                ? this._getValidTargetsForSkill(viewerSeat, entry.skillId)
                : [],
          }))
        : [],
      myPrivateNote: isSelf ? this.privateNotes[viewerSeat] : null,
      recentLogs: this.skillLog.slice(-8),
      catalog: SKILL_CATALOG_PUBLIC,
    };
  }

  getPlayerView(viewerSeat) {
    const view = super.getPlayerView(viewerSeat);
    view.turnDirection = this.turnDirection;
    view.skillState = this._buildSkillStateForSeat(viewerSeat);
    view.players = view.players.map((pl) => ({
      ...pl,
      // 严禁泄露他家具体技能牌，只暴露剩余数量与公开状态
      skillCount: this.skills[pl.seat].length,
      debuffs: { ...this.debuffs[pl.seat] },
      buffs: { ...this.buffs[pl.seat] },
    }));
    return view;
  }

  getAdminView() {
    const view = super.getAdminView();
    view.turnDirection = this.turnDirection;
    view.skillState = {
      skillsPerPlayer: Number(this.rules.skillsPerPlayer) || 3,
      skillPool: this.rules.skillPool || 'all',
      turnDirection: this.turnDirection,
      skillUsedThisTurn: this.skillUsedThisTurn,
      recentLogs: this.skillLog.slice(-15),
    };
    view.players = view.players.map((pl) => ({
      ...pl,
      skillCount: this.skills[pl.seat].length,
      skills: this.skills[pl.seat].map((entry) => ({
        ...entry,
        name: SKILL_MAP[entry.skillId]?.name || entry.skillId,
        icon: SKILL_MAP[entry.skillId]?.icon || '🃏',
      })),
      debuffs: { ...this.debuffs[pl.seat] },
      buffs: { ...this.buffs[pl.seat] },
    }));
    return view;
  }
}
