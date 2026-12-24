import { TILE_SETS } from '../../tiles.js';
import { SichuanMahjongRound } from './round.js';
import { runAutoStep } from './bot.js';

/** @type {import('../index.js').MahjongVariant} */
const sichuanVariant = {
  id: 'sichuan',
  name: '四川麻将',
  subtitle: '血战到底',
  description: '108 张（万筒条）· 换三张 · 定缺 · 血战到底 · 刮风下雨',
  playerCount: 4,
  tileSet: TILE_SETS.SICHUAN,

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
      key: 'maxFan',
      label: '封顶番数',
      type: 'int',
      min: 1,
      max: 20,
      default: 4,
      choices: [
        { value: 3, label: '3 番（8倍）' },
        { value: 4, label: '4 番（16倍）' },
        { value: 5, label: '5 番（32倍）' },
        { value: 6, label: '6 番（64倍）' },
        { value: 8, label: '8 番（256倍）' },
        { value: 10, label: '10 番（1024倍）' },
        { value: 12, label: '12 番（4096倍）' },
        { value: 16, label: '16 番（65536倍）' },
        { value: 20, label: '20 番（1048576倍）' },
      ],
      summary: '{value}番封顶',
    },
    {
      key: 'swapThree',
      label: '换三张',
      type: 'bool',
      default: true,
      choices: [
        { value: true, label: '开启（经典成都玩法）', short: '换三张' },
        { value: false, label: '关闭', short: '不换牌' },
      ],
    },
    {
      key: 'zimoMode',
      label: '自摸规则',
      type: 'enum',
      default: 'add_fan',
      choices: [
        { value: 'add_fan', label: '自摸加番（+1番）', short: '自摸加番' },
        { value: 'add_base', label: '自摸加底（+1底分）', short: '自摸加底' },
      ],
    },
    {
      key: 'dianGangHuaMode',
      label: '点杠花规则',
      type: 'enum',
      default: 'dian_pao',
      choices: [
        { value: 'dian_pao', label: '点杠花算点炮（点杠者赔）', short: '点杠花点炮' },
        { value: 'zi_mo', label: '点杠花算自摸（三家赔）', short: '点杠花自摸' },
      ],
    },
  ],

  texts: {
    matchStart: '牌局正式开始！血战到底！',
  },

  createRound({ rules, dealerSeat, roundNumber, deck }) {
    return new SichuanMahjongRound({ rules, dealerSeat, roundNumber, deck });
  },

  runAutoStep,
};

export default sichuanVariant;
export { SichuanMahjongRound };
