import { doudizhuRenderer } from './doudizhuTable.js';
import { texasHoldemRenderer } from './texasHoldemTable.js';
import { hupaiRenderer } from './hupaiTable.js';

/**
 * 牌桌渲染器注册表。
 *
 * 扩展新的棋牌玩法时：
 *   - 若复用麻将桌（4人牌河+罗盘），tableLayout 保持 'mahjong'（默认）即可；
 *   - 若新增斗地主 / 德州扑克 / 唬牌等专属牌桌，
 *     在此注册对应的 TableRenderer 实例即可被 gameApp.js 自动调度。
 */
const RENDERERS = new Map([
  ['doudizhu', doudizhuRenderer],
  ['texasholdem', texasHoldemRenderer],
  ['hupai', hupaiRenderer],
]);

export function registerTableRenderer(layoutId, renderer) {
  RENDERERS.set(layoutId, renderer);
}

/** 返回自定义牌桌渲染器；若为默认麻将桌则返回 null（走内置麻将渲染） */
export function getCustomTableRenderer(room, variantMeta = null) {
  const variantId = room?.rules?.variant;
  const fallbackLayout =
    variantId === 'doudizhu' || variantId === 'doudizhu4' || variantId === 'doudizhu4_ally'
      ? 'doudizhu'
      : variantId === 'texasholdem'
        ? 'texasholdem'
        : variantId === 'hupai'
          ? 'hupai'
          : 'mahjong';
  const layout = room?.game?.tableLayout || variantMeta?.tableLayout || fallbackLayout;
  return RENDERERS.get(layout) || null;
}

export function isPokerRoom(room, variantMeta = null) {
  const cat = room?.game?.category || variantMeta?.category;
  return cat === 'poker' || Boolean(getCustomTableRenderer(room, variantMeta));
}
