import { createHash, randomBytes } from "node:crypto";
import { RuleError } from "./rules.ts";
import type { CityPlan, Clue, InvestigationSource, Scenario } from "./scenario.ts";

const locations = [
  { id: "sihang", name: "四行仓库沿岸", skill: "历史知识", ability: "智力" },
  { id: "fujian", name: "福建路桥", skill: "观察", ability: "感知" },
  { id: "sichuan", name: "四川路桥", skill: "地方知识", ability: "智力" },
  { id: "zhapu", name: "乍浦路桥", skill: "交涉", ability: "魅力" },
  { id: "waibaidu", name: "外白渡桥", skill: "魔术", ability: "魔力回路" },
] as const;

const routes: CityPlan["routes"] = [
  { from: "sihang", to: "fujian", turns: 2 },
  { from: "fujian", to: "sichuan", turns: 1 },
  { from: "sichuan", to: "zhapu", turns: 1 },
  { from: "zhapu", to: "waibaidu", turns: 1 },
];

const openings = [
  {
    start: "sichuan",
    rival: { id: "rival", name: "沈栖迟", trueName: "韩信", motive: "为自己召来的英灵争取一份行动约定" },
    contender: { id: "contender", name: "顾见川", trueName: "郦道元", searchLocationId: "zhapu", goal: "guard" },
    rivalEvidence: ["sichuan", "zhapu"],
    contenderEvidence: ["sihang", "fujian"],
    token: "折成三折的蓝色纸签",
  },
  {
    start: "zhapu",
    rival: { id: "rival", name: "宋怀舟", trueName: "苏武", motive: "寻找能一起守住河岸并交换情报的御主" },
    contender: {
      id: "contender", name: "夏见空", trueName: "甘英", searchLocationId: "fujian", goal: "survey",
      followLocationId: "sichuan",
    },
    rivalEvidence: ["zhapu", "waibaidu"],
    contenderEvidence: ["sihang", "fujian"],
    token: "画有两道波纹的旧信封",
  },
] satisfies readonly {
  start: string;
  rival: Scenario["rival"];
  contender: CityPlan["contender"];
  rivalEvidence: string[];
  contenderEvidence: string[];
  token: string;
}[];

function readSeed(value: unknown): string {
  if (value === undefined || (typeof value === "string" && !value.trim())) return randomBytes(8).toString("hex");
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(value.trim())) {
    throw new RuleError("invalid-action", "种子需使用 1–32 个字母、数字、连字符或下划线。");
  }
  return value.trim();
}

export function shanghaiOpening(base: Scenario, seedInput?: unknown): Scenario {
  const seed = readSeed(seedInput);
  const variant = createHash("sha256").update(seed).digest().readUInt8(0) % openings.length;
  const { start, rival, contender, rivalEvidence, contenderEvidence, token } = openings[variant]!;
  const sites = locations.map(({ id, name }) => ({ id, name }));
  const startName = sites.find(({ id }) => id === start)!.name;
  const clues: Clue[] = [
    {
      id: "rival-identity",
      title: "先到的御主与赴约信号",
      detail: `你认出了留下的讯号。${rival.name}召来的英灵是${rival.trueName}，用一枚${token}作为赴约信号。`,
    },
    {
      id: "contender-identity",
      title: "巡守者的英灵真名",
      detail: `渡口的痕迹指向一位英灵。${contender.name}召来的英灵是${contender.trueName}。`,
    },
    {
      id: "bounded-ground",
      title: "河岸结界漂移",
      detail: "城中多处残留了相同的魔力回响，往来者可以沿河追查回响的源头。",
    },
  ];
  const sources: InvestigationSource[] = locations.map(({ id, name, ability, skill }) => ({
    id,
    locationId: id,
    label: `在${name}调查（${skill}）`,
    risk: "调查需一个时段，低骰可能错过这里的情报。",
    missed: `你在${name}找了一圈，没能确认有用的情报。`,
    clueId: rivalEvidence.includes(id) ? "rival-identity" : contenderEvidence.includes(id) ? "contender-identity" : "bounded-ground",
    attribute: ability,
    skill,
    difficulty: 14,
    circumstance: 0,
  }));
  return {
    ...base,
    city: "上海",
    scene: startName,
    opening: `苏州河上一阵魔力回响将你引到${startName}。另外两位御主也在沿河寻找圣杯。你可以从这里查访，或顺河前往别处。`,
    rival,
    cityPlan: { seed, startLocationId: start, locations: sites, routes, contender },
    pact: { ...base.pact, evidenceId: "rival-identity" },
    clues,
    sources,
  };
}
