import { attributeNames, zhangHengBackground } from "./scenario.ts";
import type { Attribute, Scenario } from "./scenario.ts";

const skills = ["运动", "潜行", "观察", "交涉", "魔术", "历史知识", "地方知识", "神秘学知识"] as const;
const tags = [
  "研习典籍", "天象观测", "魔术传承", "街巷行旅", "地方勘察", "守护他人", "行军生涯", "斡旋交涉", "独自求索",
] as const;
type BackgroundTag = typeof tags[number];

const backgroundKeywords: Record<BackgroundTag, readonly string[]> = {
  研习典籍: ["典籍", "文献", "书院", "图书馆", "藏书", "整理档案"],
  天象观测: ["天象", "星象", "观星", "日月", "浑天"],
  魔术传承: ["魔术", "术式", "魔力", "法术", "家族秘传"],
  街巷行旅: ["行旅", "游历", "旅行", "街巷", "流浪"],
  地方勘察: ["勘察", "地形", "山川", "制图", "绘制地图"],
  守护他人: ["守护", "保护", "救助", "医护", "护送"],
  行军生涯: ["行军", "从军", "战场", "军旅", "营地"],
  斡旋交涉: ["交涉", "谈判", "使节", "调解", "斡旋"],
  独自求索: ["独自", "隐居", "独行", "追寻", "求索"],
};

export const characterOptions = {
  steps: [
    { id: "identity", label: "姓名与背景" },
    { id: "attributes", label: "属性" },
    { id: "skills", label: "受训技能" },
    { id: "tags", label: "背景标签" },
    { id: "confirm", label: "确认召唤" },
  ] as const,
  attributes: attributeNames,
  skills,
  tags,
  attributeBudget: 7,
  attributeMax: 3,
  skillCount: 4,
  tagMax: 3,
  nameMax: 24,
  backgroundMax: 500,
  rosterVersion: 1,
};

export interface CharacterCard {
  name: string;
  attributes: Record<Attribute, number>;
  trainedSkills: Array<typeof skills[number]>;
  background: string;
  tags: BackgroundTag[];
}

export interface CharacterSummon {
  card: CharacterCard;
  rosterVersion: number;
  servantId: string;
}

export class CharacterError extends Error {}

type ServantEntry = Scenario["servant"] & {
  id: string;
  background: string;
  tags: readonly BackgroundTag[];
  affinities: readonly Attribute[];
};

// 名册顺序是同分时的固定优先级。
const roster: readonly ServantEntry[] = [
  {
    id: "zhang-heng", name: "张衡", className: "Caster", ability: "以浑天仪观察异常魔力走向",
    background: zhangHengBackground,
    tags: ["研习典籍", "天象观测"], affinities: ["智力", "感知"], assistSkills: ["观察", "魔术"],
  },
  {
    id: "shen-kuo", name: "沈括", className: "Caster", ability: "以梦溪异录比对现场的异常痕迹",
    background: "把旅途中遇到的异象写成散记，常回到旧地点复核当初的判断。",
    tags: ["研习典籍", "魔术传承"], affinities: ["智力", "魔力回路"], assistSkills: ["观察", "历史知识"],
  },
  {
    id: "ban-chao", name: "班超", className: "Rider", ability: "用符节向异地阵营提出一次会面",
    background: "受召后仍随身带着符节，进入陌生城市时会先辨认可靠的传信人。",
    tags: ["行军生涯", "斡旋交涉"], affinities: ["魅力", "敏捷"], assistSkills: ["交涉"],
  },
  {
    id: "xu-xiake", name: "徐霞客", className: "Rider", ability: "在赶路时察觉地表与结界的错位",
    background: "习惯在步行途中绘下地势，遇到前后不符的记载会亲自重走一遍。",
    tags: ["街巷行旅", "地方勘察"], affinities: ["敏捷", "体质"], assistSkills: ["地方知识", "观察"],
  },
  {
    id: "qin-liangyu", name: "秦良玉", className: "Lancer", ability: "以白杆旗庇护与她同行的人",
    background: "先记下同行人的落脚处和退路，行动前会确认谁负责接应。",
    tags: ["守护他人", "行军生涯"], affinities: ["力量", "体质"], assistSkills: ["观察", "地方知识"],
  },
  {
    id: "li-qingzhao", name: "李清照", className: "Caster", ability: "将密语藏入一阕只有约定之人听懂的词",
    background: "习惯抄录途中听来的词句，愿意为守得住约定的人留一道口信。",
    tags: ["斡旋交涉", "独自求索"], affinities: ["智力", "魅力"], assistSkills: ["交涉", "历史知识"],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readText(value: unknown, max: number, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max) throw new CharacterError(`请填写 1–${max} 字的${label}。`);
  return text;
}

export function readBackground(value: unknown): string {
  return readText(value, characterOptions.backgroundMax, "背景");
}

export function suggestBackgroundTags(background: string): BackgroundTag[] {
  const text = background.normalize("NFKC");
  return tags.filter((tag) => backgroundKeywords[tag].some((word) => text.includes(word)))
    .slice(0, characterOptions.tagMax);
}

function selectLabels<Label extends string>(
  value: unknown, choices: readonly Label[], minimum: number, maximum: number, message: string,
): Label[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum
    || new Set(value).size !== value.length || value.some((item) => !choices.includes(item))) {
    throw new CharacterError(message);
  }
  return choices.filter((choice) => value.includes(choice));
}

