import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import type { GameView } from "../src/game.ts";
import { demo } from "../src/scenario.ts";
import type { Scenario } from "../src/scenario.ts";

function request(path: string, body?: object) {
  return new Request("http://127.0.0.1:4317" + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
}

test("同开局重跑保留御主、英灵与种子，并各自保存战局", async () => {
  using game = openGame(":memory:", () => 20);
  const app = createApp(game);
  const original = await app(request("/api/games", {
    mode: "city", seed: "suhe-east",
    character: {
      name: "顾行舟",
      attributes: { 力量: 1, 敏捷: 3, 体质: 3, 智力: 0, 魅力: 0, 感知: 0, 魔力回路: 0 },
      trainedSkills: ["观察", "潜行", "地方知识", "运动"],
      background: "沿着苏州河游历。", tags: ["街巷行旅"],
    },
  }));
  const first = await original.json() as GameView;
  const move = game.prepareAction(first.id, { kind: "move", locationId: "zhapu" });
  game.resolveAction(first.id, move.id);
  const replay = await app(request(`/api/games/${first.id}/replay`, {}));
  assert.equal(replay.status, 201);
  const second = await replay.json() as GameView;
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.character, first.character);
  assert.deepEqual(second.servant, first.servant);
  assert.deepEqual(second.cityRun, first.cityRun);
  assert.equal(second.turn, 0);
  assert.deepEqual(second.history, []);
  assert.equal(game.getGame(first.id).cityRun?.current.name, "乍浦路桥");
  assert.equal(game.getGame(first.id).turn, 1);

  const listed = await app(request("/api/games"));
  assert.equal(listed.status, 200);
  const summaries = await listed.json() as Array<{ id: string; turn: number; playerName: string }>;
  assert.deepEqual(summaries.map(({ id, turn, playerName }) => ({ id, turn, playerName })), [
    { id: second.id, turn: 0, playerName: "顾行舟" },
    { id: first.id, turn: 1, playerName: "顾行舟" },
  ]);
});

test("首版存档迁移后保留低骰与可见结果，并可继续行动", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-legacy-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "game.sqlite");
  const id = "aa-bb-cc";
  const snapshot = {
    schemaVersion: 1,
    state: { version: 1, turn: 1, clueIds: [] },
    pending: [],
    history: [{
      actionId: "legacy-action", actorId: "player", label: "查看阅览室的借阅簿", turn: 1,
      check: { roll: 5, attribute: 2, training: 2, circumstance: -1, total: 8, difficulty: 14, success: false },
      events: [{ kind: "clue-missed", participants: ["player"], turn: 1, narrative: "未确认有用的情报。" }],
    }],
  };
  {
    const database = new DatabaseSync(path);
    database.exec("CREATE TABLE game_saves (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)");
    database.prepare("INSERT INTO game_saves (id, snapshot) VALUES (?, ?)").run(id, JSON.stringify(snapshot));
    database.close();
  }
  {
    using game = openGame(path, () => 20);
    const current = game.getGame(id);
    assert.equal(current.schemaVersion, 2);
    assert.equal(current.history[0]?.check?.roll, 5);
    assert.deepEqual(current.clues, []);
    assert(!current.actions.some(({ intent }) => intent.kind === "investigate" && intent.sourceId === "library-register"));
    assert.doesNotMatch(JSON.stringify(current), /铜扣|横纹/);
    game.resolveAction(id, game.prepareAction(id, { kind: "wait" }).id);
  }
  using reopened = openGame(path);
  const saved = reopened.getGame(id);
  assert.equal(saved.turn, 2);
  assert.equal(saved.history[0]?.actionId, "legacy-action");
  assert.equal(saved.history[0]?.check?.success, false);
  assert.equal(saved.history.at(-1)?.events[0]?.kind, "rival-contacted");
});

test("不兼容的单份存档不会阻止打开其他存档", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-incompatible-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "game.sqlite");
  {
    using game = openGame(path);
    game.startDemo();
  }
  {
    const database = new DatabaseSync(path);
    const insert = database.prepare("INSERT INTO game_saves (id, snapshot) VALUES (?, ?)");
    insert.run("aa-dd", '{"schemaVersion":8}');
    insert.run("aa-ee", Buffer.from([1, 2, 3]));
    database.close();
  }
  using game = openGame(path);
  const app = createApp(game);
  const response = await app(request("/api/games"));
  assert.equal(response.status, 200);
  const saves = await response.json() as Array<{ id: string; unavailable?: boolean }>;
  assert.deepEqual(saves.slice(0, 2), [
    { id: "aa-ee", unavailable: true },
    { id: "aa-dd", unavailable: true },
  ]);
  assert.equal((await app(request(`/api/games/${saves[2]?.id}`))).status, 200);
});

test("旧上海战局可以越过六个时段继续，并按当时的规则重跑", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-old-city-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "game.sqlite");
  const opening: Scenario = {
    ...demo,
    cityPlan: {
      seed: "old-shanghai", startLocationId: "old-bridge",
      locations: [{ id: "old-bridge", name: "旧檐下" }], routes: [],
      contender: { id: "contender", name: "旧局对手", trueName: "档内真名", goal: "guard", searchLocationId: "old-bridge" },
    },
  };
  let id: string;
  {
    using first = openGame(path, () => 20, opening);
    ({ id } = first.startDemo());
    for (let turn = 0; turn < 7; turn += 1) {
      first.resolveAction(id, first.prepareAction(id, { kind: "wait" }).id);
    }
  }
  using continuation = openGame(path);
  const result = continuation.resolveAction(id, continuation.prepareAction(id, { kind: "wait" }).id);
  assert.equal(result.game.turn, 8);
  assert.equal(result.game.ending, null);
  assert.equal(result.game.cityRun?.campaign, null);
  const replay = continuation.replayGame(id);
  assert.equal(replay.cityRun?.seed, "old-shanghai");
  assert.equal(replay.cityRun?.campaign, null);
});
