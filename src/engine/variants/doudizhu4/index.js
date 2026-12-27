import { CARD_DECKS } from '../../cards.js';
import { DouDizhu4Round } from './round.js';
import { runAutoStep } from './bot.js';

/**
 * 四人斗地主（两副牌 108 张）玩法定义。
 * @type {import('../index.js').GameVariant}
 */
const doudizhu4Variant = {
  id: 'doudizhu4',
  name: '四人斗地主',
  subtitle: '两副牌',
  description: '两副牌 108 张 · 4 人开局（1 地主 vs 3 农民）· 8 张底牌 · 4~8 张多级炸弹 & 四王天王炸',
  category: 'poker',
  tableLayout: 'doudizhu',
  playerCount: 4,
  cardDeck: CARD_DECKS.DOUBLE_108,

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
      max: 2048,
      default: 128,
      choices: [
        { value: 64, label: '64 倍封顶', short: '64倍封顶' },
        { value: 128, label: '128 倍封顶（经典）', short: '128倍封顶' },
        { value: 256, label: '256 倍封顶', short: '256倍封顶' },
        { value: 512, label: '512 倍封顶', short: '512倍封顶' },
        { value: 1024, label: '1024 倍封顶', short: '1024倍封顶' },
        { value: 0, label: '不封顶（上不封顶）', short: '不封顶' },
      ],
      summary: '{value}倍封顶',
    },
    {
      key: 'wingRule',
      label: '带牌规则',
      type: 'enum',
      default: 'pairs_only',
      choices: [
        { value: 'pairs_only', label: '标准四人（三带二 / 飞机带对）', short: '标准三带二' },
        { value: 'classic', label: '兼容模式（允许三带一 / 飞机带单）', short: '含三带一' },
      ],
    },
    {
      key: 'allowDouble',
      label: '加倍环节',
      type: 'bool',
      default: false,
      choices: [
        { value: false, label: '关闭（快节奏）', short: '无加倍' },
        { value: true, label: '开启（叫完地主可加倍 ×2）', short: '可加倍' },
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
    matchStart: '四人斗地主（两副牌 108 张）正式开局！庄家先叫地主！',
    roundStartRole: '庄家',
    roomDefaultSuffix: '的四人斗地主房',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new DouDizhu4Round({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default doudizhu4Variant;
export { DouDizhu4Round };
