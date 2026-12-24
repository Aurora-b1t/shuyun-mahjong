import crypto from 'node:crypto';
import { SUITS, TILE_SETS, codeToId, isTerminalId, tileKindsOfSet, tileLabel } from '../../tiles.js';
import { SichuanMahjongRound } from '../sichuan/round.js';
import { GUAI_POOLS, GUAI_RULE_MAP } from './rules.js';

const SICHUAN_TILE_KINDS = tileKindsOfSet(TILE_SETS.SICHUAN);
const LAST_STAND_WALL = 16;

function randomPick(list) {
  return list[crypto.randomInt(0, list.length)];
}

/** 根据规则设置抽取本局怪规则 ID */
export function pickGuaiRuleId(setting = 'random') {
  if (GUAI_RULE_MAP[setting]) return setting;
  const pool = GUAI_POOLS[setting] || GUAI_POOLS.random;
  return randomPick(pool);
}

/**
 * 怪规则麻将单局：完整沿用四川麻将（血战到底）状态机，
 * 每局抽取一条怪规则，通过 SichuanMahjongRound 的扩展钩子生效。
 */
export class GuaiMahjongRound extends SichuanMahjongRound {
  static variantId = 'guai';

  /**
   * @param {Object} options 同 SichuanMahjongRound，另支持（主要用于测试）：
   *   guaiRuleId  强制指定本局怪规则
   *   luckyTile   强制指定幸运牌
   *   fateSuits   强制指定命运定缺结果（长度 4 的花色数组）
   */
  constructor(options = {}) {
    super(options);
    this.variantId = GuaiMahjongRound.variantId;

    const ruleId = GUAI_RULE_MAP[options.guaiRuleId] ? options.guaiRuleId : pickGuaiRuleId(this.rules.guaiRule);
    this.guaiRule = GUAI_RULE_MAP[ruleId];
    this.luckyTile = null;
    this.fateSuits = null;

    if (ruleId === 'lucky_tile') {
      this.luckyTile = SICHUAN_TILE_KINDS.includes(options.luckyTile) ? options.luckyTile : randomPick(SICHUAN_TILE_KINDS);
    }
    if (ruleId === 'sky_high') {
      const baseMax = Number(this.rules.maxFan) > 0 ? Number(this.rules.maxFan) : 4;
      this.rules = { ...this.rules, maxFan: baseMax + 2 };
    }
    if (ruleId === 'fate_que') {
      const forced =
        Array.isArray(options.fateSuits) &&
        options.fateSuits.length === 4 &&
        options.fateSuits.every((s) => SUITS.includes(s));
      this.fateSuits = forced ? [...options.fateSuits] : [0, 1, 2, 3].map(() => randomPick(SUITS));
    }

    this._guaiContext =
      this.guaiRule.kind === 'bonus' ? { extraPatterns: (shape) => this._guaiPatterns(shape) } : {};

    this._addEvent({ type: 'GUAI_RULE', ...this.getGuaiRuleInfo() });

    // 不换三张时开局直接进入定缺阶段
    if (this.phase === 'DING_QUE') this._applyFateQue();
  }

  /** 发给客户端 / 写入结算的本局怪规则信息 */
  getGuaiRuleInfo() {
    const r = this.guaiRule;
    let desc = r.desc;
    if (r.id === 'lucky_tile' && this.luckyTile) desc = `本局幸运牌【${tileLabel(this.luckyTile)}】：胡牌时每有一张 +1 番`;
    if (r.id === 'sky_high') desc = `本局封顶提高到 ${this.rules.maxFan} 番`;
    return {
      id: r.id,
      icon: r.icon,
      name: r.name,
      kind: r.kind,
      desc,
      luckyTile: this.luckyTile,
    };
  }

  // ---- 加番类怪规则 ----
  _guaiPatterns({ isSevenPairs, allKe, allCounts, context }) {
    switch (this.guaiRule.id) {
      case 'qidui_party':
        return isSevenPairs ? [{ name: '七对狂欢', fan: 2, guai: true }] : [];
      case 'pengpeng_luck':
        return !isSevenPairs && allKe ? [{ name: '碰碰大吉', fan: 2, guai: true }] : [];
      case 'lucky_tile': {
        const id = codeToId(this.luckyTile);
        const n = id >= 0 && allCounts ? allCounts[id] : 0;
        return n > 0 ? [{ name: n > 1 ? `幸运牌×${n}` : '幸运牌', fan: n, guai: true }] : [];
      }
      case 'duanyao': {
        if (!allCounts) return [];
        for (let id = 0; id < allCounts.length; id += 1) {
          if (allCounts[id] > 0 && isTerminalId(id)) return [];
        }
        return [{ name: '断幺九', fan: 2, guai: true }];
      }
      case 'zimo_king':
        return context?.isZimo ? [{ name: '自摸为王', fan: 2, guai: true }] : [];
      case 'last_stand':
        // 只在行牌中生效；流局查大叫不计入
        return this.phase === 'PLAYING' && this.remainingWall <= LAST_STAND_WALL
          ? [{ name: '绝地反击', fan: 2, guai: true }]
          : [];
      case 'first_blood':
        return this.phase === 'PLAYING' && this.winCounter === 0
          ? [{ name: '一血奖励', fan: 2, guai: true }]
          : [];
      default:
        return [];
    }
  }

  // ---- 扩展钩子 ----
  _huExtraContext() {
    return this._guaiContext || {};
  }

  _canPeng(seat, tile) {
    if (this.guaiRule?.id === 'no_peng') return false;
    return super._canPeng(seat, tile);
  }

  _gangPayment(gangType) {
    const amount = super._gangPayment(gangType);
    return this.guaiRule?.id === 'gang_storm' ? amount * 2 : amount;
  }

  _resolveSwapThree() {
    super._resolveSwapThree();
    if (this.phase === 'DING_QUE') this._applyFateQue();
  }

  _applyFateQue() {
    if (this.guaiRule?.id !== 'fate_que' || !this.fateSuits) return;
    for (let s = 0; s < 4; s += 1) {
      if (this.dingQueSubmissions[s] === null) this.submitDingQue(s, this.fateSuits[s]);
    }
  }

  // ---- 结算与视图：附带本局怪规则 ----
  _attachGuaiToSettlement() {
    if (!this.settlement) return;
    const info = this.getGuaiRuleInfo();
    this.settlement.guaiRule = info;
    this.settlement.notes = [`${info.icon} 本局怪规则【${info.name}】：${info.desc}`, ...(this.settlement.notes || [])];
  }

  _finishRound(endReason) {
    super._finishRound(endReason);
    this._attachGuaiToSettlement();
  }

  abortRound(endReason) {
    const alreadyFinished = this.phase === 'FINISHED';
    super.abortRound(endReason);
    if (!alreadyFinished) this._attachGuaiToSettlement();
    return this.settlement;
  }

  getPlayerView(viewerSeat) {
    return { ...super.getPlayerView(viewerSeat), guaiRule: this.getGuaiRuleInfo() };
  }

  getAdminView() {
    return { ...super.getAdminView(), guaiRule: this.getGuaiRuleInfo() };
  }
}
