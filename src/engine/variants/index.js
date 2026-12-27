/**
 * 棋牌玩法注册表（支持麻将、扑克等多种棋牌品类与 2~6 人动态座位数）。
 *
 * 新增一种玩法的步骤：
 *   1. 在 src/engine/variants/<id>/ 下实现 Round 状态机（满足下方 GameRound 接口）、
 *      规则判定与人机逻辑：
 *        - 麻将类可复用 tiles.js（含字牌/花牌）与 hand.js（含癞子判胡、七对、十三幺）；
 *        - 扑克/纸牌类可复用 cards.js（标准 54/52/48/108 张牌库、洗牌与自定义排序）。
 *   2. 在 <id>/index.js 导出一个 GameVariant 对象（id、名称、category、tableLayout、playerCount、
 *      ruleFields、createRound、runAutoStep）。
 *   3. 在本文件底部 registerVariant(...) 注册；若需要新牌桌 UI，在 public/js/tableRenderers/ 注册渲染器。
 * 房间、数据库、建房表单、规则摘要会自动识别新玩法。
 */
import { defaultsFromSchema, sanitizeBySchema, validateSchema } from '../ruleSchema.js';
import { tileKindsOfSet } from '../tiles.js';
import { cardCodesOfDeck } from '../cards.js';
import sichuanVariant from './sichuan/index.js';
import wuhanVariant from './wuhan/index.js';
import guaiVariant from './guai/index.js';
import skillVariant from './skill/index.js';
import doudizhuVariant from './doudizhu/index.js';
import doudizhu4Variant from './doudizhu4/index.js';
import doudizhu4AllyVariant from './doudizhu4_ally/index.js';
import texasholdemVariant from './texasholdem/index.js';
import hupaiVariant from './hupai/index.js';

/**
 * 房间层（roomManager）依赖的单局对象接口。
 * @typedef {Object} MahjongRound
 * @property {string} variantId
 * @property {string} phase              'FINISHED' 表示本局结束，其余取值由玩法自定
 * @property {string|null} subPhase
 * @property {number} remainingWall
 * @property {number} nextDealerSeat     本局结束后的下一任庄家
 * @property {Object|null} settlement    本局结束后的结算结果，至少包含 endReason、deltas[]、players[].hasWon
 * @property {() => number[]} getPendingSeats            当前需要操作的座位
 * @property {(seat: number, action: Object) => {ok: boolean, error?: string}} performAction
 * @property {(seat: number) => Object} getPlayerView    某座位可见的牌局视图（发给客户端）
 * @property {() => Object} getAdminView                 管理员上帝视角
 * @property {(endReason?: string) => Object} abortRound  强制结束本局（不结算分数）
 */

/**
 * @typedef {Object} GameVariant
 * @property {string} id                唯一 ID，会写入 rules.variant 并存库
 * @property {string} name              显示名，例如「四川麻将」「经典斗地主」
 * @property {string} [subtitle]        副标题，例如「血战到底」「三人牌局」
 * @property {string} [description]     一句话介绍
 * @property {'mahjong'|'poker'|'board'} [category] 玩法品类（默认 'mahjong'）
 * @property {string} [tableLayout]     前端牌桌渲染器键（默认与 category 一致，例如 'mahjong' | 'doudizhu'）
 * @property {number} [playerCount]     座位数（支持 2~6，默认 4）
 * @property {Object} [tileSet]         麻将牌组描述，见 tiles.js TILE_SETS
 * @property {Object} [cardDeck]        扑克牌库描述，见 cards.js CARD_DECKS
 * @property {import('../ruleSchema.js').RuleField[]} ruleFields  玩法专属可配置规则
 * @property {(rules: Object) => Object} [normalizeRules]         schema 校验后的跨字段修正（可选）
 * @property {{ matchStart?: string, roundStartRole?: string, roomDefaultSuffix?: string }} [texts] 房间提示文案（可选）
 * @property {(opts: {rules: Object, dealerSeat: number, roundNumber: number, deck?: string[]}) => MahjongRound} createRound
 * @property {(round: MahjongRound, seats: number[], levelOf: (seat: number) => string) => boolean} runAutoStep
 *           人机 / 托管 / 超时自动操作，返回是否改变了牌局
 */

export const DEFAULT_VARIANT_ID = 'sichuan';

/** 所有玩法共用的房间级规则 */
export const COMMON_RULE_FIELDS = Object.freeze([
  {
    key: 'totalRounds',
    label: '总局数',
    type: 'int',
    min: 1,
    max: 16,
    default: 8,
    choices: [
      { value: 1, label: '1 局（单局体验）' },
      { value: 4, label: '4 局' },
      { value: 8, label: '8 局' },
      { value: 12, label: '12 局' },
      { value: 16, label: '16 局' },
    ],
    summary: '{value}局',
  },
  {
    key: 'turnTimeoutSec',
    label: '出牌限时',
    type: 'int',
    min: 0,
    max: 120,
    default: 30,
    choices: [
      { value: 0, label: '不限时（好友休闲）', short: '不限时' },
      { value: 15, label: '15 秒', short: '15s限时' },
      { value: 30, label: '30 秒', short: '30s限时' },
      { value: 60, label: '60 秒', short: '60s限时' },
    ],
    summary: '{value}s限时',
  },
]);

