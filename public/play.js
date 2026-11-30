const elements = Object.fromEntries([
  "new-game", "city", "scene", "chronicle", "ending", "preview", "preview-title", "preview-risk", "preview-check",
  "confirm-action", "cancel-action", "action-form", "action-text", "send-action", "model-status",
  "choices", "message", "retry-story", "state", "clues", "pact", "pact-info", "metrics", "metrics-info",
].map((id) => [id, document.getElementById(id)]));

const savedGameKey = "holigrail.game";
const actionStorageKey = (gameId) => `holigrail.confirmed-action.${gameId}`;
const endings = { allied: "兑现盟约", truce: "短暂停战", retreated: "撤离" };
const pactStatuses = { active: "待兑现", kept: "已履约", broken: "已背约", expired: "已逾期" };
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
  elements["confirm-action"].disabled = busy;
  elements["cancel-action"].disabled = busy || Boolean(pending);
  elements["send-action"].disabled = busy || !modelEnabled;
  elements["action-text"].disabled = busy || !modelEnabled;
  elements["retry-story"].disabled = busy;
  elements["retry-story"].hidden = !retryStory;
  for (const button of elements.choices.querySelectorAll("button")) button.disabled = busy;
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

  fillFacts(elements.state, [
    ["时段", String(view.turn)],
    ["御主", view.player.name],
    ["英灵", `${view.servant.name} · ${view.servant.className}`],
    ["令咒", String(view.commandSeals)],
  ]);
  elements.clues.replaceChildren();
  if (!view.clues.length) write(elements.clues, "li", "尚未确认线索", "muted");
  for (const clue of view.clues) {
    const item = write(elements.clues, "li", "");
    write(item, "strong", clue.title);
    write(item, "p", clue.detail);
  }
  elements.pact.hidden = !view.pact;
  if (view.pact) fillFacts(elements["pact-info"], [
    ["你的承诺", view.pact.playerPromise],
    ["对方的承诺", view.pact.rivalPromise],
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

async function startGame() {
  const next = await api("/api/games", {});
  localStorage.setItem(savedGameKey, next.id);
  sessionStorage.setItem(savedGameKey, next.id);
  view = next;
  preview = pending = retryStory = undefined;
  render();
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
elements["action-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const text = elements["action-text"].value.trim();
  if (text) run(() => prepare({ text }));
});
elements["confirm-action"].addEventListener("click", () => run(() => resolveAction(pending ?? preview.id)));
elements["cancel-action"].addEventListener("click", () => { preview = undefined; render(); });
elements["retry-story"].addEventListener("click", () => run(() => narrate(retryStory)));

run(async () => {
  ({ modelEnabled } = await api("/api/settings"));
  const id = sessionStorage.getItem(savedGameKey) ?? localStorage.getItem(savedGameKey);
  if (!id) return startGame();
  try {
    view = await api(`/api/games/${id}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    return startGame();
  }
  sessionStorage.setItem(savedGameKey, view.id);
  const latest = view.history.findLast(({ actorId }) => actorId === view.player.id);
  if (modelEnabled && latest && !latest.narration) retryStory = latest.actionId;
  render();
  const confirmed = localStorage.getItem(actionStorageKey(view.id));
  if (confirmed) await resolveAction(confirmed);
});
