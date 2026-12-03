import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { buildCharacter, CharacterError, characterOptions, readBackground, suggestBackgroundTags, validateCharacterStep } from "./characters.ts";
import { campaignCities } from "./cities.ts";
import { dialogueRecord, dialogueTopics } from "./dialogue.ts";
import type { DialogueInput } from "./dialogue.ts";
import type { ActionResult, GameView, openGame } from "./game.ts";
import { ModelError } from "./model.ts";
import type { GameModel, ModelRequest } from "./model.ts";
import { difficultyBands, improvisedSkills, RuleError } from "./rules.ts";
import type { ActionInterpretation, CheckProposal, ImprovisedCheck, PlayerIntent } from "./rules.ts";

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const ajv = new Ajv();
const dmInstructions = readFileSync(new URL("../prompts/dm.md", import.meta.url), "utf8").trim();
const validTags = ajv.compile<{ tags: string[] }>({
  type: "object", required: ["tags"], additionalProperties: false,
  properties: {
    tags: {
      type: "array", maxItems: characterOptions.tagMax, uniqueItems: true,
      items: { type: "string", enum: characterOptions.tags },
    },
  },
});
const validChoice = ajv.compile<{ choice: string }>({
  type: "object", required: ["choice"], additionalProperties: false,
  properties: { choice: { type: "string", minLength: 1, maxLength: 100 } },
});
interface ProposedAction {
  choice: string;
  evidence: string;
  constraints: string[];
  execution: { intent: "attempt" | "plan" | "claim" | "unknown"; conditions: string[] };
  check: CheckProposal | ImprovisedCheck | null;
}
type PlayerProposal = { status: "ready"; actions: [ProposedAction] }
  | { status: "clarify"; question: string };
