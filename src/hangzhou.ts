import type { CityDefinition } from "./cities.ts";

export const hangzhou = {
  id: "hangzhou", name: "杭州", area: "西湖北岸",
  background: "西湖北岸的结界原先只在夜间留下零散回响，今夜数处同时出现水光异动。御主们沿着白堤一带追查圣杯的动静。",
  locations: [
    { id: "duanqiao", name: "断桥", skill: "观察", ability: "感知", lead: "辨认断桥上成对的标记", finding: "你辨出一对记号中有一个是后来加上的。" },
    { id: "baidi", name: "白堤中段", skill: "地方知识", ability: "智力", lead: "向白堤的巡路人核对来客时序", finding: "巡路人记下了一前一后两个来客的去向。" },
    { id: "pinghu", name: "平湖秋月", skill: "魔术", ability: "魔力回路", lead: "用术式分辨平湖秋月的湖面倒影", finding: "倒影在术式下显出拙朴的朱文记号。" },
    { id: "zhongshan", name: "中山公园", skill: "交涉", ability: "魅力", lead: "在中山公园向传信人求证", finding: "传信人从另一份拓印上找出同样的落款。" },
    { id: "xiling", name: "西泠印社", skill: "历史知识", ability: "智力", lead: "辨认西泠印社附近留下的虚构印文", finding: "你比照印文的笔势，读出了被颠倒的落款。" },
  ],
  routes: [
    { from: "duanqiao", to: "baidi", turns: 1 },
    { from: "baidi", to: "pinghu", turns: 1 },
    { from: "pinghu", to: "zhongshan", turns: 1 },
    { from: "zhongshan", to: "xiling", turns: 1 },
  ],
  openings: [
    {
      start: "pinghu", finale: "zhongshan",
      rival: {
        id: "rival", name: "钱问秋", trueName: "王羲之", motive: "让拓印所载的阵眼免于被独占，找同伴共同封存",
        background: "曾替人保管容易受潮的旧拓片，习惯给重要事物留下见证。",
      },
      contender: {
        id: "contender", name: "叶汀", trueName: "王安石", searchLocationId: "zhongshan", goal: "guard",
        background: "从前负责巡查湖边的老屋，遇到异动时喜欢先守住人来人往的路口。",
      },
      rivalEvidence: ["pinghu", "zhongshan"], contenderEvidence: ["duanqiao", "xiling"], token: "带朱文印记的空白拓片",
    },
    {
      start: "baidi", finale: "pinghu",
      rival: {
        id: "rival", name: "许观微", trueName: "宋应星", motive: "交换自己整理的回响次序，保护送来记录的人",
        background: "做过湖边工坊的学徒，常替忙碌的师傅记下工序和交接时间。",
      },
      contender: {
        id: "contender", name: "陶浦", trueName: "陆羽", searchLocationId: "zhongshan", goal: "survey", followLocationId: "pinghu",
        background: "曾负责清点渡口的篷船，遇到记录缺失会沿岸重新走查。",
      },
      rivalEvidence: ["baidi", "pinghu"], contenderEvidence: ["duanqiao", "zhongshan"], token: "以蓝墨写成的两字落款",
    },
  ],
} satisfies CityDefinition;
