import type { SceneState } from "./rules.ts";
import type { Scenario } from "./scenario.ts";

const approaches = {
  ritual: { title: "独自夺杯 · 破解术式", attribute: "魔力回路", skill: "魔术", difficulty: 15 },
  rush: { title: "独自夺杯 · 抢先破阵", attribute: "敏捷", skill: "运动", difficulty: 15 },
  seal: { title: "独自夺杯 · 使用令咒", attribute: "魔力回路", skill: "魔术", difficulty: 15 },
  allied: { title: "与盟友共同夺杯", attribute: "魅力", skill: "交涉", difficulty: 12 },
} as const;
export type GrailApproach = keyof typeof approaches;

function hasFinaleEvidence(state: SceneState, evidenceIds: readonly string[]): boolean {
  return evidenceIds.some((id) => state.clueIds.includes(id));
}

export function campaignView(scenario: Scenario, state: SceneState) {
  const city = scenario.cityPlan;
  const finale = city?.finale;
  if (!city || !finale) return null;
  const phase = state.turn >= finale.opensAt ? "finale" : "investigation";
  const informed = hasFinaleEvidence(state, finale.evidenceIds);
  const site = city.locations.find(({ id }) => id === finale.siteId);
  if (!site) throw new Error("圣杯显现地点未配置。");
  return {
    phase,
    opensAt: finale.opensAt,
    closesAt: finale.closesAt,
    site: phase === "finale" || informed ? site : null,
  } as const;
}

export function contestPlan(scenario: Scenario, state: SceneState, approach: GrailApproach) {
  const finale = scenario.cityPlan?.finale;
  if (!finale || state.turn < finale.opensAt || state.turn >= finale.closesAt || state.locationId !== finale.siteId) return null;
  if (!Object.hasOwn(approaches, approach)) return null;
  if (approach === "allied" && state.pact?.status !== "kept") return null;
  if (approach === "seal" && state.commandSeals < 1) return null;

  const informed = hasFinaleEvidence(state, finale.evidenceIds);
  const interference = state.patrolLocationId === finale.siteId ? 1 : 0;
  const truce = state.rivalTruce ? 1 : 0;
  const seal = approach === "seal" ? 2 : 0;
  const notes = ["争夺消耗 1 个时段。检定失败会失去圣杯。你已占据阵眼，情境修正加 1。"];
  if (informed) notes.push("已掌握关键情报，情境修正加 2。");
  if (interference) notes.push("对手在阵眼巡守，情境修正减 1。");
  if (truce) notes.push("停战约定减少围堵，情境修正加 1。");
  if (seal) notes.push("结算会消耗一道令咒，情境修正加 2。");
  return {
    ...approaches[approach], risk: notes.join(""),
    circumstance: 1 + (informed ? 2 : 0) + seal + truce - interference,
  };
}

export function contestOptions(scenario: Scenario, state: SceneState): GrailApproach[] {
  return (Object.keys(approaches) as GrailApproach[]).filter((approach) => contestPlan(scenario, state, approach) !== null);
}
