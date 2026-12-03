export interface Combatant {
  id: string;
  hp: number;
  ac: number;
  initiative: number;
  attack: number;
}

interface CombatantState extends Combatant {
  remaining: number;
  initiativeRoll: number;
}

export interface CombatState {
  order: [CombatantState, CombatantState];
  round: number;
  result: { winnerId: string | null } | null;
}

export interface AttackReceipt {
  actorId: string;
  targetId: string;
  roll: number;
  bonus: number;
  total: number;
  ac: number;
  hit: boolean;
  damage: number;
  remaining: number;
}

export function checkD20(roll: number): number {
  if (!Number.isInteger(roll) || roll < 1 || roll > 20) throw new RangeError("d20 骰点必须为 1–20 的整数。");
  return roll;
}

export function startCombat(participants: readonly [Combatant, Combatant], roll: () => number): CombatState {
  const enter = (profile: Combatant): CombatantState => ({ ...profile, remaining: profile.hp, initiativeRoll: checkD20(roll()) });
  const first = enter(participants[0]);
  const second = enter(participants[1]);
  const score = (entry: CombatantState) => entry.initiativeRoll + entry.initiative;
  const order: CombatState["order"] = score(first) >= score(second) ? [first, second] : [second, first];
  return { order, round: 0, result: null };
}

export function fightRound(state: CombatState, roll: () => number) {
  if (state.result) return { state, attacks: [] as AttackReceipt[] };
  const order: CombatState["order"] = [{ ...state.order[0] }, { ...state.order[1] }];
  const attacks: AttackReceipt[] = [];
  for (const [actor, target] of [[order[0], order[1]], [order[1], order[0]]] as const) {
    if (actor.remaining === 0 || target.remaining === 0) break;
    const die = checkD20(roll());
    const total = die + actor.attack;
    const hit = die === 20 || (die !== 1 && total >= target.ac);
    const damage = hit ? (die === 20 ? 4 : 2) : 0;
    target.remaining = Math.max(0, target.remaining - damage);
    attacks.push({
      actorId: actor.id, targetId: target.id, roll: die, bonus: actor.attack, total,
      ac: target.ac, hit, damage, remaining: target.remaining,
    });
  }
  const round = state.round + 1;
  const [first, second] = order;
  const result = first.remaining === 0 || second.remaining === 0 || round >= 3
    ? { winnerId: first.remaining === second.remaining ? null
      : first.remaining > second.remaining ? first.id : second.id } : null;
  return { state: { order, round, result }, attacks };
}
