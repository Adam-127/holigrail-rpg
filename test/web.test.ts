import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("DM 续档时带上已结算的玩家描述，补叙旧行动时读取当时已知的内容", async (testContext) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-dm-"));
  testContext.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "game.sqlite");
  const received: ModelRequest[] = [];
  const model = {
    async complete(input: ModelRequest) {
      received.push(input);
      if (input.task === "rival-action") return { output: { choice: "invite" }, tokens: 0 };
      if (input.task === "narration") {
        const { events } = input.context as { events: { index: number }[] };
        return { output: { tone: "plain", beats: events.map(({ index }) => index) }, tokens: 0 };
      }
      const { text } = input.context as { text: string };
      const output = text.includes("未确认的白纸") ? { choice: "wait", check: null }
        : text.includes("阅览室") ? { choice: "investigate:library-register", check: { ability: "感知", skill: "观察", difficulty: 14 } }
        : { choice: "investigate:dockkeeper", check: { ability: "魅力", skill: "交涉", difficulty: 14 } };
      return { output, tokens: 0 };
    },
  };
  let path: string;
  let firstAction: string;
  {
    using game = openGame(database, () => 5);
    const app = createApp(game, model);
    path = `/api/games/${game.startDemo().id}`;
    assert.equal((await app(request(path + "/prepare", { text: "等等，未确认的白纸" }))).status, 200);
    const first = await app(request(path + "/prepare", { text: "在阅览室查看借阅簿，记号叫折月" }));
    assert.equal(first.status, 200);
    ({ id: firstAction } = await first.json() as { id: string });
    assert.equal((await app(request(path + "/resolve", { actionId: firstAction }))).status, 200);
  }
  using reopened = openGame(database, () => 20);
  const app = createApp(reopened, model);
  const second = await app(request(path + "/prepare", { text: "去河边问值守人，记号叫夜潮" }));
  assert.equal(second.status, 200);
  const continued = JSON.stringify(received.at(-1)?.context);
  assert.match(continued, /折月/);
  assert.match(continued, /没能确认有用的情报/);
  assert.doesNotMatch(continued, /未确认的白纸|横纹/);
  const { id: secondAction } = await second.json() as { id: string };
  const result = await app(request(path + "/resolve", { actionId: secondAction }));
  assert.equal(result.status, 200);
  const returned = await result.text();
  assert.match(returned, /横纹/);
  assert.doesNotMatch(returned, /折月|夜潮/);

  assert.equal((await app(request(path + "/narrate", { actionId: firstAction }))).status, 200);
  const delayed = received.at(-1)?.context;
  assert.equal((delayed as { turn: number }).turn, 1);
  assert.match(JSON.stringify(delayed), /折月/);
  assert.doesNotMatch(JSON.stringify(delayed), /夜潮|横纹|铜扣/);

  const replay = await app(request(path + "/replay", {}));
  const { id } = await replay.json() as { id: string };
  assert.equal((await app(request(`/api/games/${id}/prepare`, { text: "再去阅览室" }))).status, 200);
  assert.doesNotMatch(JSON.stringify(received.at(-1)?.context), /折月|夜潮|横纹/);
});

test("两位 NPC 在续档后各自凭亲历事件作出第二次决定", async (testContext) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-npc-"));
  testContext.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "game.sqlite");
  const received: ModelRequest[] = [];
  const model = {
    async complete(input: ModelRequest) {
      received.push(input);
      if (input.task === "player-action") {
        return { output: { choice: "investigate:sichuan", check: { ability: "智力", skill: "地方知识", difficulty: 14 } }, tokens: 0 };
      }
      const { name, history } = input.context as { name: string; history?: unknown[] };
      const memory = JSON.stringify(history ?? []);
      const choice = name === "沈栖迟" ? (/准时赴约/.test(memory) ? "pressure" : "invite")
        : (/contender-patrol/.test(memory) ? "secure" : "observe");
      return { output: { choice }, tokens: 0 };
    },
  };
  let path: string;
  async function act(app: ReturnType<typeof createApp>, intent: object) {
    const prepared = await app(request(path + "/prepare", intent));
    assert.equal(prepared.status, 200);
    const { id: actionId } = await prepared.json() as { id: string };
    const settled = await app(request(path + "/resolve", { actionId }));
    assert.equal(settled.status, 200);
    return await settled.text();
  }
  {
    using game = openGame(database, () => 20);
    path = `/api/games/${game.startCity("suhe-east").id}`;
    const app = createApp(game, model);
    assert.match(await act(app, { text: "在四川路桥查访，把这一站叫青灯刻度" }), /韩信/);
    await act(app, { choice: "wait" });
    await act(app, { choice: "respond" });
  }
  using reopened = openGame(database, () => 1);
  const aftermath = await act(createApp(reopened, model), { choice: "negotiate:command-seal" });
  const npcCalls = received.filter(({ task }) => task === "rival-action");
  assert.equal(npcCalls.length, 4);
  const [rival, contender] = npcCalls.slice(2).map(({ context }) => JSON.stringify(context));
  assert(rival && contender);
  assert.match(rival, /韩信/);
  assert.match(rival, /准时赴约/);
  assert.doesNotMatch(rival, /郦道元|顾见川|蓝色纸签|青灯刻度/);
  assert.match(contender, /郦道元/);
  assert.match(contender, /调查情境修正减 1 点/);
  assert.doesNotMatch(contender, /韩信|沈栖迟|准时赴约|蓝色纸签|青灯刻度/);
  assert.match(aftermath, /offer-refused/);
  assert.match(aftermath, /让使魔转达/);
  assert.match(aftermath, /调查情境修正减 3 点/);
  assert.doesNotMatch(aftermath, /郦道元|青灯刻度/);
});