const COMMON_KEYS = new Set(COMMON_RULE_FIELDS.map((f) => f.key));
const REQUIRED_KEYS = ['id', 'name', 'ruleFields', 'createRound', 'runAutoStep'];

const registry = new Map();

export function registerVariant(variant) {
  for (const key of REQUIRED_KEYS) {
    if (!variant || variant[key] === undefined) {
      throw new Error(`注册玩法失败：缺少 ${key}`);
    }
  }
  if (registry.has(variant.id)) {
    throw new Error(`注册玩法失败：ID ${variant.id} 已存在`);
  }
  validateSchema(variant.ruleFields, variant.id);
  for (const f of variant.ruleFields) {
    if (COMMON_KEYS.has(f.key) || f.key === 'variant') {
      throw new Error(`${variant.id}: 规则字段 ${f.key} 与通用规则冲突`);
    }
  }
  const playerCount = variant.playerCount ?? 4;
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 6) {
    throw new Error(`${variant.id}: 不支持的座位数 ${playerCount}（需为 2~6）`);
  }
  const category = variant.category || 'mahjong';
  const tableLayout = variant.tableLayout || category;
  registry.set(
    variant.id,
    Object.freeze({
      playerCount,
      category,
      tableLayout,
      ...variant,
    })
  );
}

export function getVariant(id) {
  return registry.get(id) || null;
}

export function hasVariant(id) {
  return registry.has(id);
}

/** 找不到时回退到默认玩法（兼容旧数据中没有 variant 字段的规则） */
export function resolveVariant(id) {
  return registry.get(id) || registry.get(DEFAULT_VARIANT_ID);
}

/** 根据玩法与房间规则解析实际座位数（支持可配人数的德州扑克、唬牌等） */
export function resolveSeatCount(variantOrId, rules = {}) {
  const variant =
    typeof variantOrId === 'string' || !variantOrId
      ? resolveVariant(variantOrId)
      : variantOrId;
  if (typeof variant.getPlayerCount === 'function') {
    const n = Math.floor(Number(variant.getPlayerCount(rules || {})));
    if (Number.isInteger(n) && n >= 2 && n <= 6) return n;
  }
  return variant.playerCount || 4;
}

export function listVariants() {
  return [...registry.values()];
}

/** 发给客户端的玩法元数据（不含函数） */
export function toPublicVariant(variant) {
  return {
    id: variant.id,
    name: variant.name,
    subtitle: variant.subtitle || '',
    description: variant.description || '',
    category: variant.category || 'mahjong',
    tableLayout: variant.tableLayout || variant.category || 'mahjong',
    playerCount: variant.playerCount,
    configurableSeats: typeof variant.getPlayerCount === 'function',
    roomDefaultSuffix: variant.texts?.roomDefaultSuffix || '',
    tileKinds: variant.tileSet ? tileKindsOfSet(variant.tileSet) : null,
    cardCodes: variant.cardDeck ? cardCodesOfDeck(variant.cardDeck) : null,
    ruleFields: variant.ruleFields,
    defaultRules: getDefaultRules(variant.id),
  };
}

export function listPublicVariants() {
  return listVariants().map(toPublicVariant);
}

export function getDefaultRules(variantId = DEFAULT_VARIANT_ID) {
  const variant = resolveVariant(variantId);
  return {
    variant: variant.id,
    ...defaultsFromSchema(variant.ruleFields),
    ...defaultsFromSchema(COMMON_RULE_FIELDS),
  };
}

/**
 * 合并并校验房间规则。
 * - input.variant 决定玩法；未指定时沿用 base.variant，再不行用默认玩法。
 * - 切换玩法时，只继承 base 中的通用规则（局数、限时），玩法专属规则重置为新玩法默认值。
 * - 未知字段会被丢弃。
 */
export function sanitizeRules(input = {}, base = {}) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const safeBase = base && typeof base === 'object' ? base : {};

  const baseVariant = resolveVariant(safeBase.variant);
  const variant = resolveVariant(safeInput.variant ?? baseVariant.id);

  let inherited = safeBase;
  if (variant.id !== baseVariant.id) {
    inherited = {};
    for (const key of COMMON_KEYS) {
      if (safeBase[key] !== undefined) inherited[key] = safeBase[key];
    }
  }

  const merged = { ...getDefaultRules(variant.id), ...inherited, ...safeInput };
  let rules = {
    variant: variant.id,
    ...sanitizeBySchema(variant.ruleFields, merged),
    ...sanitizeBySchema(COMMON_RULE_FIELDS, merged),
  };
  if (typeof variant.normalizeRules === 'function') {
    rules = { ...variant.normalizeRules(rules), variant: variant.id };
  }
  return rules;
}

/** 根据规则创建一局（房间层统一入口） */
export function createRoundForRules(rules, { dealerSeat = 0, roundNumber = 1, deck } = {}) {
  const variant = resolveVariant(rules?.variant);
  return variant.createRound({ rules, dealerSeat, roundNumber, deck });
}

// ---- 已注册玩法 ----
registerVariant(sichuanVariant);
registerVariant(wuhanVariant);
registerVariant(guaiVariant);
registerVariant(skillVariant);
registerVariant(doudizhuVariant);
registerVariant(doudizhu4Variant);
registerVariant(doudizhu4AllyVariant);
registerVariant(texasholdemVariant);
registerVariant(hupaiVariant);
