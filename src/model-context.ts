import type { ActionLog, SceneEvent } from "./rules.ts";
import type { Scenario } from "./scenario.ts";

export interface SavedAction extends ActionLog {
  scene?: string;
}

export function openingDossier(scenario: Scenario, playerBackground?: string) {
  const { player, servant, rival } = scenario;
  const contender = scenario.cityPlan?.contender;
  const cast = [
    { id: player.id, name: player.name, role: "玩家御主", background: playerBackground ?? scenario.playerBackground ?? null },
    { id: "servant", name: servant.name, role: "契约英灵", className: servant.className, background: servant.background ?? null },
    { id: rival.id, name: "先到的御主", role: "对手御主", background: rival.background ?? null },
  ];
  const relationships = [
    { participants: [player.id, "servant"], relation: "已立召唤契约，开局共同行动。" },
    { participants: [player.id, rival.id], relation: "同场争夺圣杯，开局尚未接触。" },
  ];
  if (contender) {
    cast.push({ id: contender.id, name: "另一位参战御主", role: "对手御主", background: contender.background ?? null });
    relationships.push(
      { participants: [player.id, contender.id], relation: "同场争夺圣杯，开局尚未接触。" },
      { participants: [rival.id, contender.id], relation: "同场争夺圣杯，既有私交未记载。" },
    );
  }
  return {
    city: scenario.city,
    firstScene: scenario.scene,
    background: scenario.background ?? scenario.opening,
    opening: scenario.background ? scenario.opening : undefined,
    cast,
    relationships,
  };
}

export function dmHistory(history: readonly SavedAction[], before: number) {
  return history.slice(Math.max(0, before - 12), before).map((entry) => ({
    turn: entry.turn,
    actorId: entry.actorId,
    action: entry.label,
    playerInput: entry.playerInput,
    outcome: entry.narration ?? entry.events.map(({ narrative }) => narrative).join("\n"),
  }));
}

const relationshipEvents = new Set<SceneEvent["kind"]>([
  "rival-contacted", "contact-answered", "rival-followed-up", "offer-refused", "truce",
  "pact-agreed", "pact-kept", "pact-broken", "pact-expired", "grail-shared", "rapport-changed",
]);

export function dmRelationshipHistory(history: readonly SavedAction[], before: number) {
  return history.slice(0, before).flatMap(({ events }) => events
    .filter(({ kind }) => relationshipEvents.has(kind))
    .map(({ turn, kind, participants, narrative }) => ({ turn, kind, participants, narrative })));
}

const observableNpcEvents = new Set<SceneEvent["kind"]>([
  ...relationshipEvents, "contender-patrol", "clue-discovered", "clue-missed", "servant-assisted",
]);

export function npcObservedEvents(history: readonly ActionLog[], actorId: string) {
  return history.flatMap(({ events }) => events.filter(({ kind, participants }) => kind === "grail-emerged"
    || (observableNpcEvents.has(kind) && participants.includes(actorId))));
}

export function npcContext(history: readonly ActionLog[], actor: { id: string; name: string; trueName?: string; background?: string }) {
  return {
    role: "npc",
    actorId: actor.id,
    name: actor.name,
    background: actor.background,
    servantTrueName: actor.trueName,
    history: npcObservedEvents(history, actor.id).slice(-8).map(({ turn, kind, narrative }) => ({ turn, kind, narrative })),
  };
}
