import { createHash, randomBytes } from "node:crypto";
import { hangzhou } from "./hangzhou.ts";
import { nanjing } from "./nanjing.ts";
import { RuleError } from "./rules.ts";
import type { Attribute, CityLocation, CityPlan, Clue, InvestigationSource, Scenario } from "./scenario.ts";
import { shanghai } from "./shanghai.ts";

export interface CityDefinition {
  id: string;
  name: string;
  area: string;
  background: string;
  locations: readonly (CityLocation & { ability: Attribute; skill: string; lead?: string; finding?: string })[];
  routes: CityPlan["routes"];
  openings: readonly {
    start: string;
    finale: string;
    rival: Scenario["rival"] & { trueName: string; background: string };
    contender: CityPlan["contender"] & { background: string };
    rivalEvidence: readonly string[];
    contenderEvidence: readonly string[];
    token: string;
  }[];
}

const cities: readonly CityDefinition[] = [shanghai, nanjing, hangzhou];
export const campaignCities = cities.map(({ id, name }) => ({ id, name }));
const rivalClue = "rival-identity";
const contenderClue = "contender-identity";
const ambientClue = "bounded-ground";

function readSeed(value: unknown): string {
  if (value === undefined || (typeof value === "string" && !value.trim())) return randomBytes(8).toString("hex");
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(value.trim())) {
    throw new RuleError("invalid-action", "种子需使用 1–32 个字母、数字、连字符或下划线。");
  }
  return value.trim();
}

export function cityOpening(base: Scenario, seedInput: unknown, selection: unknown): Scenario {
  const seed = readSeed(seedInput);
  const digits = createHash("sha256").update(seed).digest();
  const city = selection === "random" ? cities[digits.readUInt8(1) % cities.length] : cities.find(({ id }) => id === selection);
  if (!city) throw new RuleError("invalid-action", "请选择现有城市或随机抽取。");
  const { start, finale, rival, contender, rivalEvidence, contenderEvidence, token } = city.openings[digits.readUInt8(0) % city.openings.length]!;
  const sites = city.locations.map(({ id, name }) => ({ id, name }));
  const startName = sites.find(({ id }) => id === start)?.name;
  const finaleName = sites.find(({ id }) => id === finale)?.name;
  if (!startName || !finaleName) throw new Error("开局或阵眼地点未配置。");

  const clues: Clue[] = [
    {
      id: rivalClue,
      title: "先到的御主与赴约信号",
      detail: `你认出了留下的讯号。${rival.name}召来的英灵是${rival.trueName}，用一枚${token}作为赴约信号。其踪迹汇向${finaleName}。`,
    },
    {
      id: contenderClue,
      title: "巡守者的英灵真名",
      detail: `${contender.name}召来的英灵是${contender.trueName}，曾在${finaleName}感应到阵眼。`,
    },
    {
      id: ambientClue,
      title: "结界的异常回响",
      detail: `${city.area}几处旧建筑残留了相同的魔力回响，附近的人已经注意到夜间有异动。`,
    },
  ];
  const sources: InvestigationSource[] = city.locations.map(({ id, name, ability, skill, lead, finding }) => ({
    id, locationId: id,
    label: lead ?? `在${name}调查（${skill}）`,
    risk: "调查需一个时段，低骰可能错过这里的情报。",
    missed: `这次在${name}的查访没能确认有用的情报。`,
    clueId: rivalEvidence.includes(id) ? rivalClue : contenderEvidence.includes(id) ? contenderClue : ambientClue,
    attribute: ability, skill, difficulty: 14, circumstance: 0, finding,
  }));
  return {
    ...base,
    city: city.name,
    scene: startName,
    background: city.background,
    opening: `${city.area}的一阵魔力回响将你引到${startName}。另外两位御主也在附近寻找圣杯。你可以就地查访，或换一个地点打听消息。`,
    rival,
    cityPlan: {
      seed, area: city.area, startLocationId: start, locations: sites, routes: city.routes, contender,
      npcAgendas: [
        { id: "watch-exchange", kind: "exchange", label: "值守交接", locationId: start, startsAt: 1, participants: ["servant", "witness"] },
        { id: "ward-dispute", kind: "dispute", label: "结界节点争执", locationId: contender.searchLocationId, startsAt: 3, participants: [rival.id, contender.id] },
      ],
      finale: { siteId: finale, opensAt: 6, closesAt: 8, evidenceIds: [rivalClue, contenderClue] },
    },
    pact: {
      evidenceId: rivalClue,
      signal: token,
      playerPromise: "护送传信人离开争夺区域",
      rivalPromise: "撤回侦察使魔并停止跟踪传信人",
      sharedGoal: "共同封存圣杯",
    },
    clues, sources,
  };
}
