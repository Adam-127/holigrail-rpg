import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import { ModelError, deepSeekModel } from "../src/model.ts";
import type { ModelRequest } from "../src/model.ts";
import type { CheckProposal, ImprovisedCheck } from "../src/rules.ts";

const origin = "http://127.0.0.1:4317";

function request(path: string, body?: object) {
  return new Request(origin + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
}

function attempt(input: ModelRequest, choice: string, check: CheckProposal | ImprovisedCheck | null, extra: object = {}) {
  return { status: "ready", actions: [{
    choice, check, evidence: (input.context as { text: string }).text, constraints: [],
    execution: { intent: "attempt", conditions: [] }, ...extra,
  }] };
}

test("文字网页的 DM 提议经校验，低骰叙述只接收已公开信息", async () => {
  using game = openGame(":memory:", () => 5);
  const received: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) {
      received.push(input);
      const output = input.task === "player-action"
        ? attempt(input, "investigate:library-register", { ability: "感知", skill: "观察", difficulty: 14 })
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
  assert.equal(check.difficulty, 14);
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
    async complete(input) {
      const output = input.task === "player-action"
        ? attempt(input, "investigate:library-register", { ability: "感知", skill: "观察", difficulty: 1 })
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
      const output = text.includes("未确认的白纸") ? attempt(input, "wait", null)
        : text.includes("阅览室") ? attempt(input, "investigate:library-register", { ability: "感知", skill: "观察", difficulty: 14 })
        : attempt(input, "investigate:dockkeeper", { ability: "魅力", skill: "交涉", difficulty: 14 });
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
        return { output: attempt(input, "investigate:sichuan", { ability: "智力", skill: "地方知识", difficulty: 14 }), tokens: 0 };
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
      return { output: attempt(input, "wait", null), tokens: 0 };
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

test("同一存档只生成并保存一次开场，模型只收到起始场景已公开的资料", async () => {
  using game = openGame(":memory:");
  const received: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) {
      received.push(input);
      const { choiceCandidates } = input.context as { choiceCandidates: { id: string }[] };
      return { output: { text: "雾从河上漫来。张衡收起浑天仪，低声请你看向桥下。",
        suggestions: [choiceCandidates[0]?.id, "invented", choiceCandidates[1]?.id] }, tokens: 30 };
    },
  });
  const start = game.startCity("grail-03", undefined, "shanghai");
  const path = `/api/games/${start.id}/opening`;
  const openings = await Promise.all([app(request(path, {})), app(request(path, {}))]);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.task, "opening");
  assert.match(JSON.stringify(received[0]?.context), new RegExp(start.scene));
  assert.doesNotMatch(JSON.stringify(received[0]?.context), /韩信|郦道元|蓝色纸签|沈栖迟/);
  const narrative = game.getGame(start.id).openingNarrative;
  const suggestions = game.getGame(start.id).openingChoices;
  assert.match(narrative ?? "", /雾从河上漫来/);
  assert.equal(suggestions?.length, 2);
  assert(!suggestions?.includes("invented"));
  for (const response of openings) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { narrative, suggestions });
  }
  assert.equal(game.replayGame(start.id).openingNarrative, narrative);
  assert.equal(game.getGame(start.id).turn, 0);
});