function readIdentity(value: Record<string, unknown>) {
  return { name: readText(value.name, characterOptions.nameMax, "御主姓名"), background: readBackground(value.background) };
}

function readAttributes(input: unknown): CharacterCard["attributes"] {
  const { attributeBudget, attributeMax } = characterOptions;
  if (!isRecord(input)) throw new CharacterError("请为七项属性分配点数。");
  if (Object.keys(input).length !== attributeNames.length) throw new CharacterError("请为七项属性分配点数。");
  const scores = attributeNames.map((attribute) => {
    const score = input[attribute];
    if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > attributeMax) {
      throw new CharacterError(`${attribute}需要填写 0–${attributeMax} 的整数。`);
    }
    return [attribute, score] as const;
  });
  if (scores.reduce((total, [, score]) => total + score, 0) !== attributeBudget) {
    throw new CharacterError(`七项属性共需分配 ${attributeBudget} 点。`);
  }
  return Object.fromEntries(scores) as CharacterCard["attributes"];
}

function readSkills(value: unknown) {
  const { skillCount } = characterOptions;
  return selectLabels(value, skills, skillCount, skillCount, `请选择 ${skillCount} 项受训技能。`);
}

function readTags(value: unknown) {
  const { tagMax } = characterOptions;
  return selectLabels(value, tags, 0, tagMax, `请确认至多 ${tagMax} 个背景标签。`);
}

export function validateCharacterStep(step: unknown, value: unknown): void {
  if (!isRecord(value)) throw new CharacterError("请填写本步骤的御主资料。");
  switch (step) {
    case "identity": readIdentity(value); return;
    case "attributes": readAttributes(value.attributes); return;
    case "skills": readSkills(value.trainedSkills); return;
    case "tags": readTags(value.tags); return;
    case "confirm": confirmCharacter(value); return;
    default: throw new CharacterError("找不到这一步建卡流程。");
  }
}

export function confirmCharacter(value: unknown): CharacterCard {
  if (!isRecord(value)) throw new CharacterError("请填写完整的御主卡。");
  return {
    ...readIdentity(value), attributes: readAttributes(value.attributes),
    trainedSkills: readSkills(value.trainedSkills), tags: readTags(value.tags),
  };
}

export function summon(card: CharacterCard): { servant: Scenario["servant"]; character: CharacterSummon } {
  const candidates = roster.map((servant) => ({
    servant,
    matches: servant.tags.filter((tag) => card.tags.includes(tag)).length,
    affinity: servant.affinities.reduce((total, attribute) => total + card.attributes[attribute], 0),
  }));
  const best = candidates.reduce((winner, entry) => {
    if (entry.matches > winner.matches) return entry;
    if (entry.matches === winner.matches && entry.affinity > winner.affinity) return entry;
    return winner;
  });
  const { id: servantId, name, className, ability, background, assistSkills } = best.servant;
  return {
    servant: { name, className, ability, background, assistSkills },
    character: { card, servantId, rosterVersion: characterOptions.rosterVersion },
  };
}

export function buildCharacter(input: unknown) {
  return summon(confirmCharacter(input));
}
