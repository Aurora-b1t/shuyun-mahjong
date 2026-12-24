import crypto from 'node:crypto';
import {
  chooseSwapThree,
  chooseDingQue,
  chooseClaimAction,
  chooseTurnAction,
} from '../sichuan/bot.js';
import { getTingOptions } from '../sichuan/scoring.js';
import { SKILL_MAP } from './skills.js';

function randomInt(max) {
  return crypto.randomInt(0, max);
}

/** 挑选最值得恶搞的对手（优先副露多、总分高、手上技能多） */
function pickBestTarget(round, seat, validTargets, skillId) {
  if (!validTargets || validTargets.length === 0) return null;
  let best = validTargets[0];
  let bestScore = -Infinity;
  for (const s of validTargets) {
    const p = round.players[s];
    let sc = p.melds.length * 14 + (round.roundDeltas[s] || 0) * 1.5 + randomInt(8);
    if (skillId === 'steal_skill') sc += round.skills[s].length * 16;
    if (skillId === 'force_reque' && p.voidSuit && !p.hand.some((t) => t[0] === p.voidSuit)) {
      sc += 25;
    }
    if (skillId === 'expose_hand' && round.debuffs[s].exposedTurns <= 0) sc += 12;
    if (skillId === 'seal_melds' && round.debuffs[s].sealTurns <= 0) sc += 12;
    if (skillId === 'bounty_mark' && !round.debuffs[s].bounty) sc += 10;
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  return best;
}

/** 决定人机在当前 TURN_ACTION 是否主动放一张技能牌 */
export function chooseSkillAction(round, seat, level = 'normal') {
  if (round.skillUsedThisTurn || round.phase !== 'PLAYING' || round.subPhase !== 'TURN_ACTION') {
    return null;
  }
  const mySkills = round.skills[seat] || [];
  const castable = mySkills.filter((entry) => round._canCastSkillNow(seat, entry));
  if (castable.length === 0) return null;

  const self = round.players[seat];
  const baseActions = round.getValidActions(seat);
  const canHuNow = baseActions.some((a) => a.type === 'HU');

  // 立刻能胡且手里有狂暴加倍：先开狂暴再胡！
  if (canHuNow) {
    const boost = castable.find((entry) => entry.skillId === 'fan_boost');
    if (boost) {
      return { type: 'CAST_SKILL', instanceId: boost.instanceId };
    }
    return null;
  }

  // 控制施法节奏：前期小概率放，中后期积极放，避免第一回合就把技能甩空
  const wallLeft = round.remainingWall;
  const urgency = wallLeft <= 24 ? 0.85 : wallLeft <= 40 ? 0.55 : round.turnCount <= 3 ? 0.25 : 0.42;
  const chance = level === 'easy' ? Math.max(0.2, urgency * 0.7) : level === 'hard' ? Math.min(0.95, urgency * 1.15) : urgency;

  // 若手上有技能数量很多，提高释放概率
  const effectiveChance = mySkills.length >= 4 ? Math.max(chance, 0.65) : chance;
  if (crypto.randomInt(0, 100) >= Math.floor(effectiveChance * 100)) {
    return null;
  }

  const selfWaits =
    self.hand.length + self.melds.length * 3 === 13
      ? getTingOptions(self.hand, self.melds, self.voidSuit, null, round._rulesForSeat(seat), round._huExtraContext(seat))
      : [];

  // 给每张可放技能打优先级
  const scored = [];
  for (const entry of castable) {
    const def = SKILL_MAP[entry.skillId];
    if (!def) continue;
    let priority = 50 + randomInt(25);
    if (def.id === 'fan_boost') priority = selfWaits.length > 0 || self.melds.length >= 2 ? 92 : 64;
    if (def.id === 'god_draw') priority = wallLeft <= 32 ? 95 : 78;
    if (def.id === 'extort_tax') priority = 74;
    if (def.id === 'steal_swap') priority = 76;
    if (def.id === 'force_reque') priority = 72;
    if (def.id === 'bounty_mark') priority = 68;
    if (def.id === 'freeze_turn') priority = 66;
    if (def.id === 'blind_discard') priority = 64;
    if (def.id === 'steal_skill') priority = 65;
    if (def.id === 'expose_hand') priority = 58;
    if (def.id === 'seal_melds') priority = 60;
    if (def.id === 'reverse_order') priority = 48;
    if (def.id === 'chaos_shuffle') {
      // 自己已经很好（很多副露）时不轻易搅局
      priority = self.melds.length >= 2 && level !== 'easy' ? 10 : 56;
    }
    scored.push({ entry, def, priority });
  }
  scored.sort((a, b) => b.priority - a.priority);
  const choice = scored[0];
  if (!choice) return null;

  const { entry, def } = choice;
  const action = { type: 'CAST_SKILL', instanceId: entry.instanceId };

  if (def.targetType === 'opponent' || def.targetType === 'opponent_and_tile') {
    const validTargets = round._getValidTargetsForSkill(seat, def.id);
    if (validTargets.length === 0) return null;
    action.targetSeat = pickBestTarget(round, seat, validTargets, def.id);
  }
  if (def.targetType === 'self_tile' || def.targetType === 'opponent_and_tile') {
    action.giveTile = round._pickWorstTile(seat);
  }
  return action;
}

/**
 * 技能麻将自动操作入口（人机 / 托管 / 超时）。
 */
export function runAutoStep(round, targetSeats, levelOf = () => 'normal') {
  const r = round;
  if (!r || r.phase === 'FINISHED') return false;

  let mutated = false;

  if (r.phase === 'SWAP_THREE') {
    for (const s of targetSeats) {
      if (r.swapSubmissions[s] !== null) continue;
      const pick = chooseSwapThree(r.players[s].hand, levelOf(s));
      if (r.submitSwapThree(s, pick).ok) mutated = true;
    }
  } else if (r.phase === 'DING_QUE') {
    for (const s of targetSeats) {
      if (r.dingQueSubmissions[s] !== null) continue;
      const suit = chooseDingQue(r.players[s].hand, levelOf(s));
      if (r.submitDingQue(s, suit).ok) mutated = true;
    }
  } else if (r.phase === 'PLAYING') {
    if (r.subPhase === 'TURN_ACTION' || r.subPhase === 'DISCARD_ONLY') {
      const s = targetSeats[0];
      if (s === r.currentTurnSeat) {
        const level = levelOf(s);
        if (r.subPhase === 'TURN_ACTION' && !r.skillUsedThisTurn) {
          const skillAction = chooseSkillAction(r, s, level);
          if (skillAction && r.performAction(s, skillAction).ok) {
            return true;
          }
        }
        const view = r.getPlayerView(s);
        const action = chooseTurnAction(view, level);
        if (r.performAction(s, action).ok) mutated = true;
      }
    } else if (r.subPhase === 'CLAIM_DISCARD' || r.subPhase === 'CLAIM_QIANG_GANG') {
      for (const s of targetSeats) {
        if (r.phase !== 'PLAYING') break;
        if (r.subPhase !== 'CLAIM_DISCARD' && r.subPhase !== 'CLAIM_QIANG_GANG') break;
        const view = r.getPlayerView(s);
        if (view.validActions.length === 0) continue;
        const action = chooseClaimAction(view, levelOf(s));
        if (r.performAction(s, action).ok) mutated = true;
      }
    }
  }

  return mutated;
}
