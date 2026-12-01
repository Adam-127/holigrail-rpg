import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import type { ActionResult, GameView } from "../src/game.ts";
import type { ActionPreview, PlayerIntent } from "../src/rules.ts";

function request(path: string, body: object) {
  return new Request("http://127.0.0.1:4317" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

function act(game: ReturnType<typeof openGame>, id: string, intent: PlayerIntent) {
  return game.resolveAction(id, game.prepareAction(id, intent).id);
}

const character = {
  name: "苏栩",
  attributes: { 力量: 0, 敏捷: 3, 体质: 0, 智力: 0, 魅力: 0, 感知: 1, 魔力回路: 3 },
  trainedSkills: ["运动", "观察", "魔术", "地方知识"],
  background: "沿河调查结界。", tags: ["魔术传承"],
};

test("自定义御主在第六时段进入终局，独自夺杯与重试共用行动接口", async () => {
  using game = openGame(":memory:", () => 20);
  const app = createApp(game);
  const created = await app(request("/api/games", { mode: "city", seed: "suhe-east", character }));
  assert.equal(created.status, 201);
  const opening = await created.json() as GameView;
  assert.equal(opening.player.name, "苏栩");
  assert.equal(opening.cityRun?.campaign?.phase, "investigation");
  assert.equal(opening.cityRun?.campaign?.site, null);
  const path = `/api/games/${opening.id}`;
  const pre = await app(request(path + "/prepare", { choice: "contest-grail:ritual" }));
  assert.equal(pre.status, 422);

  act(game, opening.id, { kind: "investigate", sourceId: "sichuan" });
  const known = game.getGame(opening.id).cityRun?.campaign;
  assert.equal(known?.site?.name, "乍浦路桥");
  act(game, opening.id, { kind: "move", locationId: "zhapu" });
  while (game.getGame(opening.id).turn < 6) act(game, opening.id, { kind: "wait" });
  const finale = game.getGame(opening.id);
  assert.equal(finale.cityRun?.campaign?.phase, "finale");
  assert.equal(finale.history.flatMap(({ events }) => events).filter(({ kind }) => kind === "grail-emerged").length, 1);
  act(game, opening.id, { kind: "wait" });

  const prepared = await app(request(path + "/prepare", { choice: "contest-grail:ritual" }));
  assert.equal(prepared.status, 200);
  const preview = await prepared.json() as ActionPreview;
  assert.equal(preview.check?.skill, "魔术");
  assert.equal(preview.check?.attribute, 3);
  assert.match(preview.risk, /情报/);
  const first = await app(request(path + "/resolve", { actionId: preview.id }));
  const outcome = await first.json() as ActionResult;
  assert.equal(outcome.game.ending, "claimed");
  assert.equal(outcome.game.turn, 8);
  assert.equal(outcome.events.at(-1)?.kind, "grail-claimed");
  const retry = await app(request(path + "/resolve", { actionId: preview.id }));
  assert.deepEqual(await retry.json(), outcome);
});

test("履约解锁共同夺杯，并保存双方的承诺记录", () => {
  using game = openGame(":memory:", () => 20);
  const { id } = game.startCity("suhe-east");
  act(game, id, { kind: "investigate", sourceId: "sichuan" });
  act(game, id, { kind: "move", locationId: "zhapu" });
  act(game, id, { kind: "respond" });
  act(game, id, { kind: "negotiate", offer: "evidence" });
  assert.equal(game.getGame(id).pact?.status, "active");
  act(game, id, { kind: "wait" });
  const kept = act(game, id, { kind: "keep-pact" });
  assert.equal(kept.game.turn, 6);
  assert.equal(kept.game.ending, null);
  assert.equal(kept.game.pact?.status, "kept");
  assert(kept.events.some(({ kind }) => kind === "pact-kept"));
  const allied = act(game, id, { kind: "contest-grail", approach: "allied" });
  assert.equal(allied.game.ending, "allied");
  assert.equal(allied.game.pact?.status, "kept");
  assert.deepEqual(allied.events.at(-1)?.participants, ["player", "rival"]);
  assert.equal(allied.events.at(-1)?.kind, "grail-shared");
});

test("履约后改为独占会保留履行记录，并记下放弃共同目标", () => {
  using game = openGame(":memory:", () => 20);
  const { id } = game.startCity("suhe-east");
  act(game, id, { kind: "investigate", sourceId: "sichuan" });
  act(game, id, { kind: "move", locationId: "zhapu" });
  act(game, id, { kind: "respond" });
  act(game, id, { kind: "negotiate", offer: "evidence" });
  act(game, id, { kind: "keep-pact" });
  assert.throws(() => game.prepareAction(id, { kind: "negotiate", offer: "command-seal" }), { code: "invalid-action" });
  act(game, id, { kind: "wait" });

  const solo = game.prepareAction(id, { kind: "contest-grail", approach: "ritual" });
  assert.match(solo.risk, /放弃共同目标/);
  const result = game.resolveAction(id, solo.id);
  assert.equal(result.game.ending, "claimed");
  assert.equal(result.game.pact?.status, "goal-abandoned");
  const pactEvents = result.game.history.flatMap(({ events }) => events).filter(({ kind }) => kind.startsWith("pact-"));
  assert.deepEqual(pactEvents.map(({ kind }) => kind), ["pact-agreed", "pact-kept", "pact-broken"]);
  assert.deepEqual(pactEvents.at(-1)?.participants, ["player", "rival"]);
});

test("争夺要求抵达阵眼，跨时段移动按实际时钟显现和截止", () => {
  using game = openGame(":memory:", () => 20);
  const { id } = game.startCity("suhe-east");
  act(game, id, { kind: "move", locationId: "fujian" });
  while (game.getGame(id).turn < 5) act(game, id, { kind: "wait" });
  const travelled = act(game, id, { kind: "move", locationId: "sihang" });
  assert.equal(travelled.game.turn, 7);
  assert.deepEqual(travelled.events.map(({ kind, turn }) => [kind, turn]), [["grail-emerged", 6], ["moved", 7]]);
  assert(!travelled.game.actions.some(({ intent }) => intent.kind === "contest-grail"));
  assert.throws(() => game.prepareAction(id, { kind: "contest-grail", approach: "ritual" }), { code: "invalid-action" });

  const lastMove = game.prepareAction(id, { kind: "move", locationId: "fujian" });
  assert.match(lastMove.risk, /无法在截止前完成/);
  const defeated = game.resolveAction(id, lastMove.id);
  assert.equal(defeated.game.ending, "defeated");
  assert.equal(defeated.game.turn, 8);
  assert.equal(defeated.game.cityRun?.current.id, "sihang");
  assert.deepEqual(defeated.events.map(({ kind, turn }) => [kind, turn]), [["grail-lost", 8]]);
});

test("调查低骰仍可夺杯，失败和超时都会结算为失利，撤离单独记录", () => {
  using game = openGame(":memory:", () => 1);
  const { id } = game.startCity("suhe-east");
  act(game, id, { kind: "investigate", sourceId: "sichuan" });
  act(game, id, { kind: "move", locationId: "zhapu" });
  act(game, id, { kind: "investigate", sourceId: "zhapu" });
  assert.equal(game.getGame(id).clues.length, 0);
  while (game.getGame(id).turn < 6) act(game, id, { kind: "wait" });
  assert.throws(() => game.prepareAction(id, { kind: "contest-grail", approach: "allied" }), { code: "invalid-action" });
  const sealed = game.prepareAction(id, { kind: "contest-grail", approach: "seal" });
  assert.match(sealed.risk, /消耗一道令咒/);
  const lost = game.resolveAction(id, sealed.id);
  assert.equal(lost.game.ending, "defeated");
  assert.equal(lost.game.commandSeals, 2);
  assert.deepEqual(game.resolveAction(id, sealed.id), lost);

  const departure = game.startCity("suhe-east");
  const retreat = act(game, departure.id, { kind: "withdraw" });
  assert.equal(retreat.game.ending, "retreated");
  assert.equal(retreat.game.turn, 0);

  const timeout = game.startCity("river-a");
  for (let turn = 0; turn < 7; turn += 1) act(game, timeout.id, { kind: "wait" });
  const lastWait = game.prepareAction(timeout.id, { kind: "wait" });
  assert.match(lastWait.risk, /用尽剩余/);
  const ranOut = game.resolveAction(timeout.id, lastWait.id);
  assert.equal(ranOut.game.ending, "defeated");
  assert.equal(ranOut.game.turn, 8);
  assert.equal(ranOut.events.at(-1)?.kind, "grail-lost");
  assert.deepEqual(ranOut.game.actions, []);
});

test("固定 Demo 仍可通过短暂停战收尾", () => {
  using game = openGame(":memory:", () => 20);
  const { id } = game.startDemo();
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "respond" });
  const result = act(game, id, { kind: "negotiate", offer: "goodwill" });
  assert.equal(result.game.ending, "truce");
  assert.equal(result.game.cityRun, null);
});

