import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import type { ActionResult, GameView } from "../src/game.ts";
import type { ActionPreview } from "../src/rules.ts";

function request(path: string, body?: object) {
  return new Request("http://127.0.0.1:4317" + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
}

const profile = {
  name: "林澄",
  attributes: { 力量: 0, 敏捷: 0, 体质: 0, 智力: 3, 魅力: 0, 感知: 3, 魔力回路: 1 },
  trainedSkills: ["观察", "地方知识", "历史知识", "魔术"],
  background: "替老师整理失散的典籍，也习惯在河边观察星象。",
  tags: ["研习典籍"],
};

test("建卡向导按步骤校验，预览与确认召唤共用同一份角色卡规则", async () => {
  using game = openGame(":memory:");
  const app = createApp(game);
  const settings = await app(request("/api/characters/options"));
  const options = await settings.json() as { steps: { id: string }[] };
  assert.deepEqual(options.steps.map(({ id }) => id), ["identity", "attributes", "skills", "tags", "confirm"]);
  const inputs = [
    ["identity", { name: "林澄", background: profile.background }, { name: "", background: profile.background }],
    ["attributes", { attributes: profile.attributes }, { attributes: { ...profile.attributes, 感知: 2 } }],
    ["skills", { trainedSkills: profile.trainedSkills }, { trainedSkills: ["观察"] }],
    ["tags", { tags: profile.tags }, { tags: ["自创标签"] }],
  ] as const;
  for (const [step, card, invalid] of inputs) {
    assert.equal((await app(request("/api/characters/validate", { step, card }))).status, 200);
    assert.equal((await app(request("/api/characters/validate", { step, card: invalid }))).status, 422);
  }
  const previewed = await app(request("/api/characters/preview", { card: { ...profile, name: " 林澄 " } }));
  assert.equal(previewed.status, 200);
  const preview = await previewed.json() as Pick<GameView, "character" | "servant">;
  assert.equal(preview.character?.card.name, "林澄");
  assert.deepEqual(game.listGames(), []);
  const created = await app(request("/api/games", { character: preview.character?.card }));
  assert.equal(created.status, 201);
  const view = await created.json() as GameView;
  assert.deepEqual(view.character, preview.character);
  assert.deepEqual(view.servant, preview.servant);
});

test("确认御主卡后召唤历史英灵，新御主的训练进入检定并可随存档恢复", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-character-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "game.sqlite");
  let gameId: string;
  {
    using game = openGame(path, () => 10);
    const app = createApp(game);
    const started = await app(request("/api/games", { character: profile }));
    assert.equal(started.status, 201);
    const view = await started.json() as GameView;
    gameId = view.id;
    assert.equal(view.player.name, "林澄");
    assert.equal(view.servant.name, "张衡");
    assert.equal(view.servant.className, "Caster");
    assert.match(view.servant.ability, /浑天仪/);
    assert.match(view.opening, /林澄.*张衡/);

    const prepared = await app(request(`/api/games/${gameId}/prepare`, { choice: "investigate:library-register" }));
    assert.equal(prepared.status, 200);
    const preview = await prepared.json() as ActionPreview;
    assert.equal(preview.check?.attribute, 3);
    assert.equal(preview.check?.training, 2);
    const resolved = await app(request(`/api/games/${gameId}/resolve`, { actionId: preview.id }));
    assert.equal(resolved.status, 200);
    const outcome = await resolved.json() as ActionResult;
    assert.equal(outcome.check?.total, 14);
    assert.equal(outcome.check?.success, true);
  }
  using reopened = openGame(path, () => 1);
  const view = reopened.getGame(gameId);
  assert.equal(view.player.name, "林澄");
  assert.equal(view.servant.name, "张衡");
  assert.deepEqual(view.character?.card.tags, ["研习典籍"]);
  assert.equal(view.character?.rosterVersion, 1);
});

