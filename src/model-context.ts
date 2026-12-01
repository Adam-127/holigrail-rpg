import type { ActionLog, SceneEvent } from "./rules.ts";

export interface SavedAction extends ActionLog {
  playerInput?: string;
  scene?: string;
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

const observableNpcEvents = new Set<SceneEvent["kind"]>([
  "rival-contacted", "contact-answered", "rival-followed-up", "contender-patrol", "offer-refused", "truce",
  "pact-agreed", "pact-kept", "pact-broken", "pact-expired", "grail-shared",
]);

export function npcContext(history: readonly ActionLog[], actor: { id: string; name: string; trueName?: string }) {
  return {
    role: "npc",
    actorId: actor.id,
    name: actor.name,
    servantTrueName: actor.trueName,
    history: history.flatMap(({ events }) => events.filter(({ kind, participants }) => kind === "grail-emerged"
      || (observableNpcEvents.has(kind) && participants.includes(actor.id))))
      .slice(-8).map(({ turn, kind, narrative }) => ({ turn, kind, narrative })),
  };
}
