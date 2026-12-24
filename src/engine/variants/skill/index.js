import { TILE_SETS } from '../../tiles.js';
import sichuanVariant from '../sichuan/index.js';
import { SkillMahjongRound } from './round.js';
import { runAutoStep } from './bot.js';
import { SKILL_COUNT_FIELD, SKILL_POOL_FIELD, SKILLS } from './skills.js';

/**
 * 技能麻将（恶搞技能牌）：基础规则沿用四川麻将（血战到底），
 * 每局每人随机抽取若干张技能牌，效果恶心搞心态、趣味拉满。
 * @type {import('../index.js').MahjongVariant}
 */
const skillVariant = {
  id: 'skill',
  name: '技能麻将',
  subtitle: '恶搞技能牌',
  description: `川麻血战到底 + 每人开局随机抽技能牌（共 ${SKILLS.length} 种：强行改缺 / 顺手牵羊 / 手滑魔咒 / 冰封跳过 / 掀桌明牌 / 反弹符…）`,
  playerCount: 4,
  tileSet: TILE_SETS.SICHUAN,

  ruleFields: [SKILL_COUNT_FIELD, SKILL_POOL_FIELD, ...sichuanVariant.ruleFields],

  texts: {
    matchStart: '技能麻将开始！每人抽到神秘技能牌，随时准备互相搞心态！',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new SkillMahjongRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default skillVariant;
export { SkillMahjongRound };
