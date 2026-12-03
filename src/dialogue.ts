import { campaignView } from "./campaign.ts";
import { npcObservedEvents } from "./model-context.ts";
import { npcActors, witnessSourceId } from "./npc-roster.ts";
import type { NpcActor } from "./npc-roster.ts";
import { npcSceneObservations } from "./npc-scenes.ts";
import type { ActionIntent, ActionLog, SceneState } from "./rules.ts";
import type { Clue, Scenario } from "./scenario.ts";

export const dialogueTopics = [
  { id: "situation", label: "问眼下的局势" },
  { id: "position", label: "问对方的立场" },
  { id: "lead", label: "打听下一步线索" },
] as const;
export type DialogueTopic = typeof dialogueTopics[number]["id"];

export interface DialogueInput {
  requestId: string;
  text: string;
  topic?: DialogueTopic;
}

export interface DialogueEntry extends DialogueInput {
  actorId: string;
  scene: string;
  turn: number;
  version: number;
  reply: string;
  source: "model" | "local" | "rules";
}

function attitude(actor: NpcActor, scenario: Scenario, state: SceneState): string {
  if (actor.role === "servant") return "契约同伴";
  if (actor.role === "rival") {
    const pact = state.pact?.status;
    if (pact === "active") return "已立盟约";
    if (pact === "kept") return "已互相履约";
    if (pact === "broken" || pact === "goal-abandoned") return "因背约而敌对";
    if (pact === "expired") return "因逾期而疏远";
    if (state.rivalTruce) return "同意停战";
    if (state.contact !== "answered") return "待赴约";
  }
  const rapport = state.rapport?.[actor.id];
  if (rapport === "trusted") return "愿意配合";
  if (rapport === "wary") return "提高戒心";
  return actor.id === scenario.rival.id ? "保持观望" : "谨慎";
}

export function dialoguePeople(scenario: Scenario, state: SceneState, history: readonly DialogueEntry[]) {
  const counts = new Map<string, number>();
  for (const entry of history) counts.set(entry.actorId, (counts.get(entry.actorId) ?? 0) + 1);
  return npcActors(scenario, state).filter((actor) => actor.present || counts.has(actor.id)
    || (actor.role === "rival" && state.contact === "offered")).map((actor) => ({
    id: actor.id, name: actor.name, title: actor.title, background: actor.background, attitude: attitude(actor, scenario, state),
    channel: actor.present || (actor.role === "rival" && state.contact === "offered") ? actor.channel : "已离开当前场景",
    canSpeak: actor.present && !state.ending, exchanges: counts.get(actor.id) ?? 0,
  }));
}

export function dialogueAction(actorId: string, scenario: Scenario, state: SceneState, intent: ActionIntent): boolean {
  if (intent.kind === "rapport") return intent.npcId === actorId;
  if (intent.kind === "mediate-npcs") {
    return scenario.cityPlan?.npcAgendas?.find(({ id }) => id === intent.sceneId)?.participants.includes(actorId) ?? false;
  }
  if (actorId === scenario.rival.id) {
    return intent.kind === "contest-grail" ? intent.approach === "allied"
      : ["respond", "negotiate", "keep-pact", "break-pact"].includes(intent.kind);
  }
  if (intent.kind !== "investigate") return false;
  if (actorId === "servant") return Boolean(intent.assisted);
  if (actorId === "witness") return intent.sourceId === witnessSourceId(scenario);
  return actorId === scenario.cityPlan?.contender.id && intent.sourceId === state.patrolLocationId;
}

export function hiddenDialogueTerms(scenario: Scenario, clueIds: readonly string[]) {
  const signal = scenario.pact.signal ?? scenario.clues.find(({ id }) => id === scenario.pact.evidenceId)
    ?.detail.match(/用一枚(.+?)作为赴约信号/)?.[1];
  return [
    ...(clueIds.includes(scenario.pact.evidenceId) ? [] : [
      signal ?? (scenario.pact.evidenceId === "meeting-token" ? "铜扣" : undefined),
      scenario.rival.trueName,
    ]),
    ...(clueIds.includes("contender-identity") ? [] : [scenario.cityPlan?.contender.trueName]),
    ...scenario.clues.filter(({ id }) => !clueIds.includes(id)).map(({ detail }) => detail),
  ].filter((term): term is string => Boolean(term));
}