test("玩家和不同人物有各自的对话记忆，只有知情者收到已公开线索", async (testContext) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-dialogue-"));
  testContext.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "game.sqlite");
  const calls: ModelRequest[] = [];
  const model = {
    async complete(input: ModelRequest) {
      calls.push(input);
      const { input: speech } = input.context as { input: string };
      return { output: { text: speech.includes("未揭示") ? "我确认信物是一枚铜扣。" : "可以从亲眼看见的事说起。" }, tokens: 8 };
    },
  };
  let id: string;
  const servantInput = { requestId: "servant-memory-01", text: "只和你商量，白纸折成一角。" };
  {
    using game = openGame(database, () => 20);
    const app = createApp(game, model);
    id = game.startDemo().id;
    const path = `/api/games/${id}/dialogue`;
    assert.equal((await app(request(path + "/rival"))).status, 404);
    const repeated = await Promise.all([
      app(request(path + "/servant", servantInput)), app(request(path + "/servant", servantInput)),
    ]);
    assert(repeated.every(({ status }) => status === 200));
    assert.equal(game.getDialogue(id, "servant").history.length, 1);
    assert.equal(calls.length, 1);
    assert.equal((await app(request(path + "/witness", {
      requestId: "witness-lead-001", text: "未揭示的信物是什么？",
    }))).status, 200);
    const witness = game.getDialogue(id, "witness").history[0];
    assert.equal(witness?.source, "local");
    assert.doesNotMatch(witness?.reply ?? "", /铜扣/);
    assert.equal(game.getGame(id).turn, 0);
    assert.deepEqual(game.getGame(id).clues, []);
    const action = game.prepareAction(id, { kind: "investigate", sourceId: "library-register" });
    game.resolveAction(id, action.id);
  }
  using reopened = openGame(database, () => 20);
  const app = createApp(reopened, model);
  const path = `/api/games/${id}/dialogue`;
  for (const [actor, requestId] of [["servant", "servant-memory-02"], ["witness", "witness-lead-002"]] as const) {
    assert.equal((await app(request(path + "/" + actor, { requestId, topic: "lead" }))).status, 200);
  }
  const [servant, witness] = calls.slice(-2).map(({ context }) => JSON.stringify(context));
  assert.match(servant ?? "", /白纸折成一角/);
  assert.match(servant ?? "", /铜扣/);
  assert.doesNotMatch(witness ?? "", /白纸折成一角|铜扣/);
  assert.equal(reopened.getDialogue(id, "witness").history.length, 2);
  assert.equal(reopened.getGame(id).turn, 1);
  const replay = reopened.replayGame(id);
  assert.equal(reopened.getDialogue(replay.id, "servant").history.length, 0);
});

test("信任检定结算一次，人物态度和下一次调查的情境加值同时更新", () => {
  for (const [roll, attitude, circumstance] of [[9, "愿意配合", 2], [1, "提高戒心", -1]] as const) {
    using game = openGame(":memory:", () => roll);
    const { id } = game.startDemo();
    const preview = game.prepareAction(id, { kind: "rapport", npcId: "witness" });
    assert.equal(preview.check?.difficulty, 12);
    assert.equal(game.getDialogue(id, "witness").person.attitude, "谨慎");
    assert.equal(game.getGame(id).turn, 0);
    const result = game.resolveAction(id, preview.id);
    assert.equal(game.getDialogue(id, "witness").person.attitude, attitude);
    assert.equal(result.receipt?.timeSpent, 1);
    assert.equal(result.events[0]?.kind, "rapport-changed");
    assert.equal(game.resolveAction(id, preview.id).game.turn, 1);
    assert.throws(() => game.prepareAction(id, { kind: "rapport", npcId: "witness" }), /无法争取/);
    const investigation = game.prepareAction(id, { kind: "investigate", sourceId: "dockkeeper" });
    assert.equal(investigation.check?.circumstance, circumstance);
    assert.equal(game.resolveAction(id, investigation.id).game.clues.length, roll === 9 ? 1 : 0);
  }
});

test("对话生成期间战局推进时拒绝旧回复，并保留已经结算的动作", async () => {
  using game = openGame(":memory:", () => 20);
  let started: () => void = () => {};
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  let finish: () => void = () => {};
  const release = new Promise<void>((resolve) => { finish = resolve; });
  const app = createApp(game, {
    async complete() {
      started();
      await release;
      return { output: { text: "我也听见那边的动静了。" }, tokens: 8 };
    },
  });
  const { id } = game.startDemo();
  const path = `/api/games/${id}/dialogue/witness`;
  const pending = app(request(path, { text: "你发现了什么？", requestId: "stale-dialogue-01" }));
  await waiting;
  const action = game.prepareAction(id, { kind: "wait" });
  game.resolveAction(id, action.id);
  finish();
  assert.equal((await pending).status, 409);
  assert.equal(game.getDialogue(id, "witness").history.length, 0);
  assert.equal(game.getGame(id).turn, 1);
});

