// 前端玩法元数据与规则表单工具。
// 玩法列表与规则字段（ruleFields）由服务端 /api/public/config 下发（见 src/engine/variants），
// 这里只负责：查找玩法、生成规则摘要、按 schema 渲染/读取表单。

// 服务端未下发玩法信息时（例如 App 连接到旧版服务器）使用的兜底定义
const FALLBACK_VARIANTS = [
  {
    id: 'sichuan',
    name: '四川麻将',
    subtitle: '血战到底',
    description: '108 张（万筒条）· 换三张 · 定缺 · 血战到底 · 刮风下雨',
    playerCount: 4,
    tileKinds: null,
    ruleFields: [
      {
        key: 'baseScore', label: '底分', type: 'int', min: 1, max: 100, default: 1, summary: '底分{value}',
        choices: [{ value: 1, label: '1 分' }, { value: 2, label: '2 分' }, { value: 5, label: '5 分' }, { value: 10, label: '10 分' }],
      },
      {
        key: 'maxFan', label: '封顶番数', type: 'int', min: 1, max: 20, default: 4, summary: '{value}番封顶',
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
      },
      {
        key: 'swapThree', label: '换三张', type: 'bool', default: true,
        choices: [{ value: true, label: '开启（经典成都玩法）', short: '换三张' }, { value: false, label: '关闭', short: '不换牌' }],
      },
      {
        key: 'zimoMode', label: '自摸规则', type: 'enum', default: 'add_fan',
        choices: [
          { value: 'add_fan', label: '自摸加番（+1番）', short: '自摸加番' },
          { value: 'add_base', label: '自摸加底（+1底分）', short: '自摸加底' },
        ],
      },
      {
        key: 'dianGangHuaMode', label: '点杠花规则', type: 'enum', default: 'dian_pao',
        choices: [
          { value: 'dian_pao', label: '点杠花算点炮（点杠者赔）', short: '点杠花点炮' },
          { value: 'zi_mo', label: '点杠花算自摸（三家赔）', short: '点杠花自摸' },
        ],
      },
    ],
  },
];

const FALLBACK_COMMON_FIELDS = [
  {
    key: 'totalRounds', label: '总局数', type: 'int', min: 1, max: 16, default: 8, summary: '{value}局',
    choices: [
      { value: 1, label: '1 局（单局体验）' }, { value: 4, label: '4 局' }, { value: 8, label: '8 局' },
      { value: 12, label: '12 局' }, { value: 16, label: '16 局' },
    ],
  },
  {
    key: 'turnTimeoutSec', label: '出牌限时', type: 'int', min: 0, max: 120, default: 30, summary: '{value}s限时',
    choices: [
      { value: 0, label: '不限时（好友休闲）', short: '不限时' }, { value: 15, label: '15 秒', short: '15s限时' },
      { value: 30, label: '30 秒', short: '30s限时' }, { value: 60, label: '60 秒', short: '60s限时' },
    ],
  },
];

export const DEFAULT_VARIANT_ID = 'sichuan';

export function getVariantList(config) {
  const list = config?.variants;
  return Array.isArray(list) && list.length > 0 ? list : FALLBACK_VARIANTS;
}

export function getCommonRuleFields(config) {
  const list = config?.common_rule_fields;
  return Array.isArray(list) && list.length > 0 ? list : FALLBACK_COMMON_FIELDS;
}

export function getVariantMeta(config, variantId) {
  const list = getVariantList(config);
  return list.find((v) => v.id === (variantId || DEFAULT_VARIANT_ID)) || list[0];
}

/** 「四川麻将·血战到底」 */
export function variantDisplayName(config, variantId) {
  const v = getVariantMeta(config, variantId);
  return v.subtitle ? `${v.name}·${v.subtitle}` : v.name;
}

function sameValue(a, b) {
  return a === b || String(a) === String(b);
}

function fieldValue(field, rules) {
  const v = rules?.[field.key];
  return v === undefined || v === null ? field.default : v;
}

