import crypto from 'node:crypto';

/**
 * 技能麻将（恶搞技能牌）技能目录与发牌规则。
 *
 * category:
 *   - 'nasty'   单体恶心技（可被「反弹符」弹回施法者）
 *   - 'chaos'   全场搅局技
 *   - 'buff'    自我增益技
 *   - 'passive' 被动反制技（自动触发）
 *
 * targetType:
 *   - 'none'              无需选目标或手牌
 *   - 'opponent'          需选一位未胡对手
 *   - 'self_tile'         需选自己手里的 1 张牌
 *   - 'opponent_and_tile' 需选一位未胡对手 + 自己手里的 1 张牌
 */
export const SKILLS = Object.freeze([
  {
    id: 'force_reque',
    icon: '🔀',
    name: '强行改缺',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '把对手定缺改成他最多的花色',
    desc: '强行将目标的定缺花色改成他手里最多的一门非当前缺花色（优先选不在其副露中的花色）。',
  },
  {
    id: 'steal_swap',
    icon: '🦝',
    name: '顺手牵羊',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent_and_tile',
    reflectable: true,
    passive: false,
    shortDesc: '塞 1 张废牌换走对手好牌',
    desc: '把你选中的 1 张手牌强塞给目标，换走他手里 1 张核心好牌（高协同非定缺牌）。',
  },
  {
    id: 'blind_discard',
    icon: '🤪',
    name: '手滑魔咒',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '让对手下回合随机盲出一张',
    desc: '目标下次轮到摸牌时不受控制，系统直接替他随机打出一张合法牌。',
  },
  {
    id: 'freeze_turn',
    icon: '🧊',
    name: '冰封跳过',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '让对手下回合跳过摸牌出牌',
    desc: '冰冻目标 1 回合，下次轮到他时直接跳过摸牌和出牌。',
  },
  {
    id: 'seal_melds',
    icon: '🔒',
    name: '封口禁令',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '禁对手碰牌杠牌 2 回合',
    desc: '封住目标 2 个出牌回合，期间禁止碰牌和杠牌。',
  },
  {
    id: 'expose_hand',
    icon: '👁️',
    name: '掀桌明牌',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '亮出对手全部手牌 2 回合',
    desc: '掀开目标全部手牌给全桌围观，持续 2 个出牌回合。',
  },
  {
    id: 'bounty_mark',
    icon: '🎯',
    name: '破产通缉',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '本局对手胡牌赔付全翻倍',
    desc: '给目标贴上通缉令持续本局，胡牌结算时他的赔付金额全部翻倍（×2）。',
  },
  {
    id: 'steal_skill',
    icon: '🥷',
    name: '顺手摸技',
    category: 'nasty',
    tone: 'nasty',
    targetType: 'opponent',
    reflectable: true,
    passive: false,
    shortDesc: '随机偷走对手 1 张技能牌',
    desc: '从目标手里随机偷走 1 张未使用的技能牌据为己有。',
  },
  {
    id: 'chaos_shuffle',
    icon: '🌪️',
    name: '乾坤搅局',
    category: 'chaos',
    tone: 'chaos',
    targetType: 'none',
    reflectable: false,
    passive: false,
    shortDesc: '全桌各交 2 张牌混匀重发',
    desc: '全桌未胡玩家各随机交出 2 张牌（手牌不足 2 张则交全部），混匀后重新随机发回等量手牌。',
  },
  {
    id: 'extort_tax',
    icon: '💸',
    name: '强收保护费',
    category: 'chaos',
    tone: 'chaos',
    targetType: 'none',
    reflectable: false,
    passive: false,
    shortDesc: '每位未胡对手交 2 倍底分',
    desc: '立刻向场上每位未胡对手强收 2 倍底分保护费（严格零和）。',
  },
  {
    id: 'reverse_order',
    icon: '🌀',
    name: '逆转乾坤',
    category: 'chaos',
    tone: 'chaos',
    targetType: 'none',
    reflectable: false,
    passive: false,
    shortDesc: '反转全桌出牌顺序',
    desc: '立刻反转全桌出牌顺序（逆时针 ↔ 顺时针）。',
  },
  {
    id: 'god_draw',
    icon: '🔮',
    name: '钦点神抽',
    category: 'buff',
    tone: 'buff',
    targetType: 'self_tile',
    reflectable: false,
    passive: false,
    shortDesc: '换掉 1 张废牌从牌墙抓神牌',
    desc: '把你选中的 1 张废牌塞回牌墙并洗匀，从牌墙精准摸出最能凑胡/凑听/高协同的神牌。',
  },
  {
    id: 'fan_boost',
    icon: '🔥',
    name: '狂暴加倍',
    category: 'buff',
    tone: 'buff',
    targetType: 'none',
    reflectable: false,
    passive: false,
    shortDesc: '本局胡牌 +2 番且封顶 +2',
    desc: '本局你的胡牌额外 +2 番，个人封顶番数同步 +2（可叠加）。',
  },
  {
    id: 'reflect_shield',
    icon: '🪞',
    name: '反弹符',
    category: 'passive',
    tone: 'passive',
    targetType: 'none',
    reflectable: false,
    passive: true,
    shortDesc: '自动反弹一次单体恶心技',
    desc: '被动技能，留在手里即可；当任意对手对你放单体恶心技时自动消耗并把技能弹回给施法者。',
  },
]);