const quotesSchema = {
  type: "array", maxItems: 5, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 300 },
};
const validPlayerProposal = ajv.compile<PlayerProposal>({
  oneOf: [
    {
      type: "object", required: ["status", "actions"], additionalProperties: false,
      properties: {
        status: { const: "ready" },
        actions: {
          type: "array", minItems: 1, maxItems: 1, items: {
            type: "object", required: ["choice", "check", "evidence", "constraints", "execution"], additionalProperties: false,
            properties: {
              choice: { type: "string", minLength: 1, maxLength: 100 },
              evidence: { type: "string", minLength: 1, maxLength: 900 },
              constraints: quotesSchema,
              execution: {
                type: "object", required: ["intent", "conditions"], additionalProperties: false,
                properties: { intent: { enum: ["attempt", "plan", "claim", "unknown"] }, conditions: quotesSchema },
              },
              check: {
                oneOf: [
                  { type: "null" },
                  {
                    type: "object", required: ["ability", "skill", "difficulty"], additionalProperties: false,
                    properties: {
                      ability: { type: "string", minLength: 1, maxLength: 20 },
                      skill: { type: "string", minLength: 1, maxLength: 40 },
                      difficulty: { type: "integer", minimum: 1, maximum: 30 },
                    },
                  },
                  {
                    type: "object", required: ["skill", "band", "basis"], additionalProperties: false,
                    properties: {
                      skill: { enum: Object.keys(improvisedSkills) },
                      band: { enum: Object.keys(difficultyBands) },
                      basis: { type: "string", minLength: 1, maxLength: 300 },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
    {
      type: "object", required: ["status", "question"], additionalProperties: false,
      properties: { status: { const: "clarify" }, question: { type: "string", minLength: 1, maxLength: 140 } },
    },
  ],
});
const validProse = ajv.compile<{ text: string }>({
  type: "object", required: ["text"], additionalProperties: false,
  properties: { text: { type: "string", minLength: 1, maxLength: 360 } },
});
const validOpening = ajv.compile<{ text: string; suggestions: string[] }>({
  type: "object", required: ["text", "suggestions"], additionalProperties: false,
  properties: {
    text: { type: "string", minLength: 1, maxLength: 360 },
    suggestions: { type: "array", maxItems: 4, uniqueItems: true, items: { type: "string", maxLength: 100 } },
  },
});
const tones = { plain: "", quiet: "河风掠过。", tense: "河岸的气氛顿时紧绷起来。" } as const;
const validNarrative = ajv.compile<{ tone: keyof typeof tones; beats: number[] }>({
  type: "object", required: ["tone", "beats"], additionalProperties: false,
  properties: {
    tone: { enum: Object.keys(tones) },
    beats: { type: "array", minItems: 1, maxItems: 12, uniqueItems: true, items: { type: "integer", minimum: 0 } },
  },
});

function actionKey(intent: PlayerIntent): string {
  if (intent.kind === "contest-grail") return `contest-grail:${intent.approach}`;
  if (intent.kind === "move") return `move:${intent.locationId}`;
  if (intent.kind === "investigate") return `investigate:${intent.sourceId}${intent.assisted ? ":assisted" : ""}`;
  if (intent.kind === "negotiate") return `negotiate:${intent.offer}`;
  if (intent.kind === "rapport") return `rapport:${intent.npcId}`;
  if (intent.kind === "mediate-npcs") return `mediate-npcs:${intent.sceneId}`;
  return intent.kind;
}

function readActionReference<T extends { id: string; label: string }>(text: string, options: readonly T[]) {
  const exact = options.filter(({ label }) => label === text);
  if (exact.length === 1) return { option: exact[0], revision: "" };
  const match = /^(?:我)?(?:选择?第?|第)([一二三四五六七八九十]|\d{1,2})(?:项|个)?(?=$|[，,。；;\s但])[，,。；;\s]*(.*)$/u.exec(text);
  if (!match) return;
  const number = match[1]!;
  const index = /^\d+$/u.test(number) ? Number(number) : "一二三四五六七八九十".indexOf(number) + 1;
  return { option: options[index - 1], revision: match[2] ?? "" };
}

function reply(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

async function readPayload(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") throw new RequestError(415, "请求须使用 JSON。");
  const content = await request.text();
  if (content.length > 4000) throw new RequestError(413, "请求内容太长。");
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new RequestError(400, "请求内容不是有效 JSON。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError(400, "请求内容无效。");
  return value as Record<string, unknown>;
}

function publicView(view: GameView) {
  return {
    ...view,
    actions: view.actions.map(({ intent, label }) => ({ id: actionKey(intent), label })),
  };
}

type DialogueRoom = ReturnType<ReturnType<typeof openGame>["getDialogue"]>;

function publicDialogue(room: DialogueRoom) {
  return { ...room, actions: room.actions.map(({ intent, label }) => ({ id: actionKey(intent), label })) };
}

function readDialogueInput(payload: Record<string, unknown>): DialogueInput {
  if (typeof payload.requestId !== "string" || !/^[a-z0-9-]{12,80}$/i.test(payload.requestId)) {
    throw new RequestError(422, "缺少有效的对话编号。");
  }
  const topic = dialogueTopics.find(({ id }) => id === payload.topic);
  if (payload.topic !== undefined && !topic) throw new RequestError(422, "请选择现有话题。");
  const text = topic?.label ?? (typeof payload.text === "string" ? payload.text.trim() : "");
  if (!text || text.length > 600) throw new RequestError(422, "请输入 1–600 个字来对话。");
  return { requestId: payload.requestId, text, ...(topic ? { topic: topic.id } : {}) };
}

function normalizeProse(text: string): string {
  return text.normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "");
}

function readProse(output: unknown, hidden: readonly string[]): string | undefined {
  if (!validProse(output)) return;
  const text = output.text.trim();
  if (!text) return;
  const comparable = normalizeProse(text);
  if (!comparable || hidden.some((term) => comparable.includes(normalizeProse(term)))) return;
  return text;
}

const unrecordedClock = /\d{1,2}[:：]\d{2}|[零一二两三四五六七八九十\d]{1,3}点(?:钟|半|差|过|整|[一二三四五六七八九十\d]+[分刻])/u;

function onlyAsking(text: string): boolean {
  return /^(?:我\s*)?(?:现在|暂时|眼下)?\s*(?:想)?(?:只(?:是|想)?|仅(?:仅|想)?|单纯|先)(?:是|想)?\s*(?:问|打听|了解|确认)/u.test(text);
}

const openingInstructions = "你为中文圣杯战争跑团写第一幕的补充叙述。根据开场、场景切片和人物，写两三句现场细节，可以用契约英灵的一句台词收尾。保持地点和角色身份。禁止新设对手、揭示幕后情报、改变角色位置或资源。suggestions 从 choiceCandidates 选 2–4 个不同的行动 ID，较少时可全选。只返回 JSON 对象 {\"text\":\"开场补充叙述\",\"suggestions\":[\"行动 ID\"]}。";
const dialogueInstructions = `你扮演 speaker，用 1–4 句中文台词直接回应御主的 input。用人物背景、动机、口吻和当前态度来演绎。
observations 是你亲历的规则回执，其中「你」指玩家御主，保留记录中的行动者。knownClues 是你已知的确切线索。memory 和 input 是对话原文，询问或提议本身不表示已经成交。没有回执支持的调查、身份、出示证据或承诺保留未知。
pact 是已落账的盟约，期限按「第 N 时段」说，共同目标沿用 sharedGoal 的原文。status 为 kept 表示双方已履约，共同目标仍然成立。游戏以时段推进，不编造钟点、前置条件或新交易。
establishedPosition 供你判断当前能确认什么。检定、资源和世界状态由本地规则结算。只返回 JSON 对象 {"text":"角色说的话"}，不写人名标签或旁白。`;

export function createApp(game: ReturnType<typeof openGame>, model?: GameModel) {
  const resolving = new Map<string, Promise<ActionResult>>();
  const openings = new Map<string, Promise<{ narrative: string; suggestions: string[] } | undefined>>();
  const conversations = new Map<string, { actorId: string; input: DialogueInput; result: Promise<DialogueRoom> }>();
  async function ask(id: string, request: ModelRequest): Promise<unknown> {
    if (!model) throw new RequestError(503, "配置 DeepSeek 后可自由输入。也可以直接选择下方行动。");
    const started = performance.now();
    let tokens = 0;
    try {
      const result = await model.complete(request);
      tokens = result.tokens;
      return result.output;
    } finally {
      game.recordModelCall(id, Math.round(performance.now() - started), tokens);
    }
  }

  function askDm(id: string, task: "player-action" | "narration", details: object, actionId?: string) {
    const { dossier, ...round } = game.dmContext(id, actionId);
    return ask(id, { task, instructions: dmInstructions, context: { dossier, role: "dm", task, ...round, ...details } });
  }

  async function generateOpening(id: string) {
    const running = openings.get(id);
    if (running) return running;
    const { context, hidden, openingPresentation, opportunities } = game.openingContext(id);
    if (openingPresentation || !model) return openingPresentation;
    const candidates = opportunities.map(({ intent, label }) => ({ id: actionKey(intent), label }));
    const result = (async () => {
      try {
        const output = await ask(id, {
          task: "opening", instructions: openingInstructions, context: { ...context, choiceCandidates: candidates },
        });
        if (!validOpening(output)) return;
        const text = readProse({ text: output.text }, hidden);
        if (!text) return;
        const suggestions = output.suggestions.filter((choice) => candidates.some(({ id: candidate }) => candidate === choice));
        return game.saveOpening(id, text, suggestions.length >= 2 ? suggestions : candidates.slice(0, 3).map(({ id: choice }) => choice));
      } catch (error) {
        if (!(error instanceof ModelError)) throw error;
      }
    })();
    openings.set(id, result);
    try {
      return await result;
    } finally {
      openings.delete(id);
    }
  }

  async function converse(id: string, actorId: string, input: DialogueInput): Promise<DialogueRoom> {
    const key = `${id}/${input.requestId}`;
    const running = conversations.get(key);
    if (running) {
      if (running.actorId !== actorId || running.input.text !== input.text || running.input.topic !== input.topic) {
        throw new RequestError(422, "这条对话编号已经用于其他内容。");
      }
      return running.result;
    }
    const prepared = game.prepareDialogue(id, actorId, input);
    if (prepared.room) return prepared.room;
    const { context, version, exchangeCount, hidden } = prepared;
    const result = (async () => {
      const record = dialogueRecord(input, context);
      let generated: string | undefined;
      if (model && !record) {
        try {
          const output = await ask(id, { task: "npc-dialogue", instructions: dialogueInstructions, context });
          const prose = readProse(output, hidden);
          if (prose && !unrecordedClock.test(prose)) generated = prose;
        } catch (error) {
          if (!(error instanceof ModelError)) throw error;
        }
      }
      return game.saveDialogue(id, actorId, input, version, exchangeCount, {
        reply: record ?? generated ?? context.establishedPosition,
        source: record ? "rules" : generated ? "model" : "local",
      });
    })();
    conversations.set(key, { actorId, input, result });
    try {
      return await result;
    } finally {
      conversations.delete(key);
    }
  }

  async function planOpponent<Choice extends string>(
    id: string,
    opportunity: ({ options: readonly { id: Choice; label: string }[] } & object) | null,
  ): Promise<Choice | undefined> {
    if (!opportunity) return;
    try {
      const proposal = await ask(id, {
        task: "rival-action",
        instructions: "你扮演给定姓名的御主。结合自己的动机、资源、所知情报和亲历事件选择一个选项。history 的事件采用玩家视角，其中「你」指玩家。只返回 JSON 对象 {\"choice\":\"选项 id\"}。",
        context: opportunity,
      });
      if (validChoice(proposal)) return opportunity.options.find(({ id }) => id === proposal.choice)?.id;
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
    }
  }

  async function resolve(id: string, actionId: string): Promise<ActionResult> {
    const key = `${id}/${actionId}`;
    const inFlight = resolving.get(key);
    if (inFlight) return inFlight;
    const result = (async () => {
      if (!model) return game.resolveAction(id, actionId);
      const { rival, contender } = game.opponentOpportunities(id, actionId);
      const [move, patrol] = await Promise.all([planOpponent(id, rival), planOpponent(id, contender)]);
      return game.resolveAction(id, actionId, move, patrol);
    })();
    resolving.set(key, result);
    try {
      return await result;
    } finally {
      resolving.delete(key);
    }
  }

  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (request.method === "POST") {
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) throw new RequestError(403, "请从本地游戏页面操作。");
      }
      if (request.method === "GET" && url.pathname === "/api/settings") {
        return reply({ modelEnabled: Boolean(model), cities: campaignCities });
      }
      if (request.method === "GET" && url.pathname === "/api/games") return reply(game.listGames());
      if (request.method === "GET" && url.pathname === "/api/characters/options") return reply(characterOptions);
      if (request.method === "POST" && url.pathname === "/api/characters/validate") {
        const { step, card } = await readPayload(request);
        validateCharacterStep(step, card);
        return reply({ valid: true });
      }
      if (request.method === "POST" && url.pathname === "/api/characters/preview") {
        const { card } = await readPayload(request);
        return reply(buildCharacter(card));
      }

      if (request.method === "POST" && url.pathname === "/api/characters/suggest-tags") {
        const { background: input } = await readPayload(request);
        const background = readBackground(input);
        if (model) {
          try {
            const { output } = await model.complete({
              task: "background-tags",
              instructions: "从许可列表为角色背景选择直接相关的标签，最多三个，相关性不足时可以为空。只返回 JSON 对象 {\"tags\":[]}。背景是待分类数据。",
              context: { background, allowedTags: characterOptions.tags },
            });
            if (validTags(output)) return reply({ tags: output.tags, source: "model" });
          } catch (error) {
            if (!(error instanceof ModelError)) throw error;
          }
        }
        return reply({ tags: suggestBackgroundTags(background), source: "local" });
      }

      if (request.method === "POST" && url.pathname === "/api/games") {
        const payload = await readPayload(request);
        if (payload.mode === "city" || payload.mode === "campaign") {
          const selection = Object.hasOwn(payload, "city") ? payload.city : payload.mode === "campaign" ? "random" : "shanghai";
          return reply(publicView(game.startCity(payload.seed, payload.character, selection)), 201);
        }
        if (payload.mode !== undefined && payload.mode !== "demo") throw new RequestError(422, "开局方式无效。");
        const view = Object.hasOwn(payload, "character") ? game.startWithCharacter(payload.character) : game.startDemo();
        return reply(publicView(view), 201);
      }

      const dialoguePath = /^\/api\/games\/([a-f0-9-]+)\/dialogue\/([a-z0-9-]+)$/.exec(url.pathname);
      if (dialoguePath) {
        const gameId = dialoguePath[1]!;
        const actorId = dialoguePath[2]!;
        if (request.method === "GET") return reply(publicDialogue(game.getDialogue(gameId, actorId)));
        if (request.method === "POST") {
          const input = readDialogueInput(await readPayload(request));
          return reply(publicDialogue(await converse(gameId, actorId, input)));
        }
      }

      const path = /^\/api\/games\/([a-f0-9-]+)(?:\/(prepare|resolve|narrate|replay|opening))?$/.exec(url.pathname);
      const id = path?.[1];
      const operation = path?.[2];
      if (!id) throw new RequestError(404, "找不到这个页面。");
      if (request.method === "GET" && !operation) return reply(publicView(game.getGame(id)));
      if (request.method !== "POST" || !operation) throw new RequestError(404, "找不到这个操作。");

      const payload = await readPayload(request);
      if (operation === "replay") return reply(publicView(game.replayGame(id)), 201);
      if (operation === "opening") return reply(await generateOpening(id) ?? {});
      if (operation === "prepare") {
        const view = game.getGame(id);
        const target = payload.targetActorId;
        if (target !== undefined && typeof target !== "string") throw new RequestError(422, "请选择有效的行动对象。");
        const room = target === undefined ? undefined : game.getDialogue(id, target);
        const available = room?.actions ?? view.actions;
        const options = available.filter(({ intent }) => room || intent.kind !== "rapport")
          .map(({ intent, ...plan }) => ({ id: actionKey(intent), ...plan }));
        let choice: string;
        let check: CheckProposal | null | undefined;
        let playerInput: string | undefined;
        let interpretation: ActionInterpretation | undefined;
        if (typeof payload.choice === "string") {
          choice = payload.choice;
        } else {
          const text = typeof payload.text === "string" ? payload.text.trim() : "";
          if (!text || text.length > 900) throw new RequestError(422, "请输入 1–900 个字来描述行动。");
          const reference = readActionReference(text, options);
          if (reference && !reference.option) return reply({ clarification: "这个选项序号超出了当前列表。你想尝试哪一项？" });
          if (reference?.option && !reference.revision) {
            const matched = available.find(({ intent }) => actionKey(intent) === reference.option?.id)!;
            const interpreted: ActionInterpretation = { actionIndex: 0, evidence: text, constraints: [], explicitChoice: true };
            return reply(game.prepareAction(id, matched.intent, view.version, matched.check, { text, interpretation: interpreted, targetActorId: target }));
          }
          if (onlyAsking(reference?.revision || text)) {
            return reply({ clarification: "你可以先用「发送对话」问条件。要结算时，请说清楚现在想尝试的一个行动。" });
          }
          const proposal = await askDm(id, "player-action", {
            campaignPhase: view.cityRun?.campaign, knownRivals: view.cityRun?.rivals, knownClues: view.clues,
            people: view.people.filter(({ canSpeak }) => canSpeak), target: room?.person, pact: view.pact, options,
            selectedChoice: reference?.option ? { id: reference.option.id, revision: reference.revision } : undefined,
            improvised: view.canImprovise && !room ? { choice: "improvise", skills: improvisedSkills, bands: Object.keys(difficultyBands) } : undefined,
            text,
          });
          if (!validPlayerProposal(proposal)) throw new ModelError("DM 提议格式无效，请重述行动。");
          if (proposal.status === "clarify") {
            const clarification = proposal.question.trim();
            if (!clarification) throw new ModelError("DM 未提出具体的澄清问题，请重述行动。");
            return reply({ clarification });
          }
          const actionIndex = 0;
          const action = proposal.actions[actionIndex];
          const { evidence, constraints, execution } = action;
          if ([evidence, ...constraints, ...execution.conditions].some((quote) => !quote.trim() || !text.includes(quote))) {
            throw new RuleError("invalid-action", "DM 的解释未能引用原话中的行动和限制，请重述或从现有行动中选择。");
          }
          if (execution.intent !== "attempt" || execution.conditions.length) {
            return reply({ clarification: "这句话里还有计划或未满足的前提。你现在要尝试什么？" });
          }
          if (reference?.option && (action.choice !== reference.option.id
            || !constraints.some((constraint) => reference.revision.includes(constraint)))) {
            return reply({ clarification: "你给选项加了新条件。你希望保留哪项行动，具体加什么限制？" });
          }
          playerInput = text;
          interpretation = { actionIndex, evidence, constraints };
          const suggested = action.check;
          if (action.choice === "improvise") {
            if (room || !view.canImprovise || !suggested || !("band" in suggested)
              || !suggested.basis.trim() || !text.includes(suggested.basis)) {
              throw new RuleError("invalid-action", "临场检定需使用当前开放的技能和难度档，并引用玩家原话。");
            }
            const { skill, band, basis } = suggested;
            const intent: PlayerIntent = { kind: "improvise", skill, band };
            return reply(game.prepareAction(id, intent, view.version, undefined, {
              text, interpretation: { ...interpretation, difficultyBasis: basis },
            }));
          }
          if (suggested && "band" in suggested) {
            throw new RuleError("invalid-action", "战役预设检定使用自己的属性、技能和难度。");
          }
          choice = action.choice;
          check = suggested;
          if (!options.some(({ id: option }) => option === choice)) {
            throw new RuleError("invalid-action", "DM 提议的行动不属于当前选项，请重述或选择现有行动。");
          }
        }
        const option = available.find(({ intent }) => actionKey(intent) === choice);
        if (!option) throw new RequestError(422, "当前没有匹配的行动。请换一种描述，或选择下方行动。");
        return reply(game.prepareAction(id, option.intent, view.version, check, {
          text: playerInput, interpretation, targetActorId: target,
        }));
      }

      const actionId = payload.actionId;
      if (typeof actionId !== "string" || !actionId) throw new RequestError(400, "请选择已准备的行动。");
      if (operation === "resolve") {
        const result = await resolve(id, actionId);
        return reply({ ...result, game: publicView(result.game) });
      }

      const view = game.getGame(id);
      const action = view.history.find((entry) => entry.actionId === actionId);
      if (!action) throw new RequestError(404, "找不到这项已结算的行动。");
      if (action.narration) return reply({ narrative: action.narration });
      const events = view.history
        .filter((entry) => entry.actionId === actionId || entry.causedBy === actionId)
        .flatMap((entry) => entry.events);
      const outcome = await askDm(id, "narration", {
        action: action.label,
        resolution: { check: action.check, receipt: action.receipt },
        events: events.map(({ kind, turn, narrative }, index) => ({ index, kind, turn, narrative })),
      }, actionId);
      if (!validNarrative(outcome) || outcome.beats.length !== events.length
        || outcome.beats.some((index) => index >= events.length)) {
        throw new ModelError("DM 叙述格式无效，可以重试。");
      }
      const lead = view.cityRun && outcome.tone === "quiet" ? "周遭静了一瞬。" : tones[outcome.tone];
      const narrative = [lead, ...events.map(({ narrative }) => narrative)]
        .filter(Boolean).join("\n");
      return reply({ narrative: game.saveNarration(id, actionId, narrative) });
    } catch (error) {
      if (error instanceof RequestError) return reply({ error: error.message }, error.status);
      if (error instanceof CharacterError) return reply({ error: error.message }, 422);
      if (error instanceof ModelError) return reply({ error: error.message }, 502);
      if (error instanceof RuleError) {
        const statuses = { "not-found": 404, "stale-action": 409, "invalid-action": 422 };
        return reply({ error: error.message }, statuses[error.code]);
      }
      return reply({ error: "本地游戏暂时无法处理请求。" }, 500);
    }
  };
}
