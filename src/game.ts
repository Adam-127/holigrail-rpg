import { randomInt, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { campaignView } from "./campaign.ts";
import { buildCharacter } from "./characters.ts";
import type { CharacterSummon } from "./characters.ts";
import { cityOpening } from "./cities.ts";
import { dialogueAction, dialogueContext, dialoguePeople, dialogueTopics, hiddenDialogueTerms } from "./dialogue.ts";
import type { DialogueEntry, DialogueInput } from "./dialogue.ts";
import { dmHistory, dmRelationshipHistory, npcContext, openingDossier } from "./model-context.ts";
import type { SavedAction } from "./model-context.ts";
import { advanceNpcScenes, npcSceneObservations, npcSceneView } from "./npc-scenes.ts";
import { RuleError, availableActions, canImprovise, contenderCanAct, prepareAction, rivalCanAct, rivalCanFollowUp, settleAction } from "./rules.ts";
import type { ActionIntent, ActionInterpretation, ActionLog, ActionPreview, CheckProposal, PatrolMove, PlayerIntent, PreparedAction, RivalMove, SceneState } from "./rules.ts";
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
  dialogue?: DialogueEntry[];
  openingPresentation?: { narrative: string; suggestions: string[] };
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
  openingNarrative?: string;
  openingChoices?: string[];
  dossier: ReturnType<typeof openingDossier>;
  player: Actor;
  servant: Scenario["servant"];
  servantAssistAvailable: boolean;
  character: CharacterSummon | null;
  cityRun: CityRunView | null;
  actions: ReturnType<typeof availableActions>;
  canImprovise: boolean;
  clues: Clue[];
  history: ActionLog[];
  people: ReturnType<typeof dialoguePeople>;
  npcScenes: ReturnType<typeof npcSceneView>;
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

function publicAction({ actionId, actorId, label, turn, check, events, narration, causedBy, receipt }: SavedAction): ActionLog {
  return {
    actionId, actorId, label, turn, check, events,
    ...(narration === undefined ? {} : { narration }),
    ...(causedBy === undefined ? {} : { causedBy }),
    ...(receipt === undefined ? {} : { receipt: {
      intent: receipt.intent, baseVersion: receipt.baseVersion,
      timeCost: receipt.timeCost, timeSpent: receipt.timeSpent, sealsSpent: receipt.sealsSpent, baseDifficulty: receipt.baseDifficulty,
      ...(receipt.targetActorId ? { targetActorId: receipt.targetActorId } : {}),
    } }),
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
    openingNarrative: save.openingPresentation?.narrative,
    openingChoices: save.openingPresentation?.suggestions,
    dossier: openingDossier(scenario, character?.card.background),
    player: structuredClone(scenario.player),
    servant: { ...scenario.servant },
    servantAssistAvailable: Boolean(scenario.servant.assistSkills?.length) && !state.servantAssisted,
    character,
    cityRun,
    actions: availableActions(scenario, state),
    canImprovise: canImprovise(scenario, state),
    clues: scenario.clues.filter((clue) => state.clueIds.includes(clue.id)).map((clue) => ({ ...clue })),
    history: save.history.map(publicAction),
    people: dialoguePeople(scenario, state, save.dialogue ?? []),
    npcScenes: npcSceneView(scenario, state),
    ending: save.state.ending,
    commandSeals: save.state.commandSeals,
    pact: save.state.pact,
    metrics: save.metrics,
  };
}

function dialogueRoom(save: Save, actorId: string) {
  const { state, opening: { scenario } } = save;
  const entries = save.dialogue ?? [];
  const person = dialoguePeople(scenario, state, entries).find(({ id }) => id === actorId);
  if (!person) throw new RuleError("not-found", "当前没有这位可接触的人物。");
  return {
    person,
    history: entries.filter((entry) => entry.actorId === actorId),
    topics: person.canSpeak ? dialogueTopics : [],
    actions: availableActions(scenario, state).filter(({ intent }) => dialogueAction(actorId, scenario, state, intent)),
  };
}

function findExchange(save: Save, actorId: string, input: DialogueInput) {
  const entry = save.dialogue?.find(({ requestId }) => requestId === input.requestId);
  if (entry && (entry.actorId !== actorId || entry.text !== input.text || entry.topic !== input.topic)) {
    throw new RuleError("invalid-action", "这条对话编号已经用于其他内容。");
  }
  return entry;
}

export function openGame(
  databasePath: string,
  roll: () => number = () => randomInt(1, 21),
  openingScenario: Scenario = demo,
  npcRoll: () => number = () => randomInt(1, 21),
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

  function createSave(opening: Opening, openingPresentation?: Save["openingPresentation"]): GameView {
    const id = randomUUID();
    const { scenario } = opening;
    const save: Save = {
      schemaVersion,
      opening: structuredClone(opening),
      state: initialState(scenario),
      pending: [],
      history: [],
      metrics: initialMetrics(),
      openingPresentation,
    };
    insert.run(id, JSON.stringify(save));
    return publicGame(id, save);
  }

  function createCharacterSave(scenario: Scenario, input: unknown): GameView {
    const { servant, character } = buildCharacter(input);
    const { card } = character;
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
    openingContext(id: string) {
      const save = load(id);
      const { openingPresentation, opening: { scenario, character } } = save;
      const state = initialState(scenario);
      const opportunities = availableActions(scenario, state).filter(({ intent }) => intent.kind === "investigate" || intent.kind === "move");
      const context = {
        city: scenario.city, scene: scenario.scene, premise: scenario.background ?? scenario.opening,
        canonicalOpening: scenario.opening,
        player: { name: scenario.player.name, background: character?.card.background ?? scenario.playerBackground },
        servant: { name: scenario.servant.name, className: scenario.servant.className, background: scenario.servant.background },
        sceneSlice: {
          people: dialoguePeople(scenario, state, []).map(({ id: actorId, name, title }) => ({ id: actorId, name, title })),
          availableInvestigations: opportunities.filter(({ intent }) => intent.kind === "investigate"),
          availableExits: opportunities.filter(({ intent }) => intent.kind === "move"),
        },
      };
      const contender = scenario.cityPlan?.contender;
      return {
        openingPresentation, context, opportunities,
        hidden: [scenario.rival.name, ...(contender ? [contender.name] : []), ...hiddenDialogueTerms(scenario, state.clueIds)],
      };
    },
    saveOpening(id: string, narrative: string, suggestions: string[]) {
      return transact(id, (save) => save.openingPresentation ??= { narrative, suggestions });
    },
    getDialogue(id: string, actorId: string) {
      return dialogueRoom(load(id), actorId);
    },
    prepareDialogue(id: string, actorId: string, input: DialogueInput) {
      const save = load(id);
      const { state, opening: { scenario } } = save;
      const room = dialogueRoom(save, actorId);
      if (findExchange(save, actorId, input)) return { room } as const;
      if (!room.person.canSpeak) throw new RuleError("invalid-action", "目前无法与这位人物继续对话。");
      const context = dialogueContext(scenario, state, room.history, save.history, actorId, input);
      if (!context) throw new RuleError("not-found", "当前没有这位可接触的人物。");
      return {
        context, version: state.version, exchangeCount: room.history.length,
        hidden: hiddenDialogueTerms(scenario, context.knownClues.map(({ id }) => id)),
      } as const;
    },
    saveDialogue(
      id: string, actorId: string, input: DialogueInput, version: number, exchangeCount: number,
      said: Pick<DialogueEntry, "reply" | "source">,
    ) {
      return transact(id, (save) => {
        if (findExchange(save, actorId, input)) return dialogueRoom(save, actorId);
        if (save.state.version !== version) {
          throw new RuleError("stale-action", "人物状态或对话已变化，请查看最新记录后再发送。");
        }
        const room = dialogueRoom(save, actorId);
        if (!room.person.canSpeak || room.history.length !== exchangeCount) {
          throw new RuleError("stale-action", "人物状态或对话已变化，请查看最新记录后再发送。");
        }
        const { scenario } = save.opening;
        const scene = visibleCity(scenario, save.state)?.current.name ?? scenario.scene;
        (save.dialogue ??= []).push({ ...input, actorId, scene, turn: save.state.turn, version, ...said });
        return dialogueRoom(save, actorId);
      });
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
        recentDialogue: (save.dialogue ?? []).filter(({ version }) => !action || version <= (action.receipt?.baseVersion ?? -1))
          .slice(-6).map(({ actorId, turn: when, text, reply }) => ({ actorId, turn: when, text, reply })),
        npcActivity: npcSceneObservations(scenario, save.state)
          .filter((entry) => !action || entry.turn <= action.turn - (action.receipt?.timeSpent ?? 0)).slice(-6),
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
      const { opening, openingPresentation } = load(id);
      return createSave(opening, openingPresentation);
    },
    prepareAction(
      id: string, intent: PlayerIntent, expectedVersion?: number, proposal?: CheckProposal | null,
      submission?: { text?: string; interpretation?: ActionInterpretation; targetActorId?: string },
    ): ActionPreview {
      return transact(id, (save) => {
        if (expectedVersion !== undefined && save.state.version !== expectedVersion) {
          throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
        }
        const { scenario } = save.opening;
        const { state } = save;
        const prepared = prepareAction(scenario, state, scenario.player.id, intent, `${state.version}.${randomUUID()}`);
        const { text, interpretation, targetActorId } = submission ?? {};
        if (targetActorId !== undefined) {
          if (!dialoguePeople(scenario, state, save.dialogue ?? []).some(({ id }) => id === targetActorId)
            || !dialogueAction(targetActorId, scenario, state, intent)) {
            throw new RuleError("invalid-action", "这项行动无法绑定到当前人物。");
          }
          prepared.preview.targetActorId = targetActorId;
        }
        if (proposal !== undefined) {
          const check = prepared.preview.check;
          if (proposal === null ? check !== null : !check
            || proposal.ability !== check.ability || proposal.skill !== check.skill
            || proposal.difficulty !== check.difficulty) {
            throw new RuleError("invalid-action", "DM 提议的属性、技能或难度与本地规则不符，请重新描述或选择行动。");
          }
        }
        if (interpretation) {
          if (prepared.preview.sealCost && !interpretation.explicitChoice && (!interpretation.evidence.includes("令咒")
            || /(?:不用|不使用|不要用|不花|不消耗|不献|不拿|别用|别花|不动|保留|(?:先|只)问).{0,8}令咒|令咒.{0,5}(?:不能|不要|不用|保留)/u.test(text ?? ""))) {
            throw new RuleError("invalid-action", "消耗令咒需要明确授权。可以换一种描述，或直接选择相应行动查看代价。");
          }
          prepared.preview.interpretation = interpretation;
        }
        save.pending = [...save.pending.slice(-15), { ...prepared, playerInput: text }];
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
      const ownDialogue = (actorId: string) => (save.dialogue ?? []).filter((entry) => entry.actorId === actorId)
        .slice(-4).map(({ turn: when, text, reply }) => ({ turn: when, text, reply }));
      const rival = possible.some((state) => rivalCanAct(state)) || followUp ? {
        ...npcContext(save.history, scenario.rival),
        npcActivity: npcSceneObservations(scenario, save.state, scenario.rival.id).slice(-6),
        conversations: ownDialogue(scenario.rival.id),
        rapport: save.state.rapport?.[scenario.rival.id],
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
        npcActivity: npcSceneObservations(scenario, save.state, other.id).slice(-6),
        conversations: ownDialogue(other.id),
        rapport: save.state.rapport?.[other.id],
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
        const before = save.state;
        const result = settleAction(scenario, before, prepared, roll);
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
        save.state.npcScenes = advanceNpcScenes(scenario, before, save.state, npcRoll);
        if (save.state.ending) save.metrics.endedAt = Date.now();
        return { ...publicAction(result.log), game: publicGame(id, save) };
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
