import type { NpcAgenda } from "./npc-scenes.ts";

export const attributeNames = ["力量", "敏捷", "体质", "智力", "魅力", "感知", "魔力回路"] as const;
export type Attribute = typeof attributeNames[number];

export interface Actor {
  id: string;
  name: string;
  attributes: Record<Attribute, number>;
  trainedSkills: string[];
}

export interface Clue {
  id: string;
  title: string;
  detail: string;
}

export interface InvestigationSource {
  id: string;
  label: string;
  risk: string;
  missed: string;
  clueId: string;
  attribute: Attribute;
  skill: string;
  difficulty: number;
  circumstance: number;
  locationId?: string;
  finding?: string;
}

export interface CityLocation {
  id: string;
  name: string;
}

export interface CityPlan {
  seed: string;
  area?: string;
  startLocationId: string;
  locations: readonly CityLocation[];
  routes: readonly { from: string; to: string; turns: number }[];
  npcAgendas?: readonly NpcAgenda[];
  finale?: { siteId: string; opensAt: number; closesAt: number; evidenceIds: readonly string[] };
  contender: {
    id: string;
    name: string;
    background?: string;
    trueName: string;
    searchLocationId: string;
  } & ({ goal: "guard" } | { goal: "survey"; followLocationId: string });
}

export interface Scenario {
  city: string;
  scene: string;
  opening: string;
  background?: string;
  playerBackground?: string;
  startingCommandSeals: number;
  player: Actor;
  servant: { name: string; className: string; ability: string; background?: string; assistSkills?: readonly string[] };
  rival: { id: string; name: string; motive: string; background?: string; trueName?: string };
  cityPlan?: CityPlan;
  pact: { evidenceId: string; playerPromise: string; rivalPromise: string; sharedGoal?: string; signal?: string };
  sources: InvestigationSource[];
  clues: Clue[];
}

export const zhangHengBackground = "受召后仍保有夜间观星的习惯，遇见结界异动会先记下发生的时刻。";
export const shenQichiBackground = "曾在河边的旧书铺修复受潮账册，习惯把双方的承诺写下来。";

export const demo: Scenario = {
  city: "上海",
  scene: "苏州河畔的旧阅览室",
  opening: "夜色里，御主周槐与术士张衡循着一次异常的借阅记录来到河畔。另一位御主也在寻找圣杯。",
  background: "苏州河边的旧阅览室近来出现反复改动的借阅记录。河岸结界随之异动，引来寻找圣杯的御主。",
  playerBackground: "周槐常替民间藏书人整理旧档，习惯把互不相干的记录放到一起比对。",
  startingCommandSeals: 3,
  player: {
    id: "player",
    name: "周槐",
    attributes: { 力量: 0, 敏捷: 1, 体质: 0, 智力: 1, 魅力: 1, 感知: 2, 魔力回路: 2 },
    trainedSkills: ["观察", "交涉", "历史知识", "魔术"],
  },
  servant: {
    name: "张衡", className: "Caster", ability: "以浑天仪观察异常魔力走向",
    background: zhangHengBackground,
    assistSkills: ["观察", "魔术"],
  },
  rival: {
    id: "rival", name: "沈栖迟", motive: "在圣杯显现前寻找可以合作的御主",
    background: shenQichiBackground,
  },
  pact: {
    evidenceId: "meeting-token",
    signal: "铜扣",
    playerPromise: "护送传信人安全离开河岸",
    rivalPromise: "撤回侦察使魔并停止跟踪传信人",
  },
  sources: [
    {
      id: "library-register",
      label: "查看阅览室的借阅簿",
      risk: "昏暗的灯光会干扰观察。调查需一个时段，低骰可能错过重要细节。",
      missed: "你查过借阅簿，没能确认有用的情报。",
      clueId: "meeting-token",
      attribute: "感知",
      skill: "观察",
      difficulty: 14,
      circumstance: -1,
    },
    {
      id: "dockkeeper",
      label: "向河边的值守人打听消息",
      risk: "询问需一个时段。对方很谨慎，低骰可能让你问不出细节。",
      missed: "值守人谈了几句河上的事，没有说出能证实的线索。",
      clueId: "meeting-token",
      attribute: "魅力",
      skill: "交涉",
      difficulty: 14,
      circumstance: 0,
    },
  ],
  clues: [
    {
      id: "meeting-token",
      title: "铜扣是会面的信物",
      detail: "会面的约定是一枚带横纹的铜扣。出示这个信物，就能证明你知道接头方式。",
    },
  ],
};
