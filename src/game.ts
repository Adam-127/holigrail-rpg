import { randomInt, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { RuleError, availableActions, prepareAction, rivalCanAct, settleAction } from "./rules.ts";
import type { ActionLog, ActionPreview, CheckProposal, PlayerIntent, PreparedAction, RivalMove, SceneState } from "./rules.ts";
import { demo } from "./scenario.ts";
import type { Actor, Clue, Scenario } from "./scenario.ts";

const schemaVersion = 1;

interface Save {
  schemaVersion: typeof schemaVersion;
  scenario: Scenario;
  state: SceneState;
  pending: PreparedAction[];
  history: ActionLog[];
  metrics: GameMetrics;
}

interface GameMetrics {
  startedAt: number;
  endedAt: number | null;
  modelCalls: number;
  modelWaitMs: number;
  modelTokens: number;
}

export interface GameView {
  id: string;
  schemaVersion: number;
  version: number;
  turn: number;
  city: string;
  scene: string;
  opening: string;
  player: Actor;
  servant: { name: string; className: string; ability: string };
  actions: ReturnType<typeof availableActions>;
  clues: Clue[];
  history: ActionLog[];
  ending: SceneState["ending"];
  commandSeals: number;
  pact: SceneState["pact"];
  metrics: GameMetrics;
}

export interface ActionResult extends ActionLog {
  game: GameView;
}

function publicGame(id: string, save: Save): GameView {
  const { scenario, state } = save;
  return {
    id,
    schemaVersion: save.schemaVersion,
    version: save.state.version,
    turn: save.state.turn,
    city: scenario.city,
    scene: scenario.scene,
    opening: scenario.opening,
    player: structuredClone(scenario.player),
    servant: { ...scenario.servant },
    actions: availableActions(scenario, state),
    clues: scenario.clues.filter((clue) => state.clueIds.includes(clue.id)).map((clue) => ({ ...clue })),
    history: save.history,
    ending: save.state.ending,
    commandSeals: save.state.commandSeals,
    pact: save.state.pact,
    metrics: save.metrics,
  };
}

export function openGame(
  databasePath: string,
  roll: () => number = () => randomInt(1, 21),
  openingScenario: Scenario = demo,
) {
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS game_saves (
      id TEXT PRIMARY KEY,
      snapshot TEXT NOT NULL
    );
  `);
  const insert = database.prepare("INSERT INTO game_saves (id, snapshot) VALUES (?, ?)");
  const read = database.prepare("SELECT snapshot FROM game_saves WHERE id = ?");
  const update = database.prepare("UPDATE game_saves SET snapshot = ? WHERE id = ?");

  function load(id: string): Save {
    const row = read.get(id);
    if (typeof row?.snapshot !== "string") throw new RuleError("not-found", "找不到这场游戏。");
    const save = JSON.parse(row.snapshot) as Save;
    if (save.schemaVersion !== schemaVersion) throw new Error("当前程序无法读取此版本的存档。");
    save.scenario ??= demo;
    return save;
  }

  function transact<T>(id: string, apply: (save: Save) => T): T {
    database.exec("BEGIN IMMEDIATE");
    try {
      const save = load(id);
      const result = apply(save);
      update.run(JSON.stringify(save), id);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    startDemo(): GameView {
      const id = randomUUID();
      const save: Save = {
        schemaVersion,
        scenario: structuredClone(openingScenario),
        state: {
          version: 0, turn: 0, clueIds: [], triedSources: [], contact: "watching",
          commandSeals: openingScenario.startingCommandSeals, triedOffers: [], pact: null, ending: null,
        },
        pending: [],
        history: [],
        metrics: { startedAt: Date.now(), endedAt: null, modelCalls: 0, modelWaitMs: 0, modelTokens: 0 },
      };
      insert.run(id, JSON.stringify(save));
      return publicGame(id, save);
    },
    getGame(id: string): GameView {
      return publicGame(id, load(id));
    },
    prepareAction(id: string, intent: PlayerIntent, expectedVersion?: number, proposal?: CheckProposal | null): ActionPreview {
      return transact(id, (save) => {
        if (expectedVersion !== undefined && save.state.version !== expectedVersion) {
          throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
        }
        const { scenario, state } = save;
        const prepared = prepareAction(scenario, state, scenario.player.id, intent, `${state.version}.${randomUUID()}`);
        if (proposal !== undefined) {
          const check = prepared.preview.check;
          if (proposal === null ? check !== null : !check
            || proposal.ability !== check.ability || proposal.skill !== check.skill
            || !Number.isInteger(proposal.difficulty) || Math.abs(proposal.difficulty - check.difficulty) > 2) {
            throw new RuleError("invalid-action", "DM 提议的检定超出此行动的规则范围，请重新描述或选择行动。");
          }
          if (check && proposal) check.difficulty = proposal.difficulty;
        }
        save.pending = [...save.pending.slice(-15), prepared];
        return prepared.preview;
      });
    },
    rivalOpportunity(id: string, actionId: string) {
      const save = load(id);
      const pending = save.pending.find((entry) => entry.preview.id === actionId);
      if (!pending || pending.baseVersion !== save.state.version || pending.intent.kind === "withdraw") return null;
      const turn = save.state.turn + pending.preview.timeCost;
      if (!rivalCanAct(save.state, turn)) return null;
      return {
        name: save.scenario.rival.name,
        motive: save.scenario.rival.motive,
        known: "你的使魔在河岸发现了另一名御主，你暂时无法确定其意图。",
        resources: "可以派出一只使魔，也可以托人带去便笺。",
        turn,
        options: [
          { id: "invite", label: "递便笺，请对方会面" },
          { id: "pressure", label: "让使魔要求对方现身谈条件" },
        ],
      };
    },
    resolveAction(id: string, actionId: string, rivalMove: RivalMove = "invite"): ActionResult {
      return transact(id, (save) => {
        const previous = save.history.find((entry) => entry.actionId === actionId);
        if (previous) return { ...previous, game: publicGame(id, save) };

        const prepared = save.pending.find((entry) => entry.preview.id === actionId);
        if (!prepared) {
          const preparedVersion = /^(\d+)\./.exec(actionId)?.[1];
          if (preparedVersion !== undefined && Number(preparedVersion) < save.state.version) {
            throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
          }
          throw new RuleError("not-found", "找不到这项已准备的行动，请重新准备。");
        }
        const { scenario } = save;
        const result = settleAction(scenario, save.state, prepared, roll);
        save.state = result.state;
        save.history.push(result.log);
        save.pending = [];
        if (rivalCanAct(save.state)) {
          const rival = prepareAction(scenario, save.state, scenario.rival.id, { kind: "rival-contact", move: rivalMove }, randomUUID());
          const response = settleAction(scenario, save.state, rival, roll);
          save.state = response.state;
          save.history.push({ ...response.log, causedBy: actionId });
        }
        if (save.state.ending) save.metrics.endedAt = Date.now();
        return { ...result.log, game: publicGame(id, save) };
      });
    },
    recordModelCall(id: string, elapsedMs: number, tokens: number) {
      transact(id, (save) => {
        save.metrics.modelCalls += 1;
        save.metrics.modelWaitMs += elapsedMs;
        save.metrics.modelTokens += tokens;
      });
    },
    saveNarration(id: string, actionId: string, narrative: string): string {
      return transact(id, (save) => {
        const entry = save.history.find((action) => action.actionId === actionId);
        if (!entry) throw new RuleError("not-found", "找不到这项已结算的行动。");
        entry.narration ??= narrative;
        return entry.narration;
      });
    },
    [Symbol.dispose]() {
      database.close();
    },
  };
}
