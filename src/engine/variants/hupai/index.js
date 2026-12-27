import { CARD_DECKS } from '../../cards.js';
import { HuPaiRound } from './round.js';
import { runAutoStep } from './bot.js';

/**
 * 唬牌（吹牛扑克 / 说谎者扑克）玩法定义。
 * @type {import('../index.js').GameVariant}
 */
const hupaiVariant = {
  id: 'hupai',
  name: '唬牌',
  subtitle: '吹牛扑克',
  description: '3~6 人心理博弈 · 盖牌声明点数 · 可真可假 · 开牌抓唬收全场牌堆 · 终局验牌防偷跑',
  category: 'poker',
  tableLayout: 'hupai',
  playerCount: 4,
  getPlayerCount(rules) {
    const n = Math.floor(Number(rules?.seatCount) || 4);
    return Math.min(6, Math.max(3, n));
  },
  cardDeck: CARD_DECKS.STANDARD_54,

  ruleFields: [
    {
      key: 'seatCount',
      label: '牌桌人数',
      type: 'int',
      min: 3,
      max: 6,
      default: 4,
      choices: [
        { value: 3, label: '3 人（快节奏）', short: '3人局' },
        { value: 4, label: '4 人（经典标准）', short: '4人局' },
        { value: 5, label: '5 人（热闹局）', short: '5人局' },
        { value: 6, label: '6 人（大乱斗）', short: '6人局' },
      ],
      summary: '{value}人局',
    },
    {
      key: 'deckMode',
      label: '牌库模式',
      type: 'enum',
      default: 'jokers_wild',
      choices: [
        { value: 'jokers_wild', label: '54 张（大小王作万能牌/赖子）', short: '含万能王' },
        { value: 'standard_52', label: '52 张（无大小王，纯数字博弈）', short: '52张无王' },
      ],
    },
    {
      key: 'maxPlayCount',
      label: '单手最多出牌',
      type: 'int',
      min: 2,
      max: 6,
      default: 4,
      choices: [
        { value: 4, label: '最多 4 张（经典）', short: '限出4张' },
        { value: 6, label: '最多 6 张（刺激狂唬）', short: '限出6张' },
      ],
      summary: '限出{value}张',
    },
    {
      key: 'baseScore',
      label: '底分',
      type: 'int',
      min: 1,
      max: 100,
      default: 1,
      choices: [
        { value: 1, label: '1 分' },
        { value: 2, label: '2 分' },
        { value: 5, label: '5 分' },
        { value: 10, label: '10 分' },
      ],
      summary: '底分{value}',
    },
    {
      key: 'penaltyMode',
      label: '结算方式',
      type: 'enum',
      default: 'per_card',
      choices: [
        { value: 'per_card', label: '按输家余牌数结算（余牌 × 底分）', short: '按余牌算分' },
        { value: 'flat', label: '固定底分结算（每位输家 5 × 底分）', short: '固定算分' },
      ],
    },
  ],

  texts: {
    matchStart: '唬牌（吹牛扑克）正式开局！敢真出，也敢演技拉满！',
    roundStartRole: '先手',
    roomDefaultSuffix: '的唬牌房',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new HuPaiRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default hupaiVariant;
export { HuPaiRound };
