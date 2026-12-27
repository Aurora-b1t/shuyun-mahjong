import { CARD_DECKS } from '../../cards.js';
import { DouDizhu4AllyRound } from './round.js';
import { runAutoStep } from './bot.js';

/**
 * 四人单副牌·找朋友斗地主玩法定义。
 * @type {import('../index.js').GameVariant}
 */
const doudizhu4AllyVariant = {
  id: 'doudizhu4_ally',
  name: '四人斗地主',
  subtitle: '一副牌找朋友',
  description: '单副牌 54 张 · 4 人开局（每人12张+6张底牌）· 地主喊牌暗找队友 2v2 或霸气 1v3 独打翻倍',
  category: 'poker',
  tableLayout: 'doudizhu',
  playerCount: 4,
  cardDeck: CARD_DECKS.STANDARD_54,

  ruleFields: [
    {
      key: 'bidMode',
      label: '叫地主方式',
      type: 'enum',
      default: 'rob',
      choices: [
        { value: 'rob', label: '叫地主 / 抢地主（庄家先叫，抢一次×2）', short: '叫抢地主' },
        { value: 'score', label: '经典叫分（1 / 2 / 3 分）', short: '叫分模式' },
      ],
    },
    {
      key: 'allowSoloCall',
      label: '地主独打（1v3）',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '允许（可自选独打或暗喊己牌，倍数 ×2）', short: '可独打×2' },
        { value: false, label: '关闭（必喊外牌找队友 2v2）', short: '必找队友' },
      ],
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
      key: 'maxMultiplier',
      label: '封顶倍数',
      type: 'int',
      min: 0,
      max: 1024,
      default: 64,
      choices: [
        { value: 32, label: '32 倍封顶', short: '32倍封顶' },
        { value: 64, label: '64 倍封顶（经典）', short: '64倍封顶' },
        { value: 128, label: '128 倍封顶', short: '128倍封顶' },
        { value: 256, label: '256 倍封顶', short: '256倍封顶' },
        { value: 0, label: '不封顶（上不封顶）', short: '不封顶' },
      ],
      summary: '{value}倍封顶',
    },
    {
      key: 'allowFourWithTwo',
      label: '四带二规则',
      type: 'enum',
      default: 'both',
      choices: [
        { value: 'both', label: '允许四带两单 / 两对', short: '可四带二' },
        { value: 'singles_only', label: '仅允许四带两单', short: '四带两单' },
        { value: 'none', label: '禁止四带二', short: '禁四带二' },
      ],
    },
    {
      key: 'allowDouble',
      label: '加倍环节',
      type: 'bool',
      default: false,
      choices: [
        { value: false, label: '关闭（快节奏）', short: '无加倍' },
        { value: true, label: '开启（喊完队友后可加倍 ×2）', short: '可加倍' },
      ],
    },
    {
      key: 'enableSpring',
      label: '春天/反春天',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '开启（春天/反春天 ×2倍）', short: '含春天' },
        { value: false, label: '关闭', short: '无春天' },
      ],
    },
  ],

  texts: {
    matchStart: '四人斗地主（一副牌找朋友）正式开局！地主可喊牌暗找队友或独打 1v3！',
    roundStartRole: '庄家',
    roomDefaultSuffix: '的找朋友斗地主房',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new DouDizhu4AllyRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default doudizhu4AllyVariant;
export { DouDizhu4AllyRound };