test("背景优先筛选候选，同标签以属性排序，平局和空标签均可重现", async () => {
  using game = openGame(":memory:");
  const app = createApp(game);
  const create = async (character = profile) => {
    const result = await app(request("/api/games", { character }));
    assert.equal(result.status, 201);
    return await result.json() as GameView;
  };
  const tie = { ...profile, attributes: { ...profile.attributes, 感知: 2, 魔力回路: 2 } };
  const first = await create(tie);
  assert.equal(first.servant.name, "张衡");
  assert.deepEqual((await create(tie)).servant, first.servant);
  const arcane = { ...profile, attributes: { ...profile.attributes, 感知: 1, 魔力回路: 3 } };
  assert.equal((await create(arcane)).servant.name, "沈括");
  assert.equal((await create({ ...arcane, tags: ["天象观测"] })).servant.name, "张衡");
  const noTags = {
    ...profile, tags: [],
    attributes: { 力量: 1, 敏捷: 3, 体质: 3, 智力: 0, 魅力: 0, 感知: 0, 魔力回路: 0 },
  };
  assert.equal((await create(noTags)).servant.name, "徐霞客");
});

test("建卡拒绝非法点数、重复受训和未识别的标签", async () => {
  using game = openGame(":memory:");
  const app = createApp(game);
  for (const invalid of [
    { ...profile, attributes: { ...profile.attributes, 感知: 4 } },
    { ...profile, attributes: { ...profile.attributes, 感知: 2 } },
    { ...profile, trainedSkills: ["观察", "观察", "地方知识", "魔术"] },
    { ...profile, tags: ["来自模型的未识别标签"] },
  ]) {
    assert.equal((await app(request("/api/games", { character: invalid }))).status, 422);
  }
});

test("模型只建议背景标签，玩家可以换成另一标签后再确认召唤", async () => {
  using game = openGame(":memory:");
  const app = createApp(game, {
    async complete(input) {
      assert.equal(input.task, "background-tags");
      assert.equal((input.context as { background: string }).background, profile.background);
      assert.doesNotMatch(JSON.stringify(input.context), /林澄|真名|铜扣/);
      return { output: { tags: ["研习典籍", "天象观测"] }, tokens: 22 };
    },
  });
  const response = await app(request("/api/characters/suggest-tags", { background: profile.background }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tags: ["研习典籍", "天象观测"], source: "model" });
  const changed = await app(request("/api/games", { character: { ...profile, tags: ["街巷行旅"] } }));
  assert.equal((await changed.json() as GameView).servant.name, "徐霞客");
});

test("本地建议标签可以离线使用，模型返回未知标签时仍有候选", async () => {
  using game = openGame(":memory:");
  for (const app of [
    createApp(game),
    createApp(game, { async complete() { return { output: { tags: ["不存在"] }, tokens: 0 }; } }),
  ]) {
    const suggested = await app(request("/api/characters/suggest-tags", { background: profile.background }));
    assert.equal(suggested.status, 200);
    assert.deepEqual(await suggested.json(), { tags: ["研习典籍", "天象观测"], source: "local" });
  }
});

test("在适用调查中可用一次英灵协助，结算和重试沿用同一结果", async () => {
  using game = openGame(":memory:", () => 8);
  const app = createApp(game);
  const response = await app(request("/api/games", { character: profile }));
  const { id } = await response.json() as GameView;
  const path = `/api/games/${id}`;
  const prepared = await app(request(path + "/prepare", { choice: "investigate:library-register:assisted" }));
  assert.equal(prepared.status, 200);
  const preview = await prepared.json() as ActionPreview;
  assert.equal(preview.check?.circumstance, 1);
  const resolved = await app(request(path + "/resolve", { actionId: preview.id }));
  const result = await resolved.json() as ActionResult;
  assert.equal(result.check?.total, 14);
  assert(result.events.some(({ kind }) => kind === "servant-assisted"));
  assert.equal(result.game.servantAssistAvailable, false);
  const duplicate = await app(request(path + "/resolve", { actionId: preview.id }));
  assert.deepEqual(await duplicate.json(), result);
});
