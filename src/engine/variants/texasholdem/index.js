import { CARD_DECKS } from '../../cards.js';
import { TexasHoldemRound } from './round.js';
import { runAutoStep } from './bot.js';

/**
 * 无限注德州扑克玩法定义。
 * @type {import('../index.js').GameVariant}
 */
const texasholdemVariant = {
  id: 'texasholdem',
  name: '德州扑克',
  subtitle: '无限注',
  description: '52 张扑克 · 2~6 人桌 · 翻牌/转牌/河牌四街博弈 · 支持主池边池、全下跑马与实时牌力提示',
  category: 'poker',
  tableLayout: 'texasholdem',
  playerCount: 6,
  getPlayerCount(rules) {
    const n = Math.floor(Number(rules?.seatCount) || 6);
    return Math.min(6, Math.max(2, n));
  },
  cardDeck: CARD_DECKS.STANDARD_52,

  ruleFields: [
    {
      key: 'seatCount',
      label: '牌桌人数',
      type: 'int',
      min: 2,
      max: 6,
      default: 6,
      choices: [
        { value: 2, label: '2 人（单挑 Heads-Up）', short: '2人单挑' },
        { value: 4, label: '4 人（快节奏桌）', short: '4人桌' },
        { value: 6, label: '6 人（经典六人桌）', short: '6人桌' },
      ],
      summary: '{value}人桌',
    },
    {
      key: 'smallBlind',
      label: '盲注级别（小盲 / 大盲）',
      type: 'int',
      min: 1,
      max: 100,
      default: 5,
      choices: [
        { value: 1, label: '1 / 2（轻松娱乐）', short: '盲注1/2' },
        { value: 5, label: '5 / 10（经典标准）', short: '盲注5/10' },
        { value: 10, label: '10 / 20（进阶对局）', short: '盲注10/20' },
        { value: 25, label: '25 / 50（高额桌）', short: '盲注25/50' },
        { value: 50, label: '50 / 100（豪客桌）', short: '盲注50/100' },
      ],
      summary: '小盲{value}',
    },
    {
      key: 'buyInBB',
      label: '单手有效筹码',
      type: 'int',
      min: 20,
      max: 500,
      default: 100,
      choices: [
        { value: 50, label: '50 BB（短码快攻）', short: '50BB带入' },
        { value: 100, label: '100 BB（标准深码）', short: '100BB带入' },
        { value: 200, label: '200 BB（超深筹码）', short: '200BB带入' },
      ],
      summary: '{value}BB',
    },
    {
      key: 'ante',
      label: '前注（Ante）',
      type: 'bool',
      default: false,
      choices: [
        { value: false, label: '关闭（标准盲注）', short: '无前注' },
        { value: true, label: '开启（每人 1 倍小盲前注）', short: '含前注' },
      ],
    },
  ],

  texts: {
    matchStart: '无限注德州扑克正式开局！请查看底牌，注意盲注位置！',
    roundStartRole: '庄家(BTN)',
    roomDefaultSuffix: '的德州扑克桌',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new TexasHoldemRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default texasholdemVariant;
export { TexasHoldemRound };
