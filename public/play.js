import { bindCharacterBuilder } from "./character.js";

const elements = Object.fromEntries([
  "new-game", "new-city", "edit-character", "city", "scene", "chronicle", "ending", "preview", "preview-title", "preview-risk", "preview-check",
  "confirm-action", "cancel-action", "action-form", "action-text", "send-action", "model-status",
  "choices", "message", "retry-story", "state", "clues", "pact", "pact-info", "metrics", "metrics-info",
  "character-sheet", "character-sheet-info",
  "city-details", "city-places", "city-opponents", "city-dialog", "city-form", "city-seed", "city-selection", "city-reuse-option",
  "city-reuse", "city-error", "close-city", "confirm-city",
  "browse-saves", "saves-dialog", "close-saves", "saves-list", "saves-error",
].map((id) => [id, document.getElementById(id)]));

const savedGameKey = "holigrail.game";
const actionStorageKey = (gameId) => `holigrail.confirmed-action.${gameId}`;
const endings = { allied: "兑现盟约", truce: "短暂停战", retreated: "撤离", claimed: "独自夺杯", defeated: "失利" };
const pactStatuses = { active: "待兑现", kept: "已履约", broken: "已背约", expired: "已逾期", "goal-abandoned": "已履约，放弃共同目标" };
let view;
let preview;
let pending;
let retryStory;
let modelEnabled = false;
let busy = false;