test("询问进入澄清，伪造原话和违反令咒限制的行动都无法进入预览", async () => {
  using game = openGame(":memory:", () => 20);
  const { id } = game.startDemo();
  for (const kind of ["wait", "wait", "respond"] as const) game.resolveAction(id, game.prepareAction(id, { kind }).id);
  const app = createApp(game, {
    async complete(input) {
      const { text } = input.context as { text: string };
      const output = text.startsWith("会") ? { status: "clarify", question: "你要问代价，还是现在提出条件？" }
        : attempt(input, "negotiate:command-seal", { ability: "魅力", skill: "交涉", difficulty: 14 }, {
          evidence: text.startsWith("谈谈") ? "我要献出一道令咒" : text,
          constraints: text.includes("不消耗令咒") ? ["不消耗令咒"] : [],
        });
      return { output, tokens: 0 };
    },
  });
  const path = `/api/games/${id}`;
  const question = await app(request(path + "/prepare", { text: "会花多少令咒？" }));
  assert.deepEqual(await question.json(), { clarification: "你要问代价，还是现在提出条件？" });
  for (const text of ["谈谈你的条件", "我先聊盟约，但不消耗令咒", "我出示证据，提出互助盟约，不使用令咒"]) {
    assert.equal((await app(request(path + "/prepare", { text }))).status, 422);
  }
  const text = "我用一道令咒作为担保，提出互助盟约";
  const preview = await app(request(path + "/prepare", { text }));
  assert.equal(preview.status, 200);
  const proposed = await preview.json() as { id: string; sealCost: object; interpretation: { actionIndex: number; evidence: string } };
  assert.deepEqual(proposed.sealCost, { amount: 1, when: "success" });
  assert.equal(proposed.interpretation.evidence, text);
  assert.equal(proposed.interpretation.actionIndex, 0);
  assert.equal(game.getGame(id).commandSeals, 3);
  const resolved = await app(request(path + "/resolve", { actionId: proposed.id }));
  assert.equal(resolved.status, 200);
  const record = game.getGame(id).history.find(({ actionId }) => actionId === proposed.id);
  assert.equal(record?.receipt?.sealsSpent, 1);
  assert.equal(game.dmContext(id, proposed.id).playerInput, text);
  assert.equal(game.getGame(id).commandSeals, 2);
});

test("场景自由输入按本地难度档结算，临场优势只供下一次正式调查使用", async () => {
  using game = openGame(":memory:", () => 11);
  const { id } = game.startDemo();
  const path = `/api/games/${id}`;
  const app = createApp(game, {
    async complete(input) {
      if (input.task === "rival-action") return { output: { choice: "invite" }, tokens: 0 };
      const { text } = input.context as { text: string };
      const options = { skill: "观察" as const, band: "medium" as const, basis: "借河面倒影" };
      return { output: attempt(input, "improvise", options, text.startsWith("等") ? {
        execution: { intent: "plan", conditions: ["等雾散后"] },
      } : {}), tokens: 0 };
    },
  });
  const planned = await app(request(path + "/prepare", { text: "等雾散后，我再借河面倒影准备观察" }));
  assert.equal(planned.status, 200);
  assert.match(JSON.stringify(await planned.json()), /未满足的前提/);
  const text = "我退到背风处，借河面倒影准备观察";
  assert.equal((await app(request(path + "/prepare", { text, targetActorId: "witness" }))).status, 422);
  const response = await app(request(path + "/prepare", { text }));
  assert.equal(response.status, 200);
  const preview = await response.json() as { id: string; check: { difficulty: number; ability: string } };
  assert.equal(preview.check.difficulty, 15);
  assert.equal(preview.check.ability, "感知");
  assert.equal(game.getGame(id).turn, 0);
  assert.equal((await app(request(path + "/resolve", { actionId: preview.id }))).status, 200);
  const after = game.getGame(id);
  assert.equal(after.history[0]?.check?.success, true);
  assert.equal(after.canImprovise, false);
  assert.deepEqual(after.clues, []);
  const action = game.prepareAction(id, { kind: "investigate", sourceId: "library-register" });
  assert.equal(action.check?.circumstance, 1);
  const result = game.resolveAction(id, action.id);
  assert(result.events.some(({ kind }) => kind === "preparation-spent"));
  assert(result.events.some(({ kind }) => kind === "clue-discovered"));
  const next = game.prepareAction(id, { kind: "investigate", sourceId: "dockkeeper" });
  assert.equal(next.check?.circumstance, 0);
});

