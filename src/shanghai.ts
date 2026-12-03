import type { CityDefinition } from "./cities.ts";
import { shenQichiBackground } from "./scenario.ts";

const locations = [
  { id: "sihang", name: "四行仓库沿岸", skill: "历史知识", ability: "智力" },
  { id: "fujian", name: "福建路桥", skill: "观察", ability: "感知" },
  {
    id: "sichuan", name: "四川路桥", skill: "地方知识", ability: "智力",
    lead: "在四川路桥核对值守交接记录",
  },
  { id: "zhapu", name: "乍浦路桥", skill: "交涉", ability: "魅力" },
  { id: "waibaidu", name: "外白渡桥", skill: "魔术", ability: "魔力回路" },
] as const;

const routes: CityDefinition["routes"] = [
  { from: "sihang", to: "fujian", turns: 2 },
  { from: "fujian", to: "sichuan", turns: 1 },
  { from: "sichuan", to: "zhapu", turns: 1 },
  { from: "zhapu", to: "waibaidu", turns: 1 },
];

const openings = [
  {
    start: "sichuan",
    finale: "zhapu",
    rival: {
      id: "rival", name: "沈栖迟", trueName: "韩信", motive: "为自己召来的英灵争取一份行动约定",
      background: shenQichiBackground,
    },
    contender: {
      id: "contender", name: "顾见川", trueName: "郦道元", searchLocationId: "zhapu", goal: "guard",
      background: "曾参与沿岸旧建筑的勘查，进到陌生地段时会先画下出入口。",
    },
    rivalEvidence: ["sichuan", "zhapu"],
    contenderEvidence: ["sihang", "fujian"],
    token: "折成三折的蓝色纸签",
  },
  {
    start: "zhapu",
    finale: "waibaidu",
    rival: {
      id: "rival", name: "宋怀舟", trueName: "苏武", motive: "寻找能一起守住河岸并交换情报的御主",
      background: "曾在码头仓库值夜，见惯了交接失误，交代事情时总会约定回信。",
    },
    contender: {
      id: "contender", name: "夏见空", trueName: "甘英", searchLocationId: "fujian", goal: "survey",
      followLocationId: "sichuan", background: "成年后替人勘察河岸旧路，习惯记录每次折返的原因。",
    },
    rivalEvidence: ["zhapu", "waibaidu"],
    contenderEvidence: ["sihang", "fujian"],
    token: "画有两道波纹的旧信封",
  },
] satisfies CityDefinition["openings"];

export const shanghai = {
  id: "shanghai", name: "上海", area: "苏州河沿岸", locations, routes, openings,
  background: "苏州河沿岸原本各自运转的小结界在同一夜发出相同回响。两组御主已循声赶来，河岸居民只察觉到夜间异动。",
} satisfies CityDefinition;