test("短团用种子在三城抽取，第一来源失手后仍可换路争杯并重跑", async () => {
  for (const [seed, city, first, second, location] of [
    ["grail-03", "上海", "sichuan", "zhapu", "乍浦路桥"],
    ["grail-04", "南京", "fuzi", "bailuzhou", "白鹭洲公园"],
    ["grail-05", "杭州", "pinghu", "zhongshan", "中山公园"],
  ] as const) {
    let rolls = 0;
    using game = openGame(":memory:", () => rolls++ === 0 ? 1 : 20);
    const app = createApp(game);
    const response = await app(request("/api/games", { mode: "campaign", seed, character }));
    assert.equal(response.status, 201);
    const view = await response.json() as GameView;
    assert.equal(view.city, city);
    assert.equal(view.cityRun?.current.id, first);
    assert.equal(view.cityRun?.locations.length, 5);
    assert.equal(view.cityRun?.campaign?.site, null);

    const missed = act(game, view.id, { kind: "investigate", sourceId: first });
    assert.equal(missed.check?.success, false);
    assert.deepEqual(missed.game.clues, []);
    act(game, view.id, { kind: "move", locationId: second });
    const found = act(game, view.id, { kind: "investigate", sourceId: second });
    assert.equal(found.game.clues[0]?.id, "rival-identity");
    assert.equal(found.game.cityRun?.campaign?.site?.name, location);
    while (game.getGame(view.id).turn < 6) act(game, view.id, { kind: "wait" });
    const outcome = act(game, view.id, { kind: "contest-grail", approach: "ritual" }).game;
    assert.equal(outcome.ending, "claimed");
    assert((outcome.metrics.endedAt ?? 0) >= outcome.metrics.startedAt);
    assert.equal(outcome.metrics.modelCalls, 0);
    assert.equal(outcome.metrics.modelWaitMs, 0);

    const replay = game.replayGame(view.id);
    assert.notEqual(replay.id, view.id);
    assert.deepEqual(replay.cityRun, view.cityRun);
    assert.deepEqual(replay.character, view.character);
    assert.equal(game.getGame(view.id).ending, "claimed");
  }
});

test("短团可指定城市覆盖种子抽取，且无效城市不会开局", async () => {
  using game = openGame(":memory:");
  const app = createApp(game);
  const settings = await app(new Request("http://127.0.0.1:4317/api/settings"));
  assert.deepEqual((await settings.json() as { cities: { id: string; name: string }[] }).cities, [
    { id: "shanghai", name: "上海" }, { id: "nanjing", name: "南京" }, { id: "hangzhou", name: "杭州" },
  ]);
  const fixed = await app(request("/api/games", { mode: "campaign", seed: "grail-03", city: "hangzhou" }));
  assert.equal(fixed.status, 201);
  assert.equal((await fixed.json() as GameView).city, "杭州");
  const invalid = await app(request("/api/games", { mode: "campaign", seed: "grail-03", city: "unknown" }));
  assert.equal(invalid.status, 422);
  assert.equal(game.listGames().length, 1);
});
