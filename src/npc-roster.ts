import type { SceneState } from "./rules.ts";
import type { Scenario } from "./scenario.ts";

export interface NpcActor {
  id: string;
  name: string;
  role: "servant" | "witness" | "rival" | "contender";
  title: string;
  background: string;
  voice: string;
  motive?: string;
  channel: string;
  present: boolean;
}

const cityWitnesses: Record<string, string> = { 上海: "陆照秋", 南京: "周遇川", 杭州: "叶浅汀" };

export function npcActors(scenario: Scenario, state: SceneState): NpcActor[] {
  const { servant, rival, cityPlan: plan } = scenario;
  const patrol = plan?.contender;
  return [
    {
      id: "servant", name: servant.name, role: "servant", title: `契约英灵 · ${servant.className}`,
      background: servant.background ?? servant.ability,
      voice: "以自身经历理解线索，优先与御主商量，谨慎下结论。",
      channel: "同行", present: true,
    },
    {
      id: "witness", name: plan ? cityWitnesses[scenario.city] ?? "值守人" : "值守人",
      role: "witness", title: "夜间值守",
      background: "平日记巡查交接时间，只相信自己看到或写下的事，希望附近人平安离开。",
      voice: "说话直截了当，从当前地点和自己能确认的交接记录说起，对盘问保持戒心。",
      channel: plan ? "在开局地点值守" : "在河边值守",
      present: plan ? state.locationId === plan.startLocationId : scenario.sources.some(({ id }) => id === "dockkeeper"),
    },
    {
      id: rival.id, name: rival.name, role: "rival", title: "参战御主",
      background: rival.background ?? rival.motive,
      voice: "措辞克制，谈及互助时要求明确的证据、承诺或期限。",
      motive: rival.motive,
      channel: state.contact === "offered" ? "赴约后可联络" : "可通过使魔传话",
      present: state.contact === "answered",
    },
    ...(patrol ? [{
      id: patrol.id, name: patrol.name, role: "contender" as const, title: "巡守阵营御主",
      background: patrol.background ?? "对结界节点的变化很敏感，会派使魔巡查。",
      voice: "说话简短，优先考虑结界和巡守，要求来者说明目的。",
      channel: "可通过此处巡守的使魔传话",
      present: state.patrolLocationId !== undefined && state.patrolLocationId === state.locationId,
    }] : []),
  ];
}

export function rapportAdjustment(state: SceneState, actorId: string): number {
  const rapport = state.rapport?.[actorId];
  return rapport === "trusted" ? 2 : rapport === "wary" ? -1 : 0;
}

export function witnessSourceId(scenario: Scenario): string {
  return scenario.cityPlan?.startLocationId ?? "dockkeeper";
}

export function availableRapport(scenario: Scenario, state: SceneState) {
  const witnessSource = witnessSourceId(scenario);
  return npcActors(scenario, state).filter(({ id, role, present }) => present && role !== "servant"
    && !state.rapport?.[id] && (role !== "rival" || (!state.pact && !state.rivalTruce))
    && (role !== "witness" || !state.triedSources.includes(witnessSource)));
}