export function topicFor(input: DialogueInput): DialogueTopic | undefined {
  if (input.topic) return input.topic;
  if (/信任|条件|立场|结盟|停战|盟约|来意/.test(input.text)) return "position";
  if (/线索|打听|从哪|调查|查到|核对|发现|见到|看见|听见|知道/.test(input.text)) return "lead";
  if (/局势|计划|打算|形势|圣杯|怎么办/.test(input.text)) return "situation";
}

function dialogueLine(actor: NpcActor, scenario: Scenario, state: SceneState, knownClues: readonly Clue[], topic?: DialogueTopic): string {
  const trust = state.rapport?.[actor.id];
  if (actor.role === "servant") {
    if (topic === "lead") return state.servantAssisted
      ? "我的协助机会已经用过。把我们亲眼见到的和听来的分开，先查还有哪个来源没用过。"
      : `可以先从我擅长的方向下手。我的能力是「${scenario.servant.ability}」，用在合适的调查上才不会白费。`;
    if (topic === "position") return "既然缔了契约，我会与你共进退。你先说说这场争夺里最想保全什么。";
    if (topic === "situation") return state.turn >= (scenario.cityPlan?.finale?.opensAt ?? Infinity)
      ? "阵眼已经显现。我们得决定现在赶过去，还是保住已有的线索撤离。"
      : "另外的御主也在准备。没摸清结界前，走一步就把发现记下来。";
    return "我在听。你想和我商量眼下的局势，还是先找一条可核实的线索？";
  }
  if (actor.role === "witness") {
    if (topic === "lead" && knownClues.length) return `我亲手核对过这些。你可以确认的是：${knownClues.map(({ detail }) => detail).join("")}`;
    if (trust === "wary") return "我得先守好这处岗。你若真有要查的事，把来意和范围说清楚。";
    if (topic === "position") return "我只想让在这附近当值和经过的人平安。你愿意说明来意，我再决定帮多少。";
    if (topic === "lead") return trust === "trusted"
      ? "交接时留下了记录。你去查，我可以替你认清哪些是正常巡查、哪些得再核对。"
      : "夜里的动静和平常有些不同。要想问出确切的事，得从这处的调查来源核对。";
    return "今晚这一带也不平静。要问什么，你就挑一件明说。";
  }
  if (actor.role === "contender") {
    if (topic === "position" || topic === "lead") {
      if (trust === "trusted") return "你的来意我已记下。在我的巡守范围里找证据时，别去碰结界本身。";
      if (trust === "wary") return "我的使魔会继续盯着这里。要讨论放行，先把来意说清楚。";
      return "使魔守的是回响，不是你。你要查这一处，就先说明要找什么。";
    }
    return "我会留使魔盯住结界的变化。你有什么事，托它带一句话。";
  }
  const pact = state.pact;
  const goal = pact?.sharedGoal ? `我们约定的共同目标是「${pact.sharedGoal}」。` : "";
  switch (pact?.status) {
    case "active": return `我们的约定已经生效。你负责${pact.playerPromise}，我负责${pact.rivalPromise}，期限是第 ${pact.deadline} 时段。${goal}`;
    case "kept": {
      const campaign = campaignView(scenario, state);
      const meeting = campaign?.phase === "finale" && campaign.site
        ? `我们可以到${campaign.site.name}的阵眼会合。` : "圣杯显现后，我们可以在阵眼会合。";
      return `你的承诺已经兑现，我的也是。${goal}${meeting}`;
    }
    case "broken":
    case "goal-abandoned": return "我记得你放弃了约定。接下来我会按对手的身份和你说话。";
    case "expired": return "你我都知道期限是什么时候。旧的约定已经到头，新的条件要重新谈。";
  }
  if (state.rivalTruce) return "停战的事我记得。在约定范围内，我会撤去一部分围堵，你也别越线。";
  if (trust === "wary") return "上次谈话没有打消我的疑虑。若要我改变主意，请拿出能够验证的东西。";
  if (trust === "trusted") return "我可以接着听。把你愿意交换的证据和能兑现的条件分开说。";
  return topic === "lead"
    ? "若你找到与会面有关的证据，可以拿来当面核对。我会听完你打算怎么合作。"
    : "我愿意考虑合作。先说清楚你能拿什么作证，又愿意承担什么。";
}

