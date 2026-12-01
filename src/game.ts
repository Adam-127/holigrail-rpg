import { randomInt, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { campaignView } from "./campaign.ts";
import { confirmCharacter, summon } from "./characters.ts";
import type { CharacterSummon } from "./characters.ts";
import { cityOpening } from "./cities.ts";
import { dmHistory, dmRelationshipHistory, npcContext, openingDossier } from "./model-context.ts";
import type { SavedAction } from "./model-context.ts";
import { RuleError, availableActions, contenderCanAct, prepareAction, rivalCanAct, rivalCanFollowUp, settleAction } from "./rules.ts";
import type { ActionIntent, ActionLog, ActionPreview, CheckProposal, PatrolMove, PlayerIntent, PreparedAction, RivalMove, SceneState } from "./rules.ts";
import { demo } from "./scenario.ts";
import type { Actor, CityLocation, Clue, Scenario } from "./scenario.ts";

const schemaVersion = 2;

interface Opening {
  scenario: Scenario;
  character: CharacterSummon | null;
}

interface Save {
  schemaVersion: typeof schemaVersion;
  opening: Opening;
  state: SceneState;
  pending: (PreparedAction & { playerInput?: string })[];
  history: SavedAction[];
  metrics: GameMetrics;
}

type LegacySave = Omit<Save, "schemaVersion" | "opening" | "state" | "metrics"> & {
  schemaVersion: 1;
  scenario?: Scenario;
  character?: CharacterSummon;
  state: Pick<SceneState, "version" | "turn" | "clueIds"> & Partial<SceneState>;
  metrics?: GameMetrics;
};

interface GameMetrics {
  startedAt: number;
  endedAt: number | null;
  modelCalls: number;
  modelWaitMs: number;
  modelTokens: number;
}

interface CityRunView {
  seed: string;
  current: CityLocation;
  locations: readonly CityLocation[];
  rivals: { id: string; name: string; status: string }[];
  campaign: ReturnType<typeof campaignView>;
}

export interface GameView {
  id: string;
  schemaVersion: number;
  version: number;
  turn: number;
  city: string;
  scene: string;
  opening: string;
  dossier: ReturnType<typeof openingDossier>;
  player: Actor;
  servant: Scenario["servant"];
  servantAssistAvailable: boolean;
  character: CharacterSummon | null;
  cityRun: CityRunView | null;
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

function initialState(scenario: Scenario): SceneState {
  return {
    version: 0, turn: 0, clueIds: [], triedSources: [], contact: "watching",
    commandSeals: scenario.startingCommandSeals, triedOffers: [], pact: null, ending: null,
    locationId: scenario.cityPlan?.startLocationId,
  };
}

function initialMetrics(): GameMetrics {
  return { startedAt: Date.now(), endedAt: null, modelCalls: 0, modelWaitMs: 0, modelTokens: 0 };
}

function readSnapshot(snapshot: string): Save {
  const save = JSON.parse(snapshot) as Save | LegacySave;
  if (save.schemaVersion === schemaVersion) return save;
  if (save.schemaVersion === 1) {
    const { scenario = demo, character, state, pending, history, metrics } = save;
    const triedSources = state.triedSources ?? scenario.sources
      .filter(({ label }) => history.some((entry) => entry.label === label
        && entry.events.some(({ kind }) => kind === "clue-discovered" || kind === "clue-missed")))
      .map(({ id }) => id);
    return {
      schemaVersion,
      opening: { scenario, character: character ?? null },
      state: { ...initialState(scenario), ...state, triedSources },
      pending, history, metrics: metrics ?? initialMetrics(),
    };
  }
  throw new Error("当前程序无法读取此版本的存档。");
}

function visibleCity(scenario: Scenario, state: SceneState): CityRunView | null {
  const plan = scenario.cityPlan;
  if (!plan) return null;
  const current = plan.locations.find(({ id }) => id === (state.locationId ?? plan.startLocationId));
  if (!current) throw new Error("存档中的城市地点无效。");
  const rivals: CityRunView["rivals"] = [];
  if (state.contact !== "watching") {
    const status = state.rivalTruce ? "短暂停战" : state.contact === "offered" ? "已发出邀约" : "已接触";
    rivals.push({ id: scenario.rival.id, name: scenario.rival.name, status });
  }
  const patrol = plan.locations.find(({ id }) => id === state.patrolLocationId);
  if (patrol) rivals.push({ id: plan.contender.id, name: plan.contender.name, status: `使魔在${patrol.name}巡守` });
  return { seed: plan.seed, current, locations: plan.locations, rivals, campaign: campaignView(scenario, state) };
}

function publicAction({ actionId, actorId, label, turn, check, events, narration, causedBy }: SavedAction): ActionLog {
  return {
    actionId, actorId, label, turn, check, events,
    ...(narration === undefined ? {} : { narration }),
    ...(causedBy === undefined ? {} : { causedBy }),
  };
}

function publicGame(id: string, save: Save): GameView {
  const { scenario, character } = save.opening;
  const { state } = save;
  const cityRun = visibleCity(scenario, state);
  return {
    id,
    schemaVersion: save.schemaVersion,
    version: save.state.version,
    turn: save.state.turn,
    city: scenario.city,
    scene: cityRun?.current.name ?? scenario.scene,
    opening: scenario.opening,
    dossier: openingDossier(scenario, character?.card.background),
    player: structuredClone(scenario.player),
    servant: { ...scenario.servant },
    servantAssistAvailable: Boolean(scenario.servant.assistSkills?.length) && !state.servantAssisted,
    character,
    cityRun,
    actions: availableActions(scenario, state),
    clues: scenario.clues.filter((clue) => state.clueIds.includes(clue.id)).map((clue) => ({ ...clue })),
    history: save.history.map(publicAction),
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
  const readAll = database.prepare("SELECT id, snapshot FROM game_saves ORDER BY rowid DESC");
  const update = database.prepare("UPDATE game_saves SET snapshot = ? WHERE id = ?");

  function load(id: string): Save {
    const row = read.get(id);
    if (typeof row?.snapshot !== "string") throw new RuleError("not-found", "找不到这场游戏。");
    return readSnapshot(row.snapshot);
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

  function createSave(opening: Opening): GameView {
    const id = randomUUID();
    const { scenario } = opening;
    const save: Save = {
      schemaVersion,
      opening: structuredClone(opening),
      state: initialState(scenario),
      pending: [],
      history: [],
      metrics: initialMetrics(),
    };
    insert.run(id, JSON.stringify(save));
    return publicGame(id, save);
  }

  function createCharacterSave(scenario: Scenario, input: unknown): GameView {
    const card = confirmCharacter(input);
    const { servant, character } = summon(card);
    const player = {
      id: scenario.player.id,
      name: card.name,
      attributes: card.attributes,
      trainedSkills: card.trainedSkills,
    };
    const opening = scenario.cityPlan
      ? `御主${player.name}与英灵${servant.name}来到${scenario.cityPlan.area ?? "河岸"}。${scenario.opening}`
      : `夜色里，御主${player.name}与英灵${servant.name}循着异常的借阅记录来到河畔。另一位御主也在寻找圣杯。`;
    return createSave({ scenario: { ...scenario, player, servant, opening }, character });
  }

  function recordAction(save: Save, log: ActionLog, playerInput?: string) {
    const { scenario } = save.opening;
    const scene = visibleCity(scenario, save.state)?.current.name ?? scenario.scene;
    save.history.push({ ...log, scene, playerInput });
  }

  function resolveOpponent(save: Save, actorId: string, intent: ActionIntent, causedBy: string) {
    const { scenario } = save.opening;
    const prepared = prepareAction(scenario, save.state, actorId, intent, randomUUID());
    const response = settleAction(scenario, save.state, prepared, roll);
    save.state = response.state;
    recordAction(save, { ...response.log, causedBy });
  }

  return {
    startDemo(): GameView {
      return createSave({ scenario: openingScenario, character: null });
    },
    startWithCharacter(input: unknown): GameView {
      return createCharacterSave(openingScenario, input);
    },
    startCity(seed: unknown, character?: unknown, city: unknown = "shanghai"): GameView {
      const scenario = cityOpening(openingScenario, seed, city);
      return character === undefined ? createSave({ scenario, character: null }) : createCharacterSave(scenario, character);
    },
    getGame(id: string): GameView {
      return publicGame(id, load(id));
    },
    dmContext(id: string, actionId?: string) {
      const save = load(id);
      const { scenario, character } = save.opening;
      const before = actionId === undefined ? save.history.length : save.history.findIndex((entry) => entry.actionId === actionId);
      if (before < 0) throw new RuleError("not-found", "找不到这项已结算的行动。");
      const action = save.history[before];
      const turn = action?.turn ?? save.state.turn;
      const currentScene = turn === save.state.turn ? visibleCity(scenario, save.state)?.current.name : undefined;
      return {
        dossier: openingDossier(scenario, character?.card.background),
        scene: action?.scene ?? currentScene ?? (scenario.cityPlan ? undefined : scenario.scene),
        turn,
        playerInput: action?.playerInput,
        history: dmHistory(save.history, before),
        relationshipEvents: dmRelationshipHistory(save.history, before),
      };
    },
    listGames() {
      return readAll.all().map((row) => {
        if (typeof row.id !== "string") return null;
        const unavailable = { id: row.id, unavailable: true };
        if (typeof row.snapshot !== "string") return unavailable;
        try {
          const { opening: { scenario }, state } = readSnapshot(row.snapshot);
          const scene = visibleCity(scenario, state)?.current.name ?? scenario.scene;
          return {
            id: row.id, city: scenario.city, scene,
            playerName: scenario.player.name, servantName: scenario.servant.name,
            turn: state.turn, ending: state.ending,
          };
        } catch {
          return unavailable;
        }
      }).filter((entry) => entry !== null);
    },
    replayGame(id: string): GameView {
      return createSave(load(id).opening);
    },
    prepareAction(id: string, intent: PlayerIntent, expectedVersion?: number, proposal?: CheckProposal | null, playerInput?: string): ActionPreview {
      return transact(id, (save) => {
        if (expectedVersion !== undefined && save.state.version !== expectedVersion) {
          throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
        }
        const { scenario } = save.opening;
        const { state } = save;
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
        save.pending = [...save.pending.slice(-15), { ...prepared, playerInput }];
        return prepared.preview;
      });
    },
    opponentOpportunities(id: string, actionId: string) {
      const save = load(id);
      const pending = save.pending.find((entry) => entry.preview.id === actionId);
      const { scenario } = save.opening;
      if (!pending || pending.baseVersion !== save.state.version) {
        return { rival: null, contender: null };
      }
      // 预判是否有出手机会。发给模型的情报仍取自已结算的存档。
      const lowRoll = settleAction(scenario, save.state, pending, () => 1).state;
      const possible = [lowRoll];
      if (pending.preview.check) possible.push(settleAction(scenario, save.state, pending, () => 20).state);
      const turn = lowRoll.turn;
      const followUp = possible.some((state) => rivalCanFollowUp(scenario, state));
      const rival = possible.some((state) => rivalCanAct(state)) || followUp ? {
        ...npcContext(save.history, scenario.rival),
        motive: scenario.rival.motive,
        known: followUp ? "你先前提出过会面，可以传达新的接触条件。"
          : `你的使魔在${scenario.cityPlan?.area ?? "河岸"}发现了另一名御主，你暂时无法确定其意图。`,
        resources: "可以派出一只使魔，也可以托人带去便笺。",
        turn,
        options: [
          { id: "invite", label: followUp ? "托传信人送来新的条件" : "递便笺，请对方会面" },
          { id: "pressure", label: followUp ? "派使魔亲自传达新的条件" : "让使魔要求对方现身谈条件" },
        ] as const,
      } : null;
      const other = scenario.cityPlan?.contender;
      const moving = save.state.patrolLocationId && other?.goal === "survey";
      const target = scenario.cityPlan?.locations.find(({ id: siteId }) => siteId === (moving ? other.followLocationId : other?.searchLocationId));
      const contender = other && target && possible.some((state) => contenderCanAct(scenario, state)) ? {
        ...npcContext(save.history, other),
        motive: other.goal === "guard" ? "守住已发现的结界节点" : "沿着自己发现的魔力回响追查下一个节点",
        known: `当前可在${target.name}部署使魔，其他阵营的调查进展未知。`,
        resources: "可以集中使魔强化巡守，也可以保持低强度观察。",
        turn,
        options: [
          { id: "secure", label: "集中使魔，强化巡守" },
          { id: "observe", label: "以较少的使魔观察节点" },
        ] as const,
      } : null;
      return { rival, contender };
    },
    resolveAction(id: string, actionId: string, rivalMove?: RivalMove, patrolMove?: PatrolMove): ActionResult {
      return transact(id, (save) => {
        const previous = save.history.find((entry) => entry.actionId === actionId);
        if (previous) return { ...publicAction(previous), game: publicGame(id, save) };

        const prepared = save.pending.find((entry) => entry.preview.id === actionId);
        if (!prepared) {
          const preparedVersion = /^(\d+)\./.exec(actionId)?.[1];
          if (preparedVersion !== undefined && Number(preparedVersion) < save.state.version) {
            throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
          }
          throw new RuleError("not-found", "找不到这项已准备的行动，请重新准备。");
        }
        const { scenario } = save.opening;
        const result = settleAction(scenario, save.state, prepared, roll);
        save.state = result.state;
        recordAction(save, result.log, prepared.playerInput);
        save.pending = [];
        if (rivalCanAct(save.state)) {
          resolveOpponent(save, scenario.rival.id, { kind: "rival-contact", move: rivalMove ?? "invite" }, actionId);
        } else if (rivalCanFollowUp(scenario, save.state)) {
          resolveOpponent(save, scenario.rival.id, { kind: "rival-follow-up", move: rivalMove }, actionId);
        }
        const contender = scenario.cityPlan?.contender;
        if (contender && contenderCanAct(scenario, save.state)) {
          const move = patrolMove ?? (contender.goal === "guard" ? "secure" : "observe");
          resolveOpponent(save, contender.id, { kind: "contender-patrol", move }, actionId);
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