export const SKILL_MAP = Object.freeze(Object.fromEntries(SKILLS.map((s) => [s.id, s])));

/** 发给客户端的轻量目录 */
export const SKILL_CATALOG_PUBLIC = Object.freeze(
  SKILLS.map(({ id, icon, name, category, tone, targetType, reflectable, passive, shortDesc, desc }) => ({
    id,
    icon,
    name,
    category,
    tone,
    targetType,
    reflectable,
    passive,
    shortDesc,
    desc,
  }))
);

export const SKILL_POOLS = Object.freeze({
  all: Object.freeze({
    ids: SKILLS.map((s) => s.id),
    allowDuplicates: false,
    maxReflect: 1,
  }),
  nasty: Object.freeze({
    ids: [
      'force_reque',
      'steal_swap',
      'blind_discard',
      'freeze_turn',
      'seal_melds',
      'expose_hand',
      'bounty_mark',
      'steal_skill',
      'chaos_shuffle',
      'extort_tax',
      'reverse_order',
      'reflect_shield',
    ],
    allowDuplicates: false,
    maxReflect: 1,
  }),
  chaos: Object.freeze({
    ids: SKILLS.map((s) => s.id),
    allowDuplicates: true,
    maxReflect: 2,
  }),
});

export const SKILL_COUNT_FIELD = Object.freeze({
  key: 'skillsPerPlayer',
  label: '每人技能数',
  type: 'int',
  min: 2,
  max: 5,
  default: 3,
  choices: [
    { value: 2, label: '2 张（轻量互坑）', short: '每人2张技能' },
    { value: 3, label: '3 张（推荐）', short: '每人3张技能' },
    { value: 4, label: '4 张（高能混战）', short: '每人4张技能' },
    { value: 5, label: '5 张（极致发疯）', short: '每人5张技能' },
  ],
  summary: '每人{value}张技能',
  help: '每局开局时为每位玩家随机发放指定数量的技能牌，每回合限主动释放 1 张。',
});

export const SKILL_POOL_FIELD = Object.freeze({
  key: 'skillPool',
  label: '技能池风格',
  type: 'enum',
  default: 'all',
  choices: [
    { value: 'all', label: '全技能混战（推荐）', short: '全技能混战' },
    { value: 'nasty', label: '纯恶心互坑（无增益）', short: '纯恶心互坑' },
    { value: 'chaos', label: '超级混沌（允许重复）', short: '超级混沌' },
  ],
  help: '控制每局抽取技能牌的范围与是否允许同一人重复抽到。',
});

/** 为 4 位玩家随机抽取本局技能牌实例 */
export function dealSkillsForRound(count = 3, poolId = 'all', nextInstanceIdFn = null) {
  const pool = SKILL_POOLS[poolId] || SKILL_POOLS.all;
  const n = Math.max(2, Math.min(5, Math.floor(Number(count) || 3)));
  let localSeq = 1;
  const makeId = typeof nextInstanceIdFn === 'function' ? nextInstanceIdFn : () => `sk_${localSeq++}`;

  return [0, 1, 2, 3].map(() => {
    const hand = [];
    let reflectCount = 0;

    if (!pool.allowDuplicates) {
      const bag = [...pool.ids];
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = crypto.randomInt(0, i + 1);
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      for (const skillId of bag) {
        if (hand.length >= n) break;
        if (skillId === 'reflect_shield' && reflectCount >= pool.maxReflect) continue;
        if (skillId === 'reflect_shield') reflectCount += 1;
        hand.push({ instanceId: makeId(), skillId });
      }
    } else {
      while (hand.length < n) {
        const candidates =
          reflectCount >= pool.maxReflect ? pool.ids.filter((id) => id !== 'reflect_shield') : pool.ids;
        const skillId = candidates[crypto.randomInt(0, candidates.length)];
        if (skillId === 'reflect_shield') reflectCount += 1;
        hand.push({ instanceId: makeId(), skillId });
      }
    }

    return hand;
  });
}
