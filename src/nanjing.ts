import type { CityDefinition } from "./cities.ts";

export const nanjing = {
  id: "nanjing", name: "南京", area: "秦淮城南",
  background: "秦淮城南入夜后，沿河灯影开始与旧城墙上的结界同步变化。几位御主混在逛灯市的人群里寻找异动来源。",
  locations: [
    { id: "zhonghua", name: "中华门瓮城", skill: "历史知识", ability: "智力", lead: "比对中华门瓮城边的旧刻痕", finding: "你比出了刻痕的重叠顺序。" },
    { id: "laomendong", name: "老门东", skill: "地方知识", ability: "智力", lead: "找老门东的巡巷人辨认脚印", finding: "巡巷人指出了另一条折返的路线。" },
    { id: "fuzi", name: "夫子庙", skill: "交涉", ability: "魅力", lead: "向夫子庙的灯摊打听来客", finding: "灯摊主人说出有人换过灯面的图样。" },
    { id: "bailuzhou", name: "白鹭洲公园", skill: "观察", ability: "感知", lead: "对照白鹭洲公园的灯影和纸签", finding: "你发现两种记号只在灯影交错时重合。" },
    { id: "dongshuiguan", name: "东水关遗址", skill: "魔术", ability: "魔力回路", lead: "追查东水关遗址的魔力残痕", finding: "反向追溯魔力残痕后，你辨出了留下痕迹的人。" },
  ],
  routes: [
    { from: "zhonghua", to: "laomendong", turns: 1 },
    { from: "laomendong", to: "fuzi", turns: 1 },
    { from: "fuzi", to: "bailuzhou", turns: 1 },
    { from: "bailuzhou", to: "dongshuiguan", turns: 1 },
    { from: "laomendong", to: "bailuzhou", turns: 2 },
  ],
  openings: [
    {
      start: "fuzi", finale: "bailuzhou",
      rival: {
        id: "rival", name: "温持舟", trueName: "张良", motive: "用灯市交换的情报换来一次共同封存圣杯的机会",
        background: "年少时帮家人照看灯摊，后来常替城南熟人调解纷争。",
      },
      contender: {
        id: "contender", name: "杜映", trueName: "祖冲之", searchLocationId: "bailuzhou", goal: "guard",
        background: "曾随老师记录旧城墙的修缮情况，习惯先给现场留出观察范围。",
      },
      rivalEvidence: ["fuzi", "bailuzhou"], contenderEvidence: ["laomendong", "dongshuiguan"], token: "画着回字灯纹的纸签",
    },
    {
      start: "laomendong", finale: "fuzi",
      rival: {
        id: "rival", name: "陶映书", trueName: "张骞", motive: "保持传信人畅通，好让自己的英灵与别的御主交换条件",
        background: "过去替商户往返传递账信，见过口信失真，重要约定总会请收信人确认。",
      },
      contender: {
        id: "contender", name: "唐引潮", trueName: "徐光启", searchLocationId: "dongshuiguan", goal: "survey", followLocationId: "bailuzhou",
        background: "原是城南一间工坊的记时员，遇到不规律的迹象会同时记录时刻与地点。",
      },
      rivalEvidence: ["laomendong", "fuzi"], contenderEvidence: ["bailuzhou", "dongshuiguan"], token: "刻着单行水纹的木牌",
    },
  ],
} satisfies CityDefinition;
