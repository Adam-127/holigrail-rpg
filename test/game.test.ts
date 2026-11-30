import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openGame } from "../src/game.ts";
import type { PlayerIntent } from "../src/rules.ts";
import { demo } from "../src/scenario.ts";

function act(game: ReturnType<typeof openGame>, id: string, intent: PlayerIntent) {
  return game.resolveAction(id, game.prepareAction(id, intent).id);
}

test("预览图书馆调查后结算命中难度的 d20，公开线索并推进时段", () => {
  let rolls = 0;
  using game = openGame(":memory:", () => {
    rolls += 1;
    return 11;
  });
  const opening = game.startDemo();
  const prepared = game.prepareAction(opening.id, {
    kind: "investigate",
    sourceId: "library-register",
  });

  assert.equal(rolls, 0);
  assert.equal(prepared.check?.skill, "观察");
  assert.equal(prepared.check?.difficulty, 14);
  assert.equal(prepared.timeCost, 1);
  assert.match(prepared.risk, /可能错过/);
  assert.deepEqual(game.getGame(opening.id).clues, []);

  const result = game.resolveAction(opening.id, prepared.id);
  assert.equal(rolls, 1);
  assert.deepEqual(result.check, {
    roll: 11,
    attribute: 2,
    training: 2,
    circumstance: -1,
    total: 14,
    difficulty: 14,
    success: true,
  });
  assert.equal(result.game.turn, 1);
  assert.equal(result.game.clues[0]?.title, "铜扣是会面的信物");
  assert.equal(result.events[0]?.kind, "clue-discovered");
  assert.equal(result.game.history[0]?.actionId, prepared.id);
});

test("同一行动规则使用当前御主的属性与训练", () => {
  const scenario = {
    ...demo,
    player: { ...demo.player, attributes: { ...demo.player.attributes, 感知: 0 }, trainedSkills: [] },
  };
  using game = openGame(":memory:", () => 11, scenario);
  const { id } = game.startDemo();
  const result = act(game, id, { kind: "investigate", sourceId: "library-register" });
  assert.equal(result.check?.total, 10);
  assert.equal(result.check?.success, false);
  assert.deepEqual(result.game.clues, []);
});

test("低骰错过线索，重开存档并重提交时只保留一次结算", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-test-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "game.sqlite");
  const intent = { kind: "investigate", sourceId: "library-register" } as const;
  let firstResult;
  let staleId: string;
  {
    using game = openGame(databasePath, () => 5);
    const opening = game.startDemo();
    const prepared = game.prepareAction(opening.id, intent);
    staleId = game.prepareAction(opening.id, intent).id;
    firstResult = game.resolveAction(opening.id, prepared.id);
    assert.equal(firstResult.check?.total, 8);
    assert.equal(firstResult.check?.success, false);
    assert.deepEqual(firstResult.game.clues, []);
    assert.equal(firstResult.events[0]?.kind, "clue-missed");
    assert.doesNotMatch(JSON.stringify(firstResult), /横纹|铜扣/);
  }

  using resumed = openGame(databasePath, () => { throw new Error("存档重试应当复用骰点"); });
  assert.equal(resumed.getGame(firstResult.game.id).schemaVersion, 1);
  assert.deepEqual(resumed.resolveAction(firstResult.game.id, firstResult.actionId), firstResult);
  assert.throws(() => resumed.resolveAction(firstResult.game.id, staleId), { code: "stale-action" });
  assert.equal(resumed.getGame(firstResult.game.id).turn, 1);
  assert.equal(resumed.getGame(firstResult.game.id).history.length, 1);
});

