import { fightRound, startCombat } from "./combat.ts";
import type { AttackReceipt, CombatState } from "./combat.ts";
import { npcActors } from "./npc-roster.ts";
import type { SceneState } from "./rules.ts";
import type { Scenario } from "./scenario.ts";

export interface NpcAgenda {
  id: string;
  label: string;
  kind: "exchange" | "dispute";
  locationId: string;
  startsAt: number;
  participants: readonly [string, string];
}

const relationships = { cooperative: "协作", tense: "对峙", hostile: "敌对", truce: "停战" } as const;

interface NpcSceneEvent {
  turn: number;
  witnessed: boolean;
  narrative: string;
  lines?: { speakerId: string; text: string }[];
  initiative?: { actorId: string; roll: number; total: number }[];
  round?: number;
  attacks?: AttackReceipt[];
}

interface NpcSceneProgress {
  phase: "talking" | "fighting" | "closed";
  relationship: keyof typeof relationships;
  events: NpcSceneEvent[];
  combat?: CombatState;
  mediationTried?: boolean;
}

export type NpcSceneState = Record<string, NpcSceneProgress>;

function record(progress: NpcSceneProgress, event: NpcSceneEvent): NpcSceneProgress {
  return { ...progress, events: [...progress.events, event] };
}

export function advanceNpcScenes(scenario: Scenario, before: SceneState, state: SceneState, roll: () => number) {
  const agendas = scenario.cityPlan?.npcAgendas;
  if (!agendas?.length || state.turn <= before.turn || state.ending) return state.npcScenes;
  const progress = { ...state.npcScenes };
  const names = new Map(npcActors(scenario, state).map(({ id, name }) => [id, name]));
  for (let turn = before.turn + 1; turn <= state.turn; turn += 1) {
    const { rivalPressure, patrolMove } = turn === state.turn ? state : before;
    // 跨时段移动只在抵达时视为在场。
    const site = before.locationId === state.locationId || turn === state.turn ? state.locationId : undefined;
    for (const agenda of agendas) {
      const [first, second] = agenda.participants;
      const left = names.get(first);
      const right = names.get(second);
      if (!left || !right || first === second) continue;
      const witnessed = site === agenda.locationId;
      const stamp = { turn, witnessed };
      const current = progress[agenda.id];
      if (!current) {
        if (turn !== agenda.startsAt) continue;
        if (agenda.kind === "exchange") {
          progress[agenda.id] = {
            phase: "closed", relationship: "cooperative",
            events: [{
              ...stamp, narrative: `${left}与${right}交换了巡查见闻，约定给夜巡的人留出通道。`,
              lines: [
                { speakerId: first, text: "你若见到结界异动，可以告诉我。我们会给夜巡的人留出路。" },
                { speakerId: second, text: "好。经过岗亭时别惊动换班的人，有确切动静我会记下。" },
              ],
            }],
          };
        } else {
          progress[agenda.id] = {
            phase: "talking", relationship: "tense",
            events: [{
              ...stamp, narrative: `${left}与${right}的使魔在同一处节点相遇，双方隔着结界交涉。`,
              lines: [
                { speakerId: first, text: rivalPressure ? "撤开巡守，我要核查这里的回响。" : "我想查一次回响。你愿意先留一条路吗？" },
                { speakerId: second, text: patrolMove === "observe" ? "各看各的，可以商量。别动结界。" : "这处节点由我看守。你的使魔再靠近，我就拦下来。" },
              ],
            }],
          };
        }
        continue;
      }
      if (current.phase === "closed") continue;
      if (current.phase === "talking" && !rivalPressure && patrolMove === "observe") {
        progress[agenda.id] = record({ ...current, phase: "closed", relationship: "truce" }, {
          ...stamp, narrative: `${left}和${right}约定各自观察，双方暂时停战。`,
          lines: [{ speakerId: first, text: "各退一步，这次先按约观察。" }, { speakerId: second, text: "我同意，留一道通路。" }],
        });
        continue;
      }
      const combat = current.combat ?? startCombat([
        { id: first, hp: 6, ac: 12, initiative: 1, attack: 4 },
        { id: second, hp: 6, ac: 13, initiative: 0, attack: 4 },
      ], roll);
      const round = fightRound(combat, roll);
      const winner = round.state.result?.winnerId;
      const outcome = winner ? `${names.get(winner)}一方占上风，双方收回参与交锋的使魔。`
        : round.state.result ? "双方均退回结界，交战结束。" : "";
      progress[agenda.id] = record({
        ...current, phase: round.state.result ? "closed" : "fighting", relationship: "hostile", combat: round.state,
      }, {
        ...stamp, narrative: `${left}与${right}的使魔交战，第 ${round.state.round} 轮。${outcome}`,
        initiative: current.combat ? undefined
          : combat.order.map(({ id, initiativeRoll, initiative }) => ({ actorId: id, roll: initiativeRoll, total: initiativeRoll + initiative })),
        round: round.state.round, attacks: round.attacks,
      });
    }
  }
  return progress;
}

