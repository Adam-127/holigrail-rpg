import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import type { ActionResult, GameView } from "../src/game.ts";
import type { ModelRequest } from "../src/model.ts";
import type { ActionPreview } from "../src/rules.ts";

function request(path: string, body?: object) {
  return new Request("http://127.0.0.1:4317" + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
}

test("同种子重现上海开局，另一种子改变起点和可走路线，底牌留在存档里", async () => {
  using game = openGame(":memory:");
  const app = createApp(game);
  const start = async (seed: string) => {
    const response = await app(request("/api/games", { mode: "city", seed }));
    assert.equal(response.status, 201);
    return await response.json() as GameView;
  };
  const first = await start("suhe-east");
  const same = await start("suhe-east");
  const alternate = await start("river-a");
  assert.equal(first.cityRun?.seed, "suhe-east");
  assert.equal(first.cityRun?.current.name, "四川路桥");
  assert.equal(first.cityRun?.locations.length, 5);
  assert.deepEqual(first.cityRun, same.cityRun);
  assert.deepEqual(first.actions, same.actions);
  assert.notEqual(first.id, same.id);
  assert.equal(alternate.cityRun?.current.name, "乍浦路桥");
  assert.notDeepEqual(first.actions, alternate.actions);
  assert.doesNotMatch(JSON.stringify([first, same, alternate]), /韩信|郦道元|苏武|甘英/);
  assert.equal((await app(request("/api/games", { mode: "city", seed: "无效!" }))).status, 422);
});

test("两局均可移动、调查并应对两组对手，两处独立证据指向同一底牌", async () => {
  using game = openGame(":memory:", () => 20);
  const app = createApp(game);
  for (const [seed, start, target, revealedName, patrolModifier] of [
    ["suhe-east", "sichuan", "zhapu", "韩信", -2],
    ["river-a", "zhapu", "waibaidu", "苏武", 0],
  ] as const) {
    const started = await app(request("/api/games", { mode: "city", seed }));
    const { id } = await started.json() as GameView;
    const path = `/api/games/${id}`;
    const prepare = async (choice: string) => {
      const response = await app(request(path + "/prepare", { choice }));
      assert.equal(response.status, 200);
      return await response.json() as ActionPreview;
    };
    const resolve = async (actionId: string) => {
      const response = await app(request(path + "/resolve", { actionId }));
      assert.equal(response.status, 200);
      return await response.json() as ActionResult;
    };

    assert.equal((await app(request(path + "/prepare", { choice: "move:sihang" }))).status, 422);
    const found = await resolve((await prepare(`investigate:${start}`)).id);
    const clue = found.game.clues[0];
    assert(clue?.detail.includes(revealedName));
    const move = await prepare(`move:${target}`);
    assert.equal(move.timeCost, 1);
    const moved = await resolve(move.id);
    assert.equal(moved.game.cityRun?.current.id, target);
    assert.equal(moved.game.turn, 2);
    assert.equal(moved.game.cityRun?.rivals.length, 2);
    const opponentEvents = moved.game.history.flatMap(({ events }) => events)
      .filter(({ kind }) => kind === "rival-contacted" || kind === "contender-patrol");
    assert.equal(opponentEvents.length, 2);
    assert.notDeepEqual(opponentEvents[0]?.participants, opponentEvents[1]?.participants);
    assert.deepEqual(await resolve(move.id), moved);

    const second = await prepare(`investigate:${target}`);
    assert.equal(second.check?.circumstance, patrolModifier);
    const confirmed = await resolve(second.id);
    assert.deepEqual(confirmed.game.clues, [clue]);
    assert.match(confirmed.events[0]?.narrative ?? "", new RegExp(revealedName));
    const respond = await resolve((await prepare("respond")).id);
    assert(respond.game.actions.some(({ label }) => label === "出示证据，提出互助盟约"));
  }
});

test("时段继续推进时，两个阵营会改变接触代价和巡守地点", () => {
  using game = openGame(":memory:");
  for (const [seed, expected, expectedStatus] of [
    ["suhe-east", "顾见川", "使魔在乍浦路桥巡守"],
    ["river-a", "夏见空", "使魔在四川路桥巡守"],
  ] as const) {
    const { id } = game.startCity(seed);
    const wait = () => game.resolveAction(id, game.prepareAction(id, { kind: "wait" }).id);
    wait();
    wait();
    assert.equal(game.prepareAction(id, { kind: "respond" }).timeCost, 1);
    wait();
    const later = wait().game;
    assert.equal(game.prepareAction(id, { kind: "respond" }).timeCost, 0);
    assert(later.cityRun?.rivals.some(({ name, status }) => name === expected && status === expectedStatus));
    assert.deepEqual(later.history.filter(({ turn }) => turn === 4).map(({ actorId }) => actorId), [
      "player", "rival", "contender",
    ]);
  }
});

test("两个阵营分别向模型提议自己的行动，巡守选择会进入实际检定", async () => {
  using game = openGame(":memory:", () => 20);
  const calls: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) {
      calls.push(input);
      const name = (input.context as { name?: string }).name;
      return { output: { choice: name === "沈栖迟" ? "pressure" : "observe" }, tokens: 8 };
    },
  });
  const { id } = game.startCity("suhe-east");
  game.resolveAction(id, game.prepareAction(id, { kind: "investigate", sourceId: "sichuan" }).id);
  const move = game.prepareAction(id, { kind: "move", locationId: "zhapu" });
  const response = await app(request(`/api/games/${id}/resolve`, { actionId: move.id }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert(calls.every(({ task }) => task === "rival-action"));
  assert.match(JSON.stringify(calls[0]), /韩信/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /郦道元|蓝色纸签/);
  assert.match(JSON.stringify(calls[1]), /郦道元/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /韩信|蓝色纸签/);
  assert.equal(game.prepareAction(id, { kind: "investigate", sourceId: "zhapu" }).check?.circumstance, -1);
  assert.match(game.getGame(id).history[2]?.events[0]?.narrative ?? "", /要求你到苏州河沿岸/);
});

test("城市战局的停战减少终局压力，仍会结算其他对手行动", async () => {
  using game = openGame(":memory:", () => 20);
  const calls: ModelRequest[] = [];
  const app = createApp(game, {
    async complete(input) { calls.push(input); return { output: { choice: "secure" }, tokens: 0 }; },
  });
  const { id } = game.startCity("suhe-east");
  const wait = () => game.resolveAction(id, game.prepareAction(id, { kind: "wait" }).id);
  wait();
  wait();
  game.resolveAction(id, game.prepareAction(id, { kind: "respond" }).id);
  const prepared = game.prepareAction(id, { kind: "negotiate", offer: "goodwill" });
  const response = await app(request(`/api/games/${id}/resolve`, { actionId: prepared.id }));
  assert.equal(response.status, 200);
  const result = await response.json() as ActionResult;
  assert.equal(result.game.ending, null);
  assert(result.events.some(({ kind }) => kind === "truce"));
  assert.equal(calls.length, 1);
  assert.equal(result.game.history.at(-1)?.actorId, "contender");
  wait();
  game.resolveAction(id, game.prepareAction(id, { kind: "move", locationId: "zhapu" }).id);
  assert.match(game.prepareAction(id, { kind: "contest-grail", approach: "ritual" }).risk, /停战约定/);
});