test("DM 判定、续档和旧行动叙述共用开局前缀，已公开的关系变化留在请求末尾", async (testContext) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-dm-prompt-"));
  testContext.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "game.sqlite");
  const received: ModelRequest[] = [];
  const model = {
    async complete(input: ModelRequest) {
      received.push(input);
      if (input.task === "narration") return { output: { tone: "plain", beats: [0] }, tokens: 0 };
      if (input.task === "rival-action") return { output: { choice: "invite" }, tokens: 0 };
      return { output: { choice: "wait", check: null }, tokens: 0 };
    },
  };
  let path: string;
  let firstAction: string;
  let publicDossier: object;
  {
    using game = openGame(database, () => 20);
    const app = createApp(game, model);
    const start = await app(request("/api/games", { mode: "campaign", seed: "grail-03", character: {
      name: "陆行舟", background: "曾在档案馆修补潮汐图。", tags: ["研习典籍"],
      attributes: { 力量: 0, 敏捷: 1, 体质: 0, 智力: 2, 魅力: 1, 感知: 2, 魔力回路: 1 },
      trainedSkills: ["观察", "交涉", "地方知识", "历史知识"],
    } }));
    assert.equal(start.status, 201);
    const { id, dossier } = await start.json() as { id: string; dossier: object };
    publicDossier = dossier;
    path = `/api/games/${id}`;
    const prepared = await app(request(path + "/prepare", { text: "沿河等一个时段" }));
    assert.equal(prepared.status, 200);
    ({ id: firstAction } = await prepared.json() as { id: string });
    assert.equal((await app(request(path + "/resolve", { actionId: firstAction }))).status, 200);
    for (const choice of ["investigate:sichuan", "respond", "negotiate:evidence"]) {
      const preview = await app(request(path + "/prepare", { choice }));
      assert.equal(preview.status, 200);
      const { id: actionId } = await preview.json() as { id: string };
      assert.equal((await app(request(path + "/resolve", { actionId }))).status, 200);
    }
  }
  using reopened = openGame(database, () => 20);
  const app = createApp(reopened, model);
  assert.equal((await app(request(path + "/prepare", { text: "再等一个时段" }))).status, 200);
  assert.equal((await app(request(path + "/narrate", { actionId: firstAction }))).status, 200);

  const [initial, resumed, historical] = received.filter(({ task }) => task !== "rival-action");
  assert(initial && resumed && historical);
  const { dossier } = initial.context as { dossier: { cast: { id: string; background: string | null }[] } };
  assert.equal(Object.keys(initial.context)[0], "dossier");
  const fixedInput = JSON.stringify(dossier);
  assert.deepEqual(JSON.parse(fixedInput), publicDossier);
  assert.match(fixedInput, /苏州河/);
  assert.match(fixedInput, /修补潮汐图/);
  assert.match(dossier.cast.find(({ id }) => id === "rival")?.background ?? "", /修复受潮账册/);
  assert.match(dossier.cast.find(({ id }) => id === "contender")?.background ?? "", /旧建筑的勘查/);
  assert.match(fixedInput, /召唤契约/);
  assert.doesNotMatch(fixedInput, /沈栖迟|顾见川|韩信|郦道元|蓝色纸签|行动约定|再等一个时段|pact-agreed/);
  for (const call of [initial, resumed, historical]) {
    assert.equal(call.instructions, initial.instructions);
    assert(JSON.stringify(call.context).startsWith(`{"dossier":${fixedInput},`));
  }
  assert.doesNotMatch(initial.instructions, /修补潮汐图/);
  assert.equal((resumed.context as { pact?: { status: string } }).pact?.status, "active");
  assert.match(JSON.stringify(resumed.context), /沈栖迟/);
  assert.match(JSON.stringify(resumed.context), /pact-agreed/);
  assert.doesNotMatch(JSON.stringify(historical.context), /pact-agreed|沈栖迟|顾见川|韩信|郦道元/);
});