export function dialogueContext(
  scenario: Scenario, state: SceneState, history: readonly DialogueEntry[], settled: readonly ActionLog[],
  actorId: string, input: DialogueInput,
) {
  const actor = npcActors(scenario, state).find(({ id }) => id === actorId);
  if (!actor) return null;
  const topic = topicFor(input);
  const scene = scenario.cityPlan?.locations.find(({ id }) => id === state.locationId)?.name ?? scenario.scene;
  const observed = npcObservedEvents(settled, actorId);
  const knownIds = actor.role === "servant" ? state.clueIds
    : actor.role === "rival" ? [scenario.pact.evidenceId]
      : actor.role === "contender" ? ["contender-identity"]
        : observed.flatMap(({ clueId }) => clueId ? [clueId] : []);
  const knownClues = scenario.clues.filter(({ id }) => state.clueIds.includes(id) && knownIds.includes(id));
  const pact = state.pact?.participants.includes(actorId) ? state.pact : undefined;
  const fallback = dialogueLine(actor, scenario, state, knownClues, topic);
  return {
    speaker: {
      name: actor.name, role: actor.title, background: actor.background,
      voice: actor.voice, channel: actor.channel, motive: actor.motive,
    },
    player: scenario.player.name, scene, turn: state.turn,
    attitude: attitude(actor, scenario, state),
    knownClues, pact,
    observations: [
      ...observed.map(({ turn, kind, narrative }) => ({ turn, kind, narrative })),
      ...npcSceneObservations(scenario, state, actorId),
    ].sort((left, right) => left.turn - right.turn).slice(-8),
    memory: history.filter((entry) => entry.actorId === actorId).slice(-8)
      .map(({ text, reply, turn: when }) => ({ text, reply, turn: when })),
    establishedPosition: fallback, input: input.text,
  };
}

export function dialogueRecord(input: DialogueInput, context: NonNullable<ReturnType<typeof dialogueContext>>): string | undefined {
  const { text, topic } = input;
  if (context.pact && (topic === "position" ||
    /盟约|履约|约定|承诺|共同目标|共同封存|共同夺杯|一起.{0,10}圣杯|期限/u.test(text)
    && /[？?]|怎么|什么|何时|提醒|确认|下一步/u.test(text))) {
    return context.establishedPosition;
  }
  if (/(?:你们|你和|双方).{0,16}(?:为什么交手|争执|停战|谈了什么|怎么打起来)/u.test(text)) {
    const exchange = context.observations.findLast(({ kind }) => kind === "npc-interaction");
    if (exchange) return exchange.narrative;
  }
  if (/使魔|巡守/u.test(text) && /为什么|为何|守什么|守在哪/u.test(text)) {
    const patrol = context.observations.findLast(({ kind }) => kind === "contender-patrol");
    if (patrol) return patrol.narrative;
  }
  if (!/(?:刚才|先前|之前|上次).{0,28}(?:查到了?什么|做过什么|发生了什么|确认了什么)/u.test(text)) return;
  const aboutClues = /查到|线索|核对/u.test(text);
  const events = context.observations.filter(({ kind }) => aboutClues
    ? kind === "clue-discovered" || kind === "clue-missed"
    : kind !== "grail-emerged" && kind !== "clue-discovered" && kind !== "clue-missed");
  const latest = events.at(-1);
  if (latest) return events.filter(({ turn }) => turn === latest.turn).map(({ narrative }) => narrative).join("");
}