async function api(path, body) {
  const reply = await fetch(path, body === undefined ? undefined : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await reply.json().catch(() => null);
  if (!reply.ok) throw Object.assign(new Error(response?.error || "本地游戏请求失败，请重试。"), { status: reply.status });
  return response;
}

function write(parent, tag, value, className) {
  const child = document.createElement(tag);
  if (className) child.className = className;
  child.textContent = value;
  parent.append(child);
  return child;
}

function fillFacts(element, pairs) {
  element.replaceChildren();
  for (const [label, value] of pairs) {
    write(element, "dt", label);
    write(element, "dd", value);
  }
}

function updateControls() {
  const showPreview = Boolean(preview || pending);
  elements.preview.hidden = !showPreview;
  elements["action-form"].hidden = !view || Boolean(view.ending) || showPreview;
  elements.choices.hidden = !view || Boolean(view.ending) || showPreview;
  elements["new-game"].disabled = busy;
  elements["new-city"].disabled = busy;
  elements["confirm-city"].disabled = busy;
  elements["close-city"].disabled = busy;
  elements["browse-saves"].disabled = busy;
  elements["close-saves"].disabled = busy;
  elements["edit-character"].disabled = busy;
  elements["confirm-action"].disabled = busy;
  elements["cancel-action"].disabled = busy || Boolean(pending);
  elements["send-action"].disabled = busy || !modelEnabled;
  elements["action-text"].disabled = busy || !modelEnabled;
  elements["retry-story"].disabled = busy;
  elements["retry-story"].hidden = !retryStory;
  for (const button of elements.choices.querySelectorAll("button")) button.disabled = busy;
  for (const button of elements["saves-list"].querySelectorAll("button")) button.disabled = busy;
}

function render() {
  if (!view) return updateControls();
  elements.city.textContent = view.city;
  elements.scene.textContent = view.scene;
  elements["model-status"].textContent = modelEnabled ? "DeepSeek 已配置" : "本地模式 · 请选择行动";
  const story = elements.chronicle;
  story.replaceChildren();
  write(story, "p", view.opening);
  const narrated = new Set(view.history.filter(({ narration }) => narration).map(({ actionId }) => actionId));
  for (const entry of view.history) {
    if (narrated.has(entry.causedBy)) continue;
    const block = write(story, "div", "", "entry");
    write(block, "strong", entry.label);
    if (entry.check) {
      const { roll, attribute, training, circumstance, total, difficulty, success } = entry.check;
      write(block, "p", `d20 ${roll} · 属性 ${attribute} · 受训 ${training} · 情境 ${circumstance} · ${total} / ${difficulty} · ${success ? "成功" : "失败"}`, "roll");
    }
    if (entry.narration) write(block, "p", entry.narration, "story");
    else for (const event of entry.events) write(block, "p", event.narrative);
  }
  elements.ending.hidden = !view.ending;
  elements.ending.textContent = view.ending ? `本局结束 · ${endings[view.ending] ?? view.ending}` : "";
  story.scrollTop = story.scrollHeight;
  elements["action-text"].placeholder = view.cityRun
    ? "例如：我想在这里搜寻另一位御主留下的线索。"
    : "例如：在阅览室查异常的借阅记录。";

  const campaign = view.cityRun?.campaign;
  fillFacts(elements.state, [
    ["时段", String(view.turn)],
    ...(campaign && !view.ending ? [["阶段", campaign.phase === "finale"
      ? `终局 · 时段 ${campaign.closesAt} 截止` : `调查 · 时段 ${campaign.opensAt} 显现`]] : []),
    ...(campaign?.site ? [["阵眼", campaign.site.name]] : []),
    ["御主", view.player.name],
    ["英灵", `${view.servant.name} · ${view.servant.className}`],
    ["英灵能力", view.servant.ability],
    ...(view.servant.assistSkills?.length ? [["调查协助", view.servantAssistAvailable
      ? `本局可用一次 · ${view.servant.assistSkills.join("、")}` : "本局已使用"]] : []),
    ["令咒", String(view.commandSeals)],
    ...(view.cityRun ? [["开局种子", view.cityRun.seed]] : []),
  ]);
  elements["character-sheet"].hidden = !view.character;
  if (view.character) {
    const { card } = view.character;
    fillFacts(elements["character-sheet-info"], [
      ["属性", Object.entries(card.attributes).map(([name, value]) => `${name} ${value}`).join("、")],
      ["受训技能", card.trainedSkills.join("、")],
      ["背景标签", card.tags.join("、") || "无"],
      ["背景", card.background],
    ]);
  }
  elements.clues.replaceChildren();
  if (!view.clues.length) write(elements.clues, "li", "尚未确认线索", "muted");
  for (const clue of view.clues) {
    const item = write(elements.clues, "li", "");
    write(item, "strong", clue.title);
    write(item, "p", clue.detail);
  }
  elements["city-details"].hidden = !view.cityRun;
  if (view.cityRun) {
    elements["city-places"].replaceChildren();
    for (const place of view.cityRun.locations) {
      const here = view.cityRun.current.id === place.id;
      const item = write(elements["city-places"], "li", here ? `${place.name}（当前）` : place.name);
      if (here) item.setAttribute("aria-current", "location");
    }
    fillFacts(elements["city-opponents"], view.cityRun.rivals.map(({ name, status }) => [name, status]));
  }
  elements.pact.hidden = !view.pact;
  if (view.pact) fillFacts(elements["pact-info"], [
    ["你的承诺", view.pact.playerPromise],
    ["对方的承诺", view.pact.rivalPromise],
    ...(view.pact.sharedGoal ? [["共同目标", view.pact.sharedGoal]] : []),
    ["期限", `时段 ${view.pact.deadline} · ${pactStatuses[view.pact.status]}`],
  ]);
  elements.metrics.hidden = !view.ending;
  if (view.ending) {
    const { startedAt, endedAt, modelCalls, modelWaitMs, modelTokens } = view.metrics;
    fillFacts(elements["metrics-info"], [
      ["游玩时间", `${Math.max(0, Math.round(((endedAt ?? startedAt) - startedAt) / 1000))} 秒`],
      ["模型调用", `${modelCalls} 次 · ${modelTokens} tokens`],
      ["等待模型", `${(modelWaitMs / 1000).toFixed(1)} 秒`],
    ]);
  }

  elements.choices.replaceChildren();
  for (const option of view.actions) {
    const button = write(elements.choices, "button", option.label);
    button.type = "button";
    button.addEventListener("click", () => run(() => prepare({ choice: option.id })));
  }
  elements["preview-title"].textContent = preview?.label ?? "已确认的行动";
  elements["preview-risk"].textContent = preview?.risk ?? "可继续读取这项行动的结算结果。";
  elements["preview-check"].textContent = preview?.check
    ? `${preview.check.ability} / ${preview.check.skill} · 难度 ${preview.check.difficulty}`
    : "";
  elements["confirm-action"].textContent = pending ? "恢复结算" : "确认结算";
  updateControls();
}

async function run(operation) {
  if (busy) return;
  busy = true;
  elements.message.textContent = "";
  updateControls();
  try {
    await operation();
  } catch (error) {
    elements.message.textContent = error.message;
  } finally {
    busy = false;
    updateControls();
  }
}

function showGame(next) {
  localStorage.setItem(savedGameKey, next.id);
  sessionStorage.setItem(savedGameKey, next.id);
  view = next;
  preview = pending = retryStory = undefined;
  const latest = view.history.findLast(({ actorId }) => actorId === view.player.id);
  if (modelEnabled && latest && !latest.narration) retryStory = latest.actionId;
  render();
}

async function startGame(payload = {}) {
  showGame(await api("/api/games", payload));
}

async function resumeGame(id) {
  showGame(await api(`/api/games/${id}`));
}

async function recoverConfirmedAction() {
  const confirmed = localStorage.getItem(actionStorageKey(view.id));
  if (!confirmed) return;
  try {
    await resolveAction(confirmed);
  } catch (error) {
    elements.message.textContent = error.message;
  }
}

async function prepare(payload) {
  preview = await api(`/api/games/${view.id}/prepare`, payload);
  elements["action-text"].value = "";
  render();
  elements["preview-title"].scrollIntoView({ block: "nearest" });
}

async function narrate(actionId) {
  retryStory = actionId;
  await api(`/api/games/${view.id}/narrate`, { actionId });
  view = await api(`/api/games/${view.id}`);
  retryStory = undefined;
  render();
}

async function resolveAction(actionId) {
  pending = actionId;
  const storageKey = actionStorageKey(view.id);
  localStorage.setItem(storageKey, actionId);
  let resolution;
  try {
    resolution = await api(`/api/games/${view.id}/resolve`, { actionId });
  } catch (error) {
    if ([404, 409, 422].includes(error.status)) {
      localStorage.removeItem(storageKey);
      pending = preview = undefined;
      view = await api(`/api/games/${view.id}`);
    }
    render();
    throw error;
  }
  localStorage.removeItem(storageKey);
  pending = preview = retryStory = undefined;
  view = resolution.game;
  render();
  if (modelEnabled && !resolution.narration) await narrate(actionId);
}

elements["new-game"].addEventListener("click", () => run(startGame));
elements["new-city"].addEventListener("click", () => {
  elements["city-error"].hidden = true;
  elements["city-selection"].value = "random";
  elements["city-seed"].value = "";
  elements["city-reuse-option"].hidden = !view?.character;
  elements["city-reuse"].checked = Boolean(view?.character);
  elements["city-dialog"].showModal();
});
elements["close-city"].addEventListener("click", () => elements["city-dialog"].close());
elements["city-dialog"].addEventListener("cancel", (event) => {
  if (busy) event.preventDefault();
});
elements["city-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  run(async () => {
    const request = { mode: "campaign", city: elements["city-selection"].value, seed: elements["city-seed"].value };
    if (elements["city-reuse"].checked && view?.character) request.character = view.character.card;
    try {
      await startGame(request);
      elements["city-dialog"].close();
    } catch (error) {
      elements["city-error"].textContent = error.message;
      elements["city-error"].hidden = false;
    }
  });
});
function useSave(operation) {
  run(async () => {
    elements["saves-error"].hidden = true;
    try {
      await operation();
    } catch (error) {
      elements["saves-error"].textContent = error.message;
      elements["saves-error"].hidden = false;
    }
  });
}

