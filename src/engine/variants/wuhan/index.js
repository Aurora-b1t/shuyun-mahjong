import { TILE_SETS } from '../../tiles.js';
import { WuhanMahjongRound } from './round.js';
import { runAutoStep } from './bot.js';

/** @type {import('../index.js').MahjongVariant} */
const wuhanVariant = {
  id: 'wuhan',
  name: '武汉麻将',
  subtitle: '红中赖子杠',
  description: '136 张（含字牌）· 翻皮子定赖子 · 开口番 · 吃碰杠 · 金顶承包',
  playerCount: 4,
  tileSet: TILE_SETS.WITH_HONORS,

  ruleFields: [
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
      key: 'fanMode',
      label: '开口计番',
      type: 'enum',
      default: 'kaikou',
      choices: [
        { value: 'kaikou', label: '开口番（开口固定+1番）', short: '开口番' },
        { value: 'koukou', label: '口口番（每次吃/碰/明杠+1番）', short: '口口番' },
      ],
    },
    {
      key: 'capMultiplier',
      label: '封顶倍数',
      type: 'int',
      min: 8,
      max: 2000,
      default: 40,
      choices: [
        { value: 20, label: '20 倍封顶', short: '20倍封顶' },
        { value: 40, label: '40 倍封顶（经典）', short: '40倍封顶' },
        { value: 80, label: '80 倍封顶', short: '80倍封顶' },
        { value: 160, label: '160 倍封顶', short: '160倍封顶' },
        { value: 320, label: '320 倍封顶', short: '320倍封顶' },
        { value: 640, label: '640 倍封顶', short: '640倍封顶' },
        { value: 1000, label: '1000 倍封顶', short: '1000倍封顶' },
        { value: 2000, label: '2000 倍封顶', short: '2000倍封顶' },
      ],
      summary: '{value}倍封顶',
    },
    {
      key: 'enableJinDing',
      label: '金顶规则',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '开启（三家满封顶再×1.25）', short: '含金顶' },
        { value: false, label: '关闭', short: '无金顶' },
      ],
    },
    {
      key: 'mustKaiKou',
      label: '开口起胡',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '必须开口（七对可门清）', short: '需开口' },
        { value: false, label: '不限（门清也可胡）', short: '不限开口' },
      ],
    },
    {
      key: 'enableBaoHu',
      label: '承包/包胡',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '开启（抢杠包胡、三口承包）', short: '含承包' },
        { value: false, label: '关闭', short: '无承包' },
      ],
    },
  ],

  texts: {
    matchStart: '牌局正式开始！武汉麻将·红中赖子杠！',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new WuhanMahjongRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default wuhanVariant;
export { WuhanMahjongRound };
