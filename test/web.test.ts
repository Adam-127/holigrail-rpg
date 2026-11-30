import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import { ModelError, deepSeekModel } from "../src/model.ts";
import type { ModelRequest } from "../src/model.ts";

const origin = "http://127.0.0.1:4317";

function request(path: string, body?: object) {
  return new Request(origin + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
}

test("文字网页的 DM 提议经校验，低骰叙述只接收已公开信息", async () => {
  using game = openGame(":memory:", () => 5);
  const received: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) {
      received.push(input);
      const output = input.task === "player-action"
        ? { choice: "investigate:library-register", check: { ability: "感知", skill: "观察", difficulty: 13 } }
        : { tone: "quiet", beats: [0] };
      return { output, tokens: 28 };
    },
  });
  const created = await app(request("/api/games", {}));
  assert.equal(created.status, 201);
  const { id } = await created.json() as { id: string };
  const response = await app(request(`/api/games/${id}/prepare`, { text: "在阅览室找记录" }));
  assert.equal(response.status, 200);
  const { id: actionId, check } = await response.json() as { id: string; check: { skill: string; difficulty: number } };
  assert.equal(check.skill, "观察");
  assert.equal(check.difficulty, 13);
  const resolved = await app(request(`/api/games/${id}/resolve`, { actionId }));
  assert.equal(resolved.status, 200);
  const story = await app(request(`/api/games/${id}/narrate`, { actionId }));
  assert.equal(story.status, 200);
  assert.equal((await story.json() as { narrative: string }).narrative, "河风掠过。\n你查过借阅簿，没能确认有用的情报。");
  assert.deepEqual(received.map(({ task }) => task), ["player-action", "narration"]);
  assert.doesNotMatch(JSON.stringify(received), /横纹|铜扣/);
  assert.equal(game.getGame(id).turn, 1);
});

test("NPC 只凭自己的情报选择行动，叙述失败后可沿用原结算", async () => {
  using game = openGame(":memory:", () => 15);
  const received: ModelRequest[] = [];
  let narrationAttempts = 0;
  const app = createApp(game, {
    async complete(input) {
      received.push(input);
      if (input.task === "rival-action") return { output: { choice: "pressure" }, tokens: 20 };
      narrationAttempts += 1;
      if (narrationAttempts === 1) throw new ModelError("模拟叙述超时");
      return { output: { tone: "tense", beats: [0, 1] }, tokens: 10 };
    },
  });
  const { id } = game.startDemo();
  const first = game.prepareAction(id, { kind: "investigate", sourceId: "library-register" });
  game.resolveAction(id, first.id);
  const wait = game.prepareAction(id, { kind: "wait" });
  const path = `/api/games/${id}`;
  const resolutions = await Promise.all([
    app(request(path + "/resolve", { actionId: wait.id })),
    app(request(path + "/resolve", { actionId: wait.id })),
  ]);
  assert(resolutions.every(({ status }) => status === 200));
  assert.match(game.getGame(id).history.at(-1)?.events[0]?.narrative ?? "", /使魔/);
  assert.equal(received[0]?.task, "rival-action");
  assert.doesNotMatch(JSON.stringify(received[0]), /铜扣|横纹/);
  assert.match(JSON.stringify(received[0]), /合作的御主/);

  assert.equal((await app(request(path + "/narrate", { actionId: wait.id }))).status, 502);
  assert.equal((await app(request(path + "/resolve", { actionId: wait.id }))).status, 200);
  assert.equal(game.getGame(id).turn, 2);
  assert.equal(game.getGame(id).history.length, 3);
  assert.equal((await app(request(path + "/narrate", { actionId: wait.id }))).status, 200);
  assert.equal(received.filter(({ task }) => task === "rival-action").length, 1);
  assert.equal(game.getGame(id).metrics.modelCalls, 3);
});

test("DeepSeek 适配器使用指定模型和 JSON 输出，读取响应与 token 用量", async () => {
  const model = deepSeekModel("local-test-key", "test-model", async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(init?.body as string);
    assert.equal(body.model, "test-model");
    assert.deepEqual(body.response_format, { type: "json_object" });
    return Response.json({
      choices: [{ message: { content: "{\"choice\":\"wait\"}" } }],
      usage: { total_tokens: 54 },
    });
  });
  assert.deepEqual(await model.complete({ task: "player-action", instructions: "返回 JSON。", context: {} }), {
    output: { choice: "wait" }, tokens: 54,
  });
});

test("模型无法擅改检定难度或用叙述声称未公开的调查结果", async () => {
  using game = openGame(":memory:", () => 5);
  const app = createApp(game, {
    async complete({ task }) {
      const output = task === "player-action"
        ? { choice: "investigate:library-register", check: { ability: "感知", skill: "观察", difficulty: 1 } }
        : { narrative: "调查成功，你找到了会面的信物。" };
      return { output, tokens: 0 };
    },
  });
  const { id } = game.startDemo();
  const path = `/api/games/${id}`;
  assert.equal((await app(request(path + "/prepare", { text: "查看借阅簿" }))).status, 422);
  assert.equal(game.getGame(id).turn, 0);
  assert.deepEqual(game.getGame(id).history, []);

  const prepared = game.prepareAction(id, { kind: "investigate", sourceId: "library-register" });
  game.resolveAction(id, prepared.id);
  assert.equal((await app(request(path + "/narrate", { actionId: prepared.id }))).status, 502);
  assert.equal(game.getGame(id).history[0]?.narration, undefined);
  assert.deepEqual(game.getGame(id).clues, []);
});
