import type { Actor, Attribute, InvestigationSource, Scenario } from "./scenario.ts";

export class RuleError extends Error {
  readonly code: "invalid-action" | "not-found" | "stale-action";

  constructor(code: RuleError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type PlayerIntent =
  | { kind: "move"; locationId: string }
  | { kind: "investigate"; sourceId: string; assisted?: true }
  | { kind: "respond" }
  | { kind: "withdraw" }
  | { kind: "negotiate"; offer: Offer }
  | { kind: "keep-pact" }
  | { kind: "break-pact" }
  | { kind: "wait" };

export type RivalMove = "invite" | "pressure";
export type PatrolMove = "secure" | "observe";
export type ActionIntent = PlayerIntent | { kind: "rival-contact"; move: RivalMove } | { kind: "rival-follow-up" }
  | { kind: "contender-patrol"; move: PatrolMove };

export interface Check {
  ability: Attribute;
  skill: string;
  attribute: number;
  training: number;
  circumstance: number;
  difficulty: number;
}

export type CheckProposal = Pick<Check, "ability" | "skill" | "difficulty">;

export interface CheckResult {
  roll: number;
  attribute: number;
  training: number;
  circumstance: number;
  total: number;
  difficulty: number;
  success: boolean;
}

export interface SceneEvent {
  kind: "clue-discovered" | "clue-missed" | "rival-contacted" | "contact-answered" | "retreated"
    | "pact-agreed" | "pact-kept" | "pact-broken" | "pact-expired" | "offer-refused" | "truce"
    | "resource-spent" | "waited" | "moved" | "contender-patrol" | "rival-followed-up" | "servant-assisted";
  participants: string[];
  turn: number;
  narrative: string;
}

export interface SceneState {
  version: number;
  turn: number;
  clueIds: string[];
  triedSources: string[];
  contact: "watching" | "offered" | "answered";
  commandSeals: number;
  triedOffers: Offer[];
  pact: Pact | null;
  locationId?: string;
  patrolLocationId?: string;
  patrolStrength?: number;
  patrolAdvanced?: boolean;
  rivalFollowedUp?: boolean;
  servantAssisted?: boolean;
  ending: "retreated" | "allied" | "truce" | null;
}

const offers = {
  evidence: { label: "出示证据，提出互助盟约", difficulty: 10, cost: 0 },
  "command-seal": { label: "以一道令咒作担保，提出互助盟约", difficulty: 14, cost: 1 },
  goodwill: { label: "提出短暂停战", difficulty: 16, cost: 0 },
} as const;
export type Offer = keyof typeof offers;

export interface Pact {
  participants: string[];
  playerPromise: string;
  rivalPromise: string;
  deadline: number;
  status: "active" | "kept" | "broken" | "expired";
}

export interface ActionPreview {
  id: string;
  label: string;
  risk: string;
  timeCost: number;
  check: Check | null;
}

export interface PreparedAction {
  actorId: string;
  baseVersion: number;
  intent: ActionIntent;
  preview: ActionPreview;
}

export interface ActionLog {
  actionId: string;
  actorId: string;
  label: string;
  turn: number;
  check: CheckResult | null;
  events: SceneEvent[];
  narration?: string;
  causedBy?: string;
}

interface RuleContext {
  scenario: Scenario;
  state: SceneState;
}

interface SettlementContext extends RuleContext {
  next: SceneState;
  check: CheckResult | null;
  emit(kind: SceneEvent["kind"], narrative: string, participants?: string[]): void;
}

interface ActionRule<Intent extends ActionIntent> {
  actor?: "rival" | "contender";
  suggestions?(context: RuleContext): PlayerIntent[];
  plan(context: RuleContext, intent: Intent): Omit<ActionPreview, "id">;
  apply(context: SettlementContext, intent: Intent): void;
}

function makeCheck(actor: Actor, ability: Attribute, skill: string, difficulty: number, circumstance = 0): Check {
  return {
    ability,
    skill,
    attribute: actor.attributes[ability],
    training: actor.trainedSkills.includes(skill) ? 2 : 0,
    circumstance,
    difficulty,
  };
}

function step(label: string, risk: string, timeCost = 1) {
  return { label, risk, timeCost, check: null };
}

function offerUnavailable({ scenario, state }: RuleContext, offer: Offer): string | null {
  if (!Object.hasOwn(offers, offer)) return "当前没有这项交涉方式。";
  if (state.contact !== "answered" || state.pact?.status === "active" || state.triedOffers.includes(offer)) {
    return "当前局面无法提出这个条件。";
  }
  if (offer === "evidence" && !state.clueIds.includes(scenario.pact.evidenceId)) return "还缺少对方认可的证据。";
  if (state.commandSeals < offers[offer].cost) return "可用令咒不足。";
  return null;
}

export function rivalCanAct(state: SceneState, turn = state.turn): boolean {
  return !state.ending && state.contact === "watching" && turn >= 2;
}

export function rivalCanFollowUp(scenario: Scenario, state: SceneState): boolean {
  return Boolean(scenario.cityPlan) && !state.ending && state.contact !== "watching"
    && state.pact?.status !== "active" && !state.rivalFollowedUp && state.turn >= 4
    && (state.contact === "offered" || !state.triedOffers.includes("goodwill"));
}

export function contenderCanAct(scenario: Scenario, state: SceneState, turn = state.turn): boolean {
  return Boolean(scenario.cityPlan) && !state.ending && !state.patrolAdvanced
    && turn >= (state.patrolLocationId ? 4 : 2);
}

function nearbyLocations({ scenario, state }: RuleContext) {
  const plan = scenario.cityPlan;
  if (!plan || !state.locationId) return [];
  return plan.routes.flatMap(({ from, to, turns }) => {
    const target = from === state.locationId ? to : to === state.locationId ? from : null;
    const location = plan.locations.find(({ id }) => id === target);
    return location ? [{ location, turns }] : [];
  });
}

function sourceAvailable(state: SceneState, { id, locationId }: InvestigationSource): boolean {
  return !state.triedSources.includes(id) && (!locationId || state.locationId === locationId);
}

function canAssist({ scenario, state }: RuleContext, source: InvestigationSource): boolean {
  return !state.servantAssisted && (scenario.servant.assistSkills?.includes(source.skill) ?? false);
}

function parties(scenario: Scenario): string[] {
  return [scenario.player.id, scenario.rival.id];
}

function acceptPact({ scenario, next, emit }: SettlementContext, offer: "evidence" | "command-seal") {
  next.pact = {
    participants: parties(scenario),
    playerPromise: scenario.pact.playerPromise,
    rivalPromise: scenario.pact.rivalPromise,
    deadline: next.turn + 2,
    status: "active",
  };
  emit("pact-agreed", `${scenario.rival.name}同意互助。两人在河岸立下约定，各自承担一项承诺。`, parties(scenario));
  const { cost } = offers[offer];
  if (cost) {
    next.commandSeals -= cost;
    emit("resource-spent", "一道令咒化作盟约的担保。");
  }
}

function updatePact({ scenario, next, state, emit }: SettlementContext, status: Pact["status"], kind: SceneEvent["kind"], text: string) {
  if (!state.pact) throw new Error("找不到这项盟约。");
  next.pact = { ...state.pact, status };
  emit(kind, text, parties(scenario));
}

const rules: { [Intent in ActionIntent as Intent["kind"]]: ActionRule<Intent> } = {
  investigate: {
    suggestions: ({ scenario, state }) => scenario.sources
      .filter((source) => sourceAvailable(state, source))
      .flatMap((source): PlayerIntent[] => {
        const plain = { kind: "investigate", sourceId: source.id } as const;
        return canAssist({ scenario, state }, source) ? [plain, { ...plain, assisted: true }] : [plain];
      }),
    plan({ scenario, state }, { sourceId, assisted }) {
      const source = scenario.sources.find(({ id }) => id === sourceId);
      if (!source || !sourceAvailable(state, source)) {
        throw new RuleError("invalid-action", "这个调查来源在当前地点不可用或已用过，请尝试另一条路线。");
      }
      if (assisted && !canAssist({ scenario, state }, source)) throw new RuleError("invalid-action", "英灵无法协助这次调查。");
      const patrolled = state.patrolLocationId !== undefined && source.locationId === state.patrolLocationId;
      const interference = patrolled ? state.patrolStrength ?? 2 : 0;
      const risk = source.risk
        + (interference ? `对手使魔会干扰调查，情境修正减 ${interference} 点。` : "")
        + (assisted ? "消耗本局一次英灵协助，情境修正加 2 点。" : "");
      return {
        label: assisted ? `请${scenario.servant.name}协助 · ${source.label}` : source.label, risk, timeCost: 1,
        check: makeCheck(scenario.player, source.attribute, source.skill, source.difficulty,
          source.circumstance - interference + (assisted ? 2 : 0)),
      };
    },
    apply({ scenario, state, next, check, emit }, { sourceId, assisted }) {
      const source = scenario.sources.find(({ id }) => id === sourceId);
      const clue = scenario.clues.find(({ id }) => id === source?.clueId);
      if (!source || !clue || !check) throw new Error("调查场景缺少规则资料。");
      next.triedSources = [...state.triedSources, source.id];
      if (check.success) {
        if (!state.clueIds.includes(clue.id)) next.clueIds = [...state.clueIds, clue.id];
        emit("clue-discovered", clue.detail);
      } else {
        emit("clue-missed", source.missed);
      }
      if (assisted) {
        next.servantAssisted = true;
        emit("servant-assisted", `${scenario.servant.name}协助了调查，已使用本局的协助机会。`, [scenario.player.id, "servant"]);
      }
    },
  },
  move: {
    suggestions: (context) => nearbyLocations(context).map(({ location }) => ({ kind: "move", locationId: location.id })),
    plan(context, { locationId }) {
      const route = nearbyLocations(context).find(({ location }) => location.id === locationId);
      if (!route) throw new RuleError("invalid-action", "这里只能前往相邻地点。");
      return step(`前往${route.location.name} · ${route.turns} 时段`, `移动消耗 ${route.turns} 个时段，其他阵营会推进。`, route.turns);
    },
    apply({ scenario, next, emit }, { locationId }) {
      const location = scenario.cityPlan?.locations.find(({ id }) => id === locationId);
      if (!location) throw new Error("移动目标地点缺失。");
      next.locationId = locationId;
      emit("moved", `你和${scenario.servant.name}到达${location.name}。`);
    },
  },
  respond: {
    suggestions: ({ state }) => state.contact === "offered" ? [{ kind: "respond" }] : [],
    plan({ scenario, state }) {
      if (state.contact !== "offered") throw new RuleError("invalid-action", "当前没有可以回应的邀约。");
      if (state.rivalFollowedUp) return step(`赴${scenario.rival.name}的约`, "对方派来的使魔已到场，可以就地接触。", 0);
      return step(`赴${scenario.rival.name}的约`, "赴约需一个时段，你将与另一位御主正面接触。");
    },
    apply({ scenario, next, emit }) {
      next.contact = "answered";
      emit("contact-answered", `${scenario.rival.name}准时赴约，开口询问你愿意拿什么来换合作。`, parties(scenario));
    },
  },
  negotiate: {
    suggestions: (context) => (Object.keys(offers) as Offer[])
      .filter((offer) => offerUnavailable(context, offer) === null)
      .map((offer) => ({ kind: "negotiate", offer })),
    plan(context, { offer }) {
      const unavailable = offerUnavailable(context, offer);
      if (unavailable) throw new RuleError("invalid-action", unavailable);
      const { label, cost, difficulty } = offers[offer];
      const risk = cost
        ? "交涉需一个时段。成交会消耗一道令咒，失败会失去这次出价机会。"
        : "交涉需一个时段。失败会失去这次出价机会。";
      const concession = offer === "goodwill" && context.state.rivalFollowedUp ? 2 : 0;
      return { label, risk, timeCost: 1, check: makeCheck(context.scenario.player, "魅力", "交涉", difficulty - concession) };
    },
    apply(context, { offer }) {
      const { scenario, state, next, check, emit } = context;
      next.triedOffers = [...state.triedOffers, offer];
      if (!check?.success) {
        emit("offer-refused", `${scenario.rival.name}没有接受这次提议，你还可以改变条件或继续调查。`, parties(scenario));
      } else if (offer === "goodwill") {
        next.ending = "truce";
        emit("truce", "你们达成一次短暂停战，各自带着新消息离开河岸。", parties(scenario));
      } else {
        acceptPact(context, offer);
      }
    },
  },
  "keep-pact": {
    suggestions: ({ state }) => state.pact?.status === "active" ? [{ kind: "keep-pact" }] : [],
    plan({ state }) {
      if (state.pact?.status !== "active") throw new RuleError("invalid-action", "当前没有需要兑现的盟约。");
      return step(state.pact.playerPromise, "履约需一个时段，完成后将进入共同结局。");
    },
    apply(context) {
      context.next.ending = "allied";
      updatePact(context, "kept", "pact-kept", "双方都兑现了盟约，在争夺上暂时达成共识。");
    },
  },
  "break-pact": {
    suggestions: ({ state }) => state.pact?.status === "active" ? [{ kind: "break-pact" }] : [],
    plan({ state }) {
      if (state.pact?.status !== "active") throw new RuleError("invalid-action", "当前没有可背弃的盟约。");
      return step("背弃盟约", "对方会记下你的决定，并终止合作。");
    },
    apply(context) {
      updatePact(context, "broken", "pact-broken", `你背弃了约定。${context.scenario.rival.name}收回了承诺，重新把你视作对手。`);
    },
  },
  wait: {
    suggestions: () => [{ kind: "wait" }],
    plan: () => step("等待一个时段", "你会消耗一个时段。对手和盟约期限将随之推进。"),
    apply({ scenario, emit }) {
      emit("waited", `你和${scenario.servant.name}在河岸静候，时间向前推移。`);
    },
  },
  withdraw: {
    suggestions: () => [{ kind: "withdraw" }],
    plan({ state }) {
      const risk = state.pact?.status === "active" ? "撤离会结束本局，并记作背约。" : "撤离会结束本局。";
      return step("撤离这场圣杯战争", risk, 0);
    },
    apply(context) {
      const { scenario, state, next, emit } = context;
      next.ending = "retreated";
      emit("retreated", `你和${scenario.servant.name}离开河岸，将圣杯留给仍在角逐的人。`);
      if (state.pact?.status === "active") {
        updatePact(context, "broken", "pact-broken", `你在兑现约定前离开，${scenario.rival.name}终止了盟约。`);
      }
    },
  },
  "rival-contact": {
    actor: "rival",
    plan({ scenario, state }, { move }) {
      if (!rivalCanAct(state)) throw new RuleError("invalid-action", "对手现在无法发出邀约。");
      const label = `${scenario.rival.name}${move === "pressure" ? "派使魔来施压" : "送来一张便笺"}`;
      return step(label, "", 0);
    },
    apply({ scenario, next, emit }, { move }) {
      next.contact = "offered";
      const narrative = move === "pressure"
        ? `一只使魔落在窗边，传来${scenario.rival.name}的话。他认出了你是御主，要求你到河岸当面谈条件。`
        : `一张便笺送到你手里。${scenario.rival.name}认出了你是御主，提议见面谈一笔交易。`;
      emit("rival-contacted", narrative, [scenario.rival.id, scenario.player.id]);
    },
  },
  "rival-follow-up": {
    actor: "rival",
    plan({ scenario, state }) {
      if (!rivalCanFollowUp(scenario, state)) throw new RuleError("invalid-action", "此时对手没有新的接触条件。");
      return step(`${scenario.rival.name}提出新的接触条件`, "", 0);
    },
    apply({ scenario, state, next, emit }) {
      next.rivalFollowedUp = true;
      const action = state.contact === "offered"
        ? "派使魔亲自前来。现在可以就地回应邀约，省去赴约的时段。"
        : "愿意放宽短暂停战的条件，交涉难度降低 2 点。";
      emit("rival-followed-up", `${scenario.rival.name}${action}`, [scenario.rival.id, scenario.player.id]);
    },
  },
  "contender-patrol": {
    actor: "contender",
    plan({ scenario, state }) {
      if (!contenderCanAct(scenario, state) || !scenario.cityPlan) {
        throw new RuleError("invalid-action", "对方当前无法派出使魔。");
      }
      return step(`${scenario.cityPlan.contender.name}派出使魔`, "", 0);
    },
    apply({ scenario, state, next, emit }, { move }) {
      const plan = scenario.cityPlan;
      const contender = plan?.contender;
      const followUp = Boolean(state.patrolLocationId);
      const target = followUp && contender?.goal === "survey" ? contender.followLocationId : contender?.searchLocationId;
      const site = plan?.locations.find(({ id }) => id === target);
      if (!contender || !site) throw new Error("第二阵营的巡守目标缺失。");
      next.patrolLocationId = site.id;
      next.patrolAdvanced = followUp;
      next.patrolStrength = (move === "secure" ? 2 : 1) + (followUp && contender.goal === "guard" ? 1 : 0);
      const action = followUp
        ? contender.goal === "guard" ? "增派使魔守住已知节点" : "把使魔调往另一处已知的回响"
        : contender.goal === "guard" ? "让使魔驻守查到的结界节点" : "让使魔追查已经发现的魔力回响";
      emit("contender-patrol", `${contender.name}${action}。${site.name}的调查情境修正减 ${next.patrolStrength} 点。`, [contender.id]);
    },
  },
};

function ruleFor<Intent extends ActionIntent>(intent: Intent): ActionRule<Intent> {
  if (!Object.hasOwn(rules, intent.kind)) throw new RuleError("invalid-action", "当前规则无法识别这项行动。");
  return rules[intent.kind] as ActionRule<Intent>;
}

export function availableActions(scenario: Scenario, state: SceneState) {
  if (state.ending) return [];
  const context = { scenario, state };
  return Object.values(rules).flatMap((rule) => rule.suggestions?.(context) ?? []).map((intent) => {
    const { label, check } = ruleFor(intent).plan(context, intent);
    return {
      intent, label,
      check: check ? { ability: check.ability, skill: check.skill, difficulty: check.difficulty } : null,
    };
  });
}

export function prepareAction(
  scenario: Scenario,
  state: SceneState,
  actorId: string,
  intent: ActionIntent,
  id: string,
): PreparedAction {
  const rule = ruleFor(intent);
  const controller = rule.actor === "contender" ? scenario.cityPlan?.contender
    : rule.actor === "rival" ? scenario.rival : scenario.player;
  if (!controller || actorId !== controller.id || state.ending) {
    throw new RuleError("invalid-action", "当前角色无法执行这项行动。");
  }
  return {
    actorId,
    baseVersion: state.version,
    intent: { ...intent },
    preview: { id, ...rule.plan({ scenario, state }, intent) },
  };
}

function performCheck(check: Check, roll: number): CheckResult {
  if (!Number.isInteger(roll) || roll < 1 || roll > 20) {
    throw new RangeError("d20 骰点必须为 1–20 的整数。");
  }
  const { attribute, training, circumstance, difficulty } = check;
  const total = roll + attribute + training + circumstance;
  return { roll, attribute, training, circumstance, total, difficulty, success: total >= difficulty };
}

export function settleAction(
  scenario: Scenario,
  state: SceneState,
  prepared: PreparedAction,
  roll: () => number,
): { state: SceneState; log: ActionLog } {
  if (prepared.baseVersion !== state.version) {
    throw new RuleError("stale-action", "局面已变化，请重新准备行动。");
  }
  const { actorId, preview, intent } = prepared;
  const check = preview.check ? performCheck(preview.check, roll()) : null;
  const turn = state.turn + preview.timeCost;
  const next = { ...state, version: state.version + 1, turn };
  const events: SceneEvent[] = [];
  const context: SettlementContext = {
    scenario, state, next, check,
    emit(kind, narrative, participants = [actorId]) {
      events.push({ kind, participants, turn, narrative });
    },
  };
  ruleFor(intent).apply(context, intent);
  if (next.pact?.status === "active" && turn >= next.pact.deadline) {
    next.pact = { ...next.pact, status: "expired" };
    context.emit("pact-expired", "交接期限已过，盟约因未能履行而失效。", parties(scenario));
  }
  return {
    state: next,
    log: { actionId: preview.id, actorId, label: preview.label, turn, check, events },
  };
}
