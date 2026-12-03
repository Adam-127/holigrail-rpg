import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openGame } from "../src/game.ts";
import type { PlayerIntent } from "../src/rules.ts";

function act(game: ReturnType<typeof openGame>, id: string, intent: PlayerIntent) {
  return game.resolveAction(id, game.prepareAction(id, intent).id);
}

function reachDispute(game: ReturnType<typeof openGame>, id: string) {
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "move", locationId: "zhapu" });
  return act(game, id, { kind: "respond" }).game;
}

test("上海两场 NPC 互动各自结算，先攻、伤害和胜负可以跨存档继续", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "holigrail-npc-combat-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "scene.sqlite");
  const dice = [7, 18, 12, 1, 20];
  const roll = () => {
    const result = dice.shift();
    assert(result, "交战多掷了一次骰。");
    return result;
  };
  let id: string;
  let roundOne;
  {
    using game = openGame(database, () => { throw new Error("NPC 战斗不得消耗玩家检定骰。"); }, undefined, roll);
    id = game.startCity("grail-03", undefined, "shanghai").id;
    const dispute = reachDispute(game, id);
    assert.equal(dispute.npcScenes.current[0]?.phase, "talking");
    assert.deepEqual(dispute.npcScenes.events[0]?.lines?.map(({ name }) => name), ["张衡", "陆照秋"]);
    assert.deepEqual(dispute.npcScenes.events.at(-1)?.lines?.map(({ name }) => name), ["沈栖迟", "顾见川"]);
    const initial = act(game, id, { kind: "wait" });
    roundOne = initial.game.npcScenes;
    const round = roundOne.events.at(-1);
    assert.equal(roundOne.current[0]?.phase, "fighting");
    assert.deepEqual(round?.initiative, [{ name: "顾见川", roll: 18, total: 18 }, { name: "沈栖迟", roll: 7, total: 8 }]);
    assert.deepEqual(round?.attacks?.map(({ actor, hit, remaining }) => [actor, hit, remaining]), [
      ["顾见川", true, 4], ["沈栖迟", false, 6],
    ]);
    assert.deepEqual(game.resolveAction(id, initial.actionId).game.npcScenes, roundOne);
    assert.deepEqual(dice, [20]);
  }
  using reopened = openGame(database, undefined, undefined, roll);
  assert.deepEqual(reopened.getGame(id).npcScenes, roundOne);
  const final = act(reopened, id, { kind: "wait" }).game.npcScenes;
  assert.equal(final.current[0]?.phase, "closed");
  assert.match(final.events.at(-1)?.narrative ?? "", /顾见川一方占上风/);
  assert.deepEqual(final.events.at(-1)?.attacks?.map(({ actor, damage }) => [actor, damage]), [["顾见川", 4]]);
  assert.deepEqual(dice, []);
  assert.deepEqual(reopened.replayGame(id).npcScenes, { current: [], events: [] });
});

test("离场交涉只进入亲历 NPC 的记忆，玩家到了现场才能调停", async () => {
  using game = openGame(":memory:", () => 17, undefined, () => 12);
  const id = game.startCity("grail-03", undefined, "shanghai").id;
  act(game, id, { kind: "wait" });
  act(game, id, { kind: "wait" });
  const remote = act(game, id, { kind: "respond" }).game;
  assert.equal(remote.scene, "四川路桥");
  assert(remote.npcScenes.events.every(({ label }) => label === "值守交接"));
  assert.doesNotMatch(JSON.stringify(game.dmContext(id).npcActivity), /结界交涉/);
  const { context } = game.prepareDialogue(id, "rival", { text: "刚才谈了什么？", requestId: "remote-npc-scene" });
  assert.match(JSON.stringify(context?.observations), /隔着结界交涉/);
  assert.doesNotMatch(JSON.stringify(context?.observations), /顾见川/);
  const witness = game.prepareDialogue(id, "witness", { text: "刚才谈了什么？", requestId: "remote-witness-scene" });
  assert.doesNotMatch(JSON.stringify(witness.context?.observations), /隔着结界交涉/);
  assert.throws(() => game.prepareAction(id, { kind: "mediate-npcs", sceneId: "ward-dispute" }), /没有可调停/);

  const offstageFight = act(game, id, { kind: "wait" }).game;
  assert(!offstageFight.npcScenes.events.some(({ attacks }) => attacks));
  const afterFight = game.prepareDialogue(id, "rival", { text: "你们为什么交手？", requestId: "remote-first-round" });
  assert.match(JSON.stringify(afterFight.context?.observations), /使魔交战，第 1 轮/);

  const reached = act(game, id, { kind: "move", locationId: "zhapu" }).game;
  assert.equal(reached.npcScenes.current[0]?.phase, "fighting");
  assert.equal(reached.npcScenes.current[0]?.canMediate, true);
  assert.deepEqual(reached.npcScenes.events.filter(({ label }) => label === "结界节点争执").map(({ round }) => round), [2]);
  const app = createApp(game, {
    async complete(input) {
      assert.equal(input.task, "player-action");
      const { options, text } = input.context as { text: string; options: { id: string; check: object }[] };
      const mediation = options.find(({ id }) => id === "mediate-npcs:ward-dispute");
      assert(mediation);
      return {
        output: { status: "ready", actions: [{
          choice: mediation.id, check: mediation.check, evidence: text, constraints: [],
          execution: { intent: "attempt", conditions: [] },
        }] },
        tokens: 0,
      };
    },
  });
  const preview = await app(new Request(`http://localhost/api/games/${id}/prepare`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "我出面劝双方收回使魔，停战。" }),
  }));
  assert.equal(preview.status, 200);
  const { id: actionId } = await preview.json() as { id: string };
  const settlement = game.resolveAction(id, actionId);
  assert.equal(settlement.check?.difficulty, 13);
  assert.equal(settlement.game.npcScenes.current[0]?.relationship, "停战");
  assert.equal(settlement.game.npcScenes.events.filter(({ attacks }) => attacks).length, 1);
});

test("双方选择低强度观察时能自行停战", () => {
  using game = openGame(":memory:", undefined, undefined, () => { throw new Error("停战时不应开始战斗。"); });
  const { id } = game.startCity("grail-03", undefined, "shanghai");
  act(game, id, { kind: "wait" });
  game.resolveAction(id, game.prepareAction(id, { kind: "move", locationId: "zhapu" }).id, "invite", "observe");
  act(game, id, { kind: "respond" });
  const result = game.resolveAction(id, game.prepareAction(id, { kind: "wait" }).id, "invite", "observe");
  assert.equal(result.game.npcScenes.current[0]?.relationship, "停战");
  assert.equal(result.game.npcScenes.current[0]?.phase, "closed");
  assert.match(result.game.npcScenes.events.at(-1)?.narrative ?? "", /双方暂时停战/);
});