test("两处调查都失手时，对手仍主动约见，玩家可赴约或撤离", () => {
  using game = openGame(":memory:", () => 5);
  const opening = game.startDemo();
  const first = game.prepareAction(opening.id, { kind: "investigate", sourceId: "library-register" });
  game.resolveAction(opening.id, first.id);
  const second = game.prepareAction(opening.id, { kind: "investigate", sourceId: "dockkeeper" });
  const result = game.resolveAction(opening.id, second.id);

  assert.equal(result.game.turn, 2);
  assert.deepEqual(result.game.clues, []);
  assert.equal(result.game.history.at(-1)?.events[0]?.kind, "rival-contacted");
  assert.doesNotMatch(JSON.stringify(result.game), /横纹|铜扣/);
  assert.equal(game.resolveAction(opening.id, second.id).game.history.length, 3);

  const contact = game.prepareAction(opening.id, { kind: "respond" });
  assert.equal(game.resolveAction(opening.id, contact.id).events[0]?.kind, "contact-answered");
  const retreat = game.prepareAction(opening.id, { kind: "withdraw" });
  assert.equal(game.resolveAction(opening.id, retreat.id).game.ending, "retreated");
});

test("证据解锁盟约，按期履约走到共同结局", () => {
  using game = openGame(":memory:", () => 14);
  const { id } = game.startDemo();
  act(game, id, { kind: "investigate", sourceId: "library-register" });
  act(game, id, { kind: "investigate", sourceId: "dockkeeper" });
  act(game, id, { kind: "respond" });

  const preview = game.prepareAction(id, { kind: "negotiate", offer: "evidence" });
  assert.equal(preview.check?.skill, "交涉");
  assert.equal(preview.check?.difficulty, 10);
  const agreed = game.resolveAction(id, preview.id);
  assert.equal(agreed.game.pact?.deadline, 6);
  assert.equal(agreed.game.pact?.status, "active");
  assert.deepEqual(agreed.events[0]?.participants, ["player", "rival"]);
  assert.equal(agreed.game.commandSeals, 3);

  const kept = act(game, id, { kind: "keep-pact" });
  assert.equal(kept.game.pact?.status, "kept");
  assert.equal(kept.events[0]?.kind, "pact-kept");
  assert.equal(kept.game.ending, "allied");
});

test("没有证据也能用令咒达成盟约，重试只扣一次并按时判定逾期", () => {
  const rolls = [5, 5, 12];
  using game = openGame(":memory:", () => {
    const value = rolls.shift();
    assert.notEqual(value, undefined);
    return value!;
  });
  const { id } = game.startDemo();
  act(game, id, { kind: "investigate", sourceId: "library-register" });
  act(game, id, { kind: "investigate", sourceId: "dockkeeper" });
  act(game, id, { kind: "respond" });

  assert.throws(() => game.prepareAction(id, { kind: "negotiate", offer: "evidence" }), { code: "invalid-action" });
  const offered = game.prepareAction(id, { kind: "negotiate", offer: "command-seal" });
  assert.match(offered.risk, /消耗一道令咒/);
  const agreed = game.resolveAction(id, offered.id);
  assert.equal(agreed.game.commandSeals, 2);
  assert.equal(agreed.events.filter(({ kind }) => kind === "resource-spent").length, 1);
  assert.deepEqual(game.resolveAction(id, offered.id), agreed);
  assert.match(game.prepareAction(id, { kind: "withdraw" }).risk, /背约/);
  act(game, id, { kind: "wait" });
  const expired = act(game, id, { kind: "wait" });
  assert.equal(expired.game.pact?.status, "expired");
  assert.equal(expired.events.at(-1)?.kind, "pact-expired");
  assert.throws(() => game.prepareAction(id, { kind: "keep-pact" }), { code: "invalid-action" });
});

test("缺少令咒时拒绝资源出价，玩家仍可提出短暂停战", () => {
  using game = openGame(":memory:", () => 20, { ...demo, startingCommandSeals: 0 });
  const { id } = game.startDemo();
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "respond" });
  assert.throws(() => game.prepareAction(id, { kind: "negotiate", offer: "command-seal" }), /令咒不足/);
  assert.equal(act(game, id, { kind: "negotiate", offer: "goodwill" }).game.ending, "truce");
});
