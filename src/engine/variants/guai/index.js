import { TILE_SETS } from '../../tiles.js';
import sichuanVariant from '../sichuan/index.js';
import { runAutoStep } from '../sichuan/bot.js';
import { GuaiMahjongRound } from './round.js';
import { GUAI_RULE_FIELD, GUAI_RULES } from './rules.js';

/**
 * 怪规则麻将：基础规则完整沿用四川麻将（血战到底），每局随机一条怪规则。
 * 人机复用川麻 AI：加番类怪规则不改变胡牌判定，禁碰等规则通过合法操作列表生效。
 * @type {import('../index.js').MahjongVariant}
 */
const guaiVariant = {
  id: 'guai',
  name: '怪规则麻将',
  subtitle: '每局随机怪规则',
  description: `川麻血战到底 + 每局随机一条怪规则（共 ${GUAI_RULES.length} 种：七对狂欢 / 幸运牌 / 禁碰令 / 命运定缺…）`,
  playerCount: 4,
  tileSet: TILE_SETS.SICHUAN,

  ruleFields: [GUAI_RULE_FIELD, ...sichuanVariant.ruleFields],

  texts: {
    matchStart: '怪规则麻将开始！每局都有一条随机怪规则，看清再出牌！',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new GuaiMahjongRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default guaiVariant;
export { GuaiMahjongRound };
