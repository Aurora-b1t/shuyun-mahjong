/**
 * 规则字段描述（schema）与通用校验。
 *
 * 每个玩法用 ruleFields 描述自己的可配置规则，服务端据此校验/补默认值，
 * 前端据此自动渲染建房表单和规则摘要，新增玩法时无需再改表单代码。
 *
 * 字段格式：
 * {
 *   key: 'baseScore',            // rules 中的键名
 *   label: '底分',               // 表单标签
 *   type: 'int' | 'bool' | 'enum',
 *   default: 1,
 *   min / max,                   // int 专用：合法范围
 *   choices: [                   // enum 必填；int/bool 可选（作为玩家建房时的下拉预设）
 *     { value: 1, label: '1 分', short: '底分1' },
 *   ],
 *   summary: '底分{value}',       // 可选：规则摘要模板；不写则用所选 choice 的 short/label
 *   help: '说明文字',             // 可选
 * }
 */

/**
 * @typedef {Object} RuleChoice
 * @property {number|string|boolean} value
 * @property {string} label
 * @property {string} [short]
 */

/**
 * @typedef {Object} RuleField
 * @property {string} key
 * @property {string} label
 * @property {'int'|'bool'|'enum'} type
 * @property {number|string|boolean} default
 * @property {number} [min]
 * @property {number} [max]
 * @property {RuleChoice[]} [choices]
 * @property {string} [summary]
 * @property {string} [help]
 */

function isBlank(v) {
  return v === undefined || v === null || v === '';
}

/** 按单个字段校验并返回合法值 */
export function sanitizeField(field, value) {
  switch (field.type) {
    case 'int': {
      if (isBlank(value)) return field.default;
      const n = Math.floor(Number(value));
      if (!Number.isFinite(n)) return field.default;
      const min = Number.isFinite(field.min) ? field.min : -Infinity;
      const max = Number.isFinite(field.max) ? field.max : Infinity;
      return Math.min(max, Math.max(min, n));
    }
    case 'bool': {
      if (isBlank(value)) return field.default;
      if (value === 'false' || value === '0') return false;
      if (value === 'true' || value === '1') return true;
      return Boolean(value);
    }
    case 'enum': {
      const choices = field.choices || [];
      const hit = choices.find((c) => c.value === value || String(c.value) === String(value));
      return hit ? hit.value : field.default;
    }
    default:
      return isBlank(value) ? field.default : value;
  }
}

/**
 * 只保留 schema 中声明的字段，并逐一校验。
 * @param {RuleField[]} fields
 * @param {Record<string, unknown>} input
 */
export function sanitizeBySchema(fields, input = {}) {
  const out = {};
  for (const field of fields) {
    out[field.key] = sanitizeField(field, input ? input[field.key] : undefined);
  }
  return out;
}

/** schema 的默认值对象 */
export function defaultsFromSchema(fields) {
  const out = {};
  for (const field of fields) out[field.key] = field.default;
  return out;
}

/** 校验 schema 自身是否书写正确（注册玩法时调用，便于尽早发现配置错误） */
export function validateSchema(fields, ownerName = 'variant') {
  if (!Array.isArray(fields)) throw new Error(`${ownerName}: ruleFields 必须是数组`);
  const seen = new Set();
  for (const f of fields) {
    if (!f || typeof f.key !== 'string' || !f.key) throw new Error(`${ownerName}: 规则字段缺少 key`);
    if (seen.has(f.key)) throw new Error(`${ownerName}: 规则字段 ${f.key} 重复`);
    seen.add(f.key);
    if (!['int', 'bool', 'enum'].includes(f.type)) {
      throw new Error(`${ownerName}: 规则字段 ${f.key} 的 type 无效`);
    }
    if (f.type === 'enum' && (!Array.isArray(f.choices) || f.choices.length === 0)) {
      throw new Error(`${ownerName}: 枚举字段 ${f.key} 必须提供 choices`);
    }
    if (f.default === undefined) throw new Error(`${ownerName}: 规则字段 ${f.key} 缺少 default`);
  }
}