export function mediationOptions(scenario: Scenario, state: SceneState) {
  return (scenario.cityPlan?.npcAgendas ?? []).filter((agenda) => {
    const progress = state.npcScenes?.[agenda.id];
    return !state.ending && agenda.locationId === state.locationId && progress && progress.phase !== "closed" && !progress.mediationTried;
  });
}

export function mediateNpcScene(agenda: NpcAgenda, state: SceneState, success: boolean, narrative: string): NpcSceneState {
  const progress = state.npcScenes?.[agenda.id];
  if (!progress) throw new Error("交涉场景还未开始。");
  return {
    ...state.npcScenes,
    [agenda.id]: record({
      ...progress, mediationTried: true, phase: success ? "closed" : progress.phase, relationship: success ? "truce" : progress.relationship,
    }, { turn: state.turn, witnessed: true, narrative }),
  };
}

export function npcSceneObservations(scenario: Scenario, state: SceneState, audienceId?: string) {
  const actors = audienceId ? npcActors(scenario, state) : [];
  return (scenario.cityPlan?.npcAgendas ?? []).flatMap((agenda) => (state.npcScenes?.[agenda.id]?.events ?? [])
    .filter((entry) => audienceId ? agenda.participants.includes(audienceId) || (audienceId === "servant" && entry.witnessed) : entry.witnessed)
    .map(({ turn, narrative, lines }) => {
      const other = agenda.kind === "dispute" && agenda.participants.includes(audienceId ?? "")
        ? actors.find(({ id }) => id !== audienceId && agenda.participants.includes(id)) : undefined;
      // 使魔碰面能建立亲历记忆。称呼沿用对方仍未通报姓名时的视角。
      return { turn, kind: "npc-interaction" as const, narrative: other ? narrative.replaceAll(other.name, "对方御主") : narrative, lines };
    }))
    .sort((left, right) => left.turn - right.turn);
}

export function npcSceneView(scenario: Scenario, state: SceneState) {
  const actors = npcActors(scenario, state);
  const actorName = (id: string) => actors.find((actor) => actor.id === id)?.name ?? "人物";
  const active = new Set(mediationOptions(scenario, state).map(({ id }) => id));
  return {
    current: (scenario.cityPlan?.npcAgendas ?? []).flatMap((agenda) => {
      const progress = state.npcScenes?.[agenda.id];
      return progress && agenda.locationId === state.locationId && (progress.phase !== "closed" || progress.events.at(-1)?.witnessed) ? [{
        id: agenda.id, label: agenda.label, phase: progress.phase, relationship: relationships[progress.relationship],
        participants: agenda.participants.map(actorName), canMediate: active.has(agenda.id),
        combatants: progress.combat?.order.map(({ id, remaining, hp }) => ({ name: actorName(id), hp: remaining, maxHp: hp })),
      }] : [];
    }),
    events: (scenario.cityPlan?.npcAgendas ?? []).flatMap((agenda) => (state.npcScenes?.[agenda.id]?.events ?? [])
      .filter(({ witnessed }) => witnessed).map(({ witnessed: _witnessed, lines, initiative, attacks, ...event }) => ({
        ...event, label: agenda.label,
        lines: lines?.map(({ speakerId, text }) => ({ name: actorName(speakerId), text })),
        initiative: initiative?.map(({ actorId, roll, total }) => ({ name: actorName(actorId), roll, total })),
        attacks: attacks?.map(({ actorId, targetId, ...attack }) => ({ ...attack, actor: actorName(actorId), target: actorName(targetId) })),
      }))).sort((left, right) => left.turn - right.turn),
  };
}