/** 单个字段的摘要文字 */
export function formatFieldSummary(field, value) {
  const choice = (field.choices || []).find((c) => sameValue(c.value, value));
  if (choice?.short) return choice.short;
  if (field.summary) return field.summary.replaceAll('{value}', String(value));
  if (choice) return choice.label;
  return `${field.label}${value}`;
}

/**
 * 规则摘要，例如「底分1 · 4番封顶 · 换三张 · 自摸加番 · 点杠花点炮 · 8局 · 30s限时」
 * @param {object} config publicConfig
 * @param {object} rules
 * @param {{ withVariant?: boolean, fields?: string[] }} [opts]
 *   withVariant 是否在开头加上玩法名；fields 只输出指定键
 */
export function formatRulesSummary(config, rules = {}, opts = {}) {
  const variant = getVariantMeta(config, rules.variant);
  const fields = [...(variant.ruleFields || []), ...getCommonRuleFields(config)];
  const parts = [];
  if (opts.withVariant) parts.push(variantDisplayName(config, variant.id));
  for (const f of fields) {
    if (opts.fields && !opts.fields.includes(f.key)) continue;
    parts.push(formatFieldSummary(f, fieldValue(f, rules)));
  }
  return parts.join(' · ');
}

function escapeAttr(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * 按 schema 渲染表单字段。
 * @param {HTMLElement} container
 * @param {object[]} fields
 * @param {object} values 当前规则
 * @param {{ idPrefix?: string, numberInputs?: boolean, wrapperClass?: string, labelPrefix?: string }} [opts]
 *   numberInputs: int 字段用数字输入框（管理后台），否则优先用 choices 下拉
 */
export function renderRuleFields(container, fields, values = {}, opts = {}) {
  const prefix = opts.idPrefix || 'rule-';
  const wrapperClass = opts.wrapperClass || 'form-field';
  const labelPrefix = opts.labelPrefix || '';
  container.innerHTML = fields
    .map((f) => {
      const id = `${prefix}${f.key}`;
      const value = fieldValue(f, values);
      let control;
      if (f.type === 'int' && (opts.numberInputs || !f.choices?.length)) {
        control = `<input id="${id}" class="input" type="number" data-rule-key="${f.key}"
          ${Number.isFinite(f.min) ? `min="${f.min}"` : ''} ${Number.isFinite(f.max) ? `max="${f.max}"` : ''}
          value="${escapeAttr(value)}" />`;
      } else {
        const choices = [...(f.choices || [])];
        if (f.type === 'bool' && choices.length === 0) {
          choices.push({ value: true, label: '开启' }, { value: false, label: '关闭' });
        }
        // 当前值不在预设里时（例如后台设置了 3 分底），补一个选项避免丢值
        if (!choices.some((c) => sameValue(c.value, value))) {
          choices.push({ value, label: formatFieldSummary(f, value) });
        }
        control = `<select id="${id}" class="select" data-rule-key="${f.key}">
          ${choices
            .map((c) => `<option value="${escapeAttr(c.value)}" ${sameValue(c.value, value) ? 'selected' : ''}>${escapeAttr(c.label)}</option>`)
            .join('')}
        </select>`;
      }
      const help = f.help ? `<small class="field-help">${escapeAttr(f.help)}</small>` : '';
      return `<div class="${wrapperClass}"><label for="${id}">${escapeAttr(labelPrefix + f.label)}</label>${control}${help}</div>`;
    })
    .join('');
}

/** 读取 renderRuleFields 渲染出的表单值（按字段类型转换） */
export function readRuleFields(container, fields) {
  const out = {};
  for (const f of fields) {
    const el = container.querySelector(`[data-rule-key="${f.key}"]`);
    if (!el) continue;
    const raw = el.value;
    if (f.type === 'int') out[f.key] = Number(raw);
    else if (f.type === 'bool') out[f.key] = raw === 'true';
    else out[f.key] = raw;
  }
  return out;
}