elements["browse-saves"].addEventListener("click", () => {
  const list = elements["saves-list"];
  list.replaceChildren();
  elements["saves-dialog"].showModal();
  useSave(async () => {
    const saves = await api("/api/games");
    if (!saves.length) write(list, "li", "还没有存档。", "muted");
    for (const save of saves) {
      const item = write(list, "li", "");
      if (save.unavailable) {
        write(item, "strong", "此存档暂时无法读取");
        write(item, "p", save.id, "muted");
        continue;
      }
      const title = `${save.playerName}与${save.servantName}`;
      write(item, "strong", title);
      const ending = save.ending ? ` · ${endings[save.ending] ?? save.ending}` : "";
      write(item, "p", `${save.city} · ${save.scene} · 时段 ${save.turn}${ending}`, "muted");
      const actions = write(item, "div", "", "row");
      const resume = write(actions, "button", "打开存档");
      resume.type = "button";
      resume.addEventListener("click", () => useSave(async () => {
        await resumeGame(save.id);
        elements["saves-dialog"].close();
        await recoverConfirmedAction();
      }));
      const replay = write(actions, "button", "同开局重跑");
      replay.type = "button";
      replay.addEventListener("click", () => useSave(async () => {
        showGame(await api(`/api/games/${save.id}/replay`, {}));
        elements["saves-dialog"].close();
      }));
    }
  });
});
elements["close-saves"].addEventListener("click", () => elements["saves-dialog"].close());
elements["saves-dialog"].addEventListener("cancel", (event) => {
  if (busy) event.preventDefault();
});
elements["action-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const text = elements["action-text"].value.trim();
  if (text) run(() => prepare({ text }));
});
elements["confirm-action"].addEventListener("click", () => run(() => resolveAction(pending ?? preview.id)));
elements["cancel-action"].addEventListener("click", () => { preview = undefined; render(); });
elements["retry-story"].addEventListener("click", () => run(() => narrate(retryStory)));
bindCharacterBuilder(api, (character, campaign) => startGame(campaign ? { mode: "campaign", character } : { character }), () => modelEnabled);

run(async () => {
  const settings = await api("/api/settings");
  modelEnabled = settings.modelEnabled;
  for (const { id, name } of settings.cities ?? []) {
    const choice = write(elements["city-selection"], "option", name);
    choice.value = id;
  }
  const id = sessionStorage.getItem(savedGameKey) ?? localStorage.getItem(savedGameKey);
  if (!id) return startGame();
  try {
    await resumeGame(id);
  } catch (error) {
    if (error.status !== 404) throw error;
    return startGame();
  }
  await recoverConfirmedAction();
});
