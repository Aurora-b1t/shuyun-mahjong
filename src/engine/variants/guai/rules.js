/**
 * 怪规则目录。每局开局随机抽取一条（或由房主指定一条）。
 *
 * kind:
 *   - 'bonus'    只在胡牌时追加番型，不改变能否胡牌（对人机/听牌提示零侵入）
 *   - 'twist'    改变行牌或结算规则（禁碰、杠钱翻倍、封顶、定缺方式等）
 *
 * 新增一条怪规则：
 *   1. 在下方 GUAI_RULES 中追加描述；
 *   2. 若是 bonus 类，在 round.js 的 _guaiPatterns() 中实现加番判定；
 *      若是 twist 类，在 round.js 中覆盖对应的 SichuanMahjongRound 扩展钩子。
 */
export const GUAI_RULES = Object.freeze([
  { id: 'qidui_party', icon: '💃', name: '七对狂欢', kind: 'bonus', desc: '七对类胡牌（七对 / 龙七对 / 将七对等）额外 +2 番' },
  { id: 'pengpeng_luck', icon: '🎉', name: '碰碰大吉', kind: 'bonus', desc: '碰碰胡、将对、金钩钓额外 +2 番' },
  { id: 'lucky_tile', icon: '🍀', name: '幸运牌', kind: 'bonus', desc: '开局翻出一张幸运牌，胡牌时手中（含碰杠）每有一张 +1 番' },
  { id: 'duanyao', icon: '✂️', name: '断幺九', kind: 'bonus', desc: '胡牌时整手牌（含碰杠）没有任何 1、9，额外 +2 番' },
  { id: 'zimo_king', icon: '👑', name: '自摸为王', kind: 'bonus', desc: '自摸胡额外 +2 番' },
  { id: 'last_stand', icon: '🌊', name: '绝地反击', kind: 'bonus', desc: '牌墙剩余不超过 16 张时胡牌，额外 +2 番' },
  { id: 'first_blood', icon: '🩸', name: '一血奖励', kind: 'bonus', desc: '本局第一位胡牌的玩家额外 +2 番（一炮多响同享）' },
  { id: 'no_peng', icon: '🚫', name: '禁碰令', kind: 'twist', desc: '本局所有人不能碰牌（杠、胡不受影响）' },
  { id: 'gang_storm', icon: '⛈️', name: '狂风暴雨', kind: 'twist', desc: '刮风下雨（暗杠 / 补杠 / 点杠）的杠钱全部翻倍' },
  { id: 'sky_high', icon: '🚀', name: '封顶抬高', kind: 'twist', desc: '本局封顶番数 +2，大牌更值钱' },
  { id: 'fate_que', icon: '🎲', name: '命运定缺', kind: 'twist', desc: '不用自己选，系统为每家随机定缺，听天由命' },
]);

export const GUAI_RULE_MAP = Object.freeze(Object.fromEntries(GUAI_RULES.map((r) => [r.id, r])));

/** 规则池：random 全部随机；random_bonus 只抽加番类（不改变行牌） */
export const GUAI_POOLS = Object.freeze({
  random: GUAI_RULES.map((r) => r.id),
  random_bonus: GUAI_RULES.filter((r) => r.kind === 'bonus').map((r) => r.id),
});

/** 建房表单中的「本局怪规则」字段 */
export const GUAI_RULE_FIELD = Object.freeze({
  key: 'guaiRule',
  label: '怪规则',
  type: 'enum',
  default: 'random',
  choices: [
    { value: 'random', label: '每局全随机（推荐）', short: '怪规则全随机' },
    { value: 'random_bonus', label: '每局随机·仅加番类', short: '怪规则随机加番' },
    ...GUAI_RULES.map((r) => ({ value: r.id, label: `固定：${r.icon} ${r.name}`, short: `固定${r.name}` })),
  ],
  help: '每局开局时从规则池抽取一条特殊规则，基础玩法同四川麻将血战到底。',
});