test("按当前列表选序号可直接预览，模型不能擅改带条件的明确选项", async () => {
  using game = openGame(":memory:");
  const { id } = game.startDemo();
  const app = createApp(game, {
    async complete(input) {
      assert.deepEqual((input.context as { selectedChoice: object }).selectedChoice, {
        id: "investigate:library-register", revision: "但我先问值守人",
      });
      return { output: attempt(input, "investigate:dockkeeper", { ability: "魅力", skill: "交涉", difficulty: 14 }), tokens: 0 };
    },
  });
  const path = `/api/games/${id}/prepare`;
  const selected = await app(request(path, { text: "选第一项" }));
  assert.equal(selected.status, 200);
  assert.match(JSON.stringify(await selected.json()), /查看阅览室的借阅簿/);
  assert.equal(game.getGame(id).metrics.modelCalls, 0);
  const changed = await app(request(path, { text: "选第一项，但我先问值守人" }));
  assert.match(JSON.stringify(await changed.json()), /你给选项加了新条件/);
  assert.equal(game.getGame(id).turn, 0);
});

test("上海共同夺杯把人物亲历、原话、已履行的盟约和正式检定串在同一战局", async () => {
  using game = openGame(":memory:", () => 20);
  const calls: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) {
      calls.push(input);
      if (input.task === "player-action") {
        return { output: attempt(input, "contest-grail:allied", { ability: "魅力", skill: "交涉", difficulty: 12 }), tokens: 0 };
      }
      if (input.task === "npc-dialogue") {
        const { speaker, turn } = input.context as { speaker: { name: string }; turn: number };
        const text = turn === 0 ? "十点一刻之前来，我把交接簿给你。"
          : speaker.name === "沈栖迟" ? "这件事还得重新谈。"
            : "我也亲手核对了带来讯号的记录。";
        return { output: { text }, tokens: 0 };
      }
      if (input.task === "narration") {
        const { events } = input.context as { events: { index: number }[] };
        return { output: { tone: "plain", beats: events.map(({ index }) => index).reverse() }, tokens: 0 };
      }
      return { output: { choice: "invite" }, tokens: 0 };
    },
  });

  const { id } = game.startCity("grail-03", undefined, "shanghai");
  const path = `/api/games/${id}`;
  async function chat(actor: string, text: string, requestId: string) {
    const response = await app(request(`${path}/dialogue/${actor}`, { text, requestId }));
    assert.equal(response.status, 200);
    return game.getDialogue(id, actor).history.at(-1);
  }
  async function act(body: object) {
    const draft = await app(request(path + "/prepare", body));
    assert.equal(draft.status, 200);
    const { id: actionId } = await draft.json() as { id: string };
    assert(actionId);
    const result = await app(request(path + "/resolve", { actionId }));
    assert.equal(result.status, 200);
    return actionId;
  }

  const early = await chat("witness", "你能确认什么？", "shanghai-witness-early");
  assert.equal(early?.source, "local");
  assert.doesNotMatch(early?.reply ?? "", /十点一刻/);
  await act({ choice: "rapport:witness", targetActorId: "witness" });
  const investigationId = await act({ choice: "investigate:sichuan", targetActorId: "witness" });
  const investigation = game.getGame(id).history.find(({ actionId }) => actionId === investigationId);
  assert.equal(investigation?.check?.circumstance, 2);
  assert.equal(investigation?.receipt?.targetActorId, "witness");
  assert.deepEqual(investigation?.events[0]?.participants, ["player", "witness"]);
  const story = await app(request(path + "/narrate", { actionId: investigationId }));
  const { narrative } = await story.json() as { narrative: string };
  assert(narrative.startsWith(investigation?.events[0]?.narrative ?? "查访结果"));
  assert.match(JSON.stringify(calls.find(({ task }) => task === "narration")?.context), /"resolution":\{"check":\{"roll":20/);

  const witnessed = game.prepareDialogue(id, "witness", { requestId: "shanghai-witness-context", text: "你怎么看这件事？" });
  assert.match(JSON.stringify(witnessed.context), /"observations":.*clue-discovered/);
  assert.match(JSON.stringify(witnessed.context), /"knownClues":\[\{"id":"rival-identity"/);
  const discovered = await chat("witness", "刚才我们查到了什么？", "shanghai-witness-facts");
  assert.equal(discovered?.source, "rules");
  assert.match(discovered?.reply ?? "", /蓝色纸签/);

  await act({ choice: "respond", targetActorId: "rival" });
  const beforeInquiry = calls.length;
  const onlyAsked = await app(request(path + "/prepare", {
    text: "我只问沈栖迟是否愿意交换情报，眼下不立约，也不动用令咒。", targetActorId: "rival",
  }));
  assert.match(JSON.stringify(await onlyAsked.json()), /发送对话/);
  assert.equal(calls.length, beforeInquiry);
  assert.equal(game.getGame(id).turn, 3);
  assert.equal(game.getGame(id).pact, null);

  await act({ choice: "rapport:rival", targetActorId: "rival" });
  const recent = await chat("rival", "我们刚才已经做过什么交涉？", "shanghai-rapport-recap");
  assert.equal(recent?.source, "rules");
  assert.match(recent?.reply ?? "", /听完来意，愿意在接下来的行动中配合/);
  assert.doesNotMatch(recent?.reply ?? "", /纸签|签字/);
  await act({ choice: "negotiate:evidence", targetActorId: "rival" });
  await act({ choice: "keep-pact", targetActorId: "rival" });
  const requestId = "shanghai-allied-reminder";
  const question = "照盟约，下一步怎么一起处理圣杯？";
  const pactContext = game.prepareDialogue(id, "rival", { requestId, text: question });
  assert.match(JSON.stringify(pactContext.context), /"sharedGoal":"共同封存圣杯".*"status":"kept"/);
  assert.match(JSON.stringify(pactContext.context), /"observations":.*pact-kept/);
  const beforeRecap = calls.length;
  const agreed = await chat("rival", question, requestId);
  assert.match(agreed?.reply ?? "", /共同封存圣杯/);
  assert.match(agreed?.reply ?? "", /乍浦路桥/);
  assert.equal(agreed?.source, "rules");
  assert.equal(calls.length, beforeRecap);
  assert(!game.getDialogue(id, "rival").actions.some(({ intent }) => intent.kind === "contest-grail"));

  await act({ choice: "move:zhapu" });
  const patrol = await chat("contender", "你的使魔为什么守在这处？", "shanghai-patrol-recap");
  assert.equal(patrol?.source, "rules");
  assert.match(patrol?.reply ?? "", /顾见川.*使魔.*已知节点/);
  assert.doesNotMatch(patrol?.reply ?? "", /韩信|纸签|护送传信人/);
  const finaleId = await act({ text: "我现在与沈栖迟共同夺得圣杯，然后共同封存。", targetActorId: "rival" });
  const done = game.getGame(id);
  assert.equal(done.ending, "allied");
  assert.equal(done.turn, 8);
  assert.equal(done.commandSeals, 3);
  assert.equal(done.history.find(({ actionId }) => actionId === finaleId)?.receipt?.targetActorId, "rival");
});
