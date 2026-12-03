import { bindCharacterBuilder } from "./character.js";

const elements = Object.fromEntries([
  "new-game", "new-city", "edit-character", "city", "scene", "chronicle", "ending", "preview", "preview-title", "preview-risk", "preview-check",
  "play-area", "scene-art", "scene-turn", "action-console",
  "opening-status", "people-panel", "people", "preview-cost", "preview-evidence",
  "npc-scenes", "npc-scene-current", "npc-scene-events",
  "scene-dialogue", "dialogue-card", "dialogue-dialog", "dialogue-title", "dialogue-portrait", "dialogue-state", "dialogue-background", "dialogue-log", "dialogue-topics", "dialogue-form",
  "dialogue-text", "dialogue-status", "dialogue-actions-panel", "dialogue-actions", "dialogue-error", "close-dialogue", "send-dialogue",
  "confirm-action", "cancel-action", "action-form", "action-label", "action-text", "send-action", "send-scene-action", "model-status",
  "choices", "message", "retry-story", "state", "clues", "pact", "pact-info", "metrics", "metrics-info",
  "character-sheet", "character-sheet-info",
  "city-details", "city-places", "city-opponents", "city-dialog", "city-form", "city-seed", "city-selection", "city-reuse-option",
  "city-reuse", "city-error", "close-city", "confirm-city",
  "browse-saves", "saves-dialog", "close-saves", "saves-list", "saves-error",
].map((id) => [id, document.getElementById(id)]));

const savedGameKey = "holigrail.game";
const actionStorageKey = (gameId) => `holigrail.confirmed-action.${gameId}`;
const endings = { allied: "兑现盟约", truce: "短暂停战", retreated: "撤离", claimed: "独自夺杯", defeated: "失利" };
const dialogueSources = { model: "模型回应", local: "本地回应", rules: "规则记录" };
const scenePhases = { talking: "交涉中", fighting: "交战中", closed: "已结束" };
const pactStatuses = { active: "待兑现", kept: "已履约", broken: "已背约", expired: "已逾期", "goal-abandoned": "已履约，放弃共同目标" };
const cityArtwork = new Map([["上海", "shanghai"], ["南京", "nanjing"], ["杭州", "hangzhou"]]);
const portraits = new Map([["沈栖迟", "shen"], ["陆照秋", "lu"], ["顾见川", "gu"]]);
let view;
let preview;
let pending;
let retryStory;
let modelEnabled = false;
let busy = false;
let room;
let dialogueRetry;
let openingStatus;
let sceneDialogue = false;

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
  const addressed = sceneDialogue && room?.person.canSpeak ? room.person : null;
  elements["play-area"].toggleAttribute("data-conversation", sceneDialogue);
  elements.preview.hidden = !showPreview;
  elements["action-console"].hidden = !view || Boolean(view.ending) || showPreview;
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
  elements["action-label"].textContent = addressed ? `对${addressed.name}说什么？` : "你打算怎么做？";
  elements["send-action"].textContent = addressed ? "发送对话" : "提交行动";
  elements["send-action"].disabled = busy || (!modelEnabled && !addressed);
  elements["action-text"].disabled = busy || (!modelEnabled && !addressed);
  elements["send-scene-action"].hidden = !addressed || !modelEnabled;
  elements["send-scene-action"].disabled = busy;
  if (addressed) elements["action-text"].placeholder = "例如：今晚你巡查时看见了什么？";
  elements["retry-story"].disabled = busy;
  elements["retry-story"].hidden = !retryStory;
  for (const button of elements.choices.querySelectorAll("button")) button.disabled = busy;
  for (const button of elements.people.querySelectorAll("button")) button.disabled = busy || showPreview;
  for (const button of elements["saves-list"].querySelectorAll("button")) button.disabled = busy;
  elements["close-dialogue"].disabled = busy;
  elements["send-dialogue"].disabled = busy;
  elements["dialogue-text"].disabled = busy;
  for (const button of elements["dialogue-topics"].querySelectorAll("button")) button.disabled = busy || showPreview;
  for (const button of elements["dialogue-actions"].querySelectorAll("button")) button.disabled = busy || showPreview;
}

function renderSceneArt() {
  const image = elements["scene-art"];
  const city = cityArtwork.get(view.city) ?? "shanghai";
  if (image.dataset.city !== city) {
    const scene = `/art/${city}-night`;
    image.dataset.city = city;
    image.sizes = "(max-width: 900px) calc(100vw - 24px), (max-width: 1600px) 71vw, 1120px";
    image.srcset = `${scene}-mobile.webp 900w, ${scene}.webp 1600w`;
    image.src = `${scene}.webp`;
    image.hidden = false;
  }
  elements["scene-turn"].textContent = `时段 ${view.turn}`;
  elements["scene-turn"].hidden = false;
}

function renderEmblem(emblem, person, showPortrait) {
  emblem.setAttribute("aria-hidden", "true");
  emblem.dataset.role = person.id;
  const portrait = showPortrait ? portraits.get(person.name) : undefined;
  if (portrait) emblem.dataset.portrait = portrait;
  else delete emblem.dataset.portrait;
}

function renderReceipt(block, entry) {
  const receipt = entry.receipt;
  if (!receipt) return;
  const target = view.people.find(({ id }) => id === receipt.targetActorId);
  const details = write(block, "details", "", "receipt");
  write(details, "summary", "判定明细");
  const facts = write(details, "dl", "");
  fillFacts(facts, [
    ...(target ? [["行动对象", target.name]] : []),
    ["实际消耗", `时段 ${receipt.timeSpent}${receipt.timeSpent !== receipt.timeCost ? `（预计 ${receipt.timeCost}）` : ""} · 令咒 ${receipt.sealsSpent}`],
    ...(entry.check ? [["难度来源", `${receipt.intent.kind === "improvise" ? "临场难度档" : "战役规则"} · DC ${entry.check.difficulty}`]] : []),
  ]);
}

function renderPeople() {
  elements["people-panel"].hidden = !view.people.length;
  elements.people.replaceChildren();
  for (const person of view.people) {
    const button = write(elements.people, "button", "", "person");
    button.type = "button";
    button.dataset.actor = person.id;
    if (person.id === "servant") button.setAttribute("aria-haspopup", "dialog");
    else {
      button.setAttribute("aria-controls", "scene-dialogue");
      button.setAttribute("aria-expanded", String(sceneDialogue && room?.person.id === person.id));
    }
    renderEmblem(write(button, "span", "", "person-emblem"), person, sceneDialogue);
    write(button, "strong", person.name);
    write(button, "span", `${person.title} · ${person.attitude}`, "muted");
    write(button, "span", person.canSpeak ? "交谈" : person.exchanges ? "查看对话" : "查看联络", "person-link");
    button.addEventListener("click", () => run(() => openDialogue(person.id)));
  }
}

function renderNpcScenes({ current, events }) {
  elements["npc-scenes"].hidden = current.length === 0 && events.length === 0;
  const active = elements["npc-scene-current"];
  const history = elements["npc-scene-events"];
  active.replaceChildren();
  history.replaceChildren();
  for (const scene of current) {
    const card = write(active, "div", "", "npc-scene-status");
    write(card, "strong", `${scene.label} · ${scenePhases[scene.phase]} · ${scene.relationship}`);
    write(card, "p", scene.participants.join(" 与 ") + (scene.canMediate ? " · 可尝试调停" : ""), "muted");
    if (scene.combatants) {
      write(card, "p", scene.combatants.map((fighter) => `${fighter.name}的使魔 ${fighter.hp}/${fighter.maxHp} HP`).join(" · "));
    }
  }
  for (const event of events.slice(-8)) {
    const block = write(history, "li", "");
    write(block, "p", `时段 ${event.turn} · ${event.label}`, "muted");
    write(block, "p", event.narrative);
    if (event.lines) {
      const dialogue = write(block, "div", "", "npc-scene-lines");
      for (const line of event.lines) write(dialogue, "p", `${line.name}「${line.text}」`);
    }
    if (event.attacks?.length) {
      const rolls = write(block, "details", "", "npc-scene-rolls");
      write(rolls, "summary", `查看第 ${event.round} 轮判定`);
      if (event.initiative) {
        write(rolls, "p", "先攻 " + event.initiative.map(({ name, roll, total }) => `${name} d20 ${roll} → ${total}`).join(" · "));
      }
      for (const attack of event.attacks) {
        const result = attack.hit ? `命中 · 伤害 ${attack.damage} · 目标 HP ${attack.remaining}` : "未命中";
        write(rolls, "p", `${attack.actor} → ${attack.target} · d20 ${attack.roll} + ${attack.bonus} = ${attack.total} / AC ${attack.ac} · ${result}`);
      }
    }
  }
}

function render() {
  if (!view) return updateControls();
  elements.city.textContent = view.city;
  elements.scene.textContent = view.scene;
  renderSceneArt();
  elements["model-status"].textContent = modelEnabled ? "DeepSeek 已配置" : "本地模式 · 可选择行动或与人物交谈";
  elements["opening-status"].hidden = openingStatus?.id !== view.id || Boolean(view.openingNarrative);
  elements["opening-status"].textContent = openingStatus?.loading ? "正在生成开场细节…" : "已使用本地开场文案";
  const story = elements.chronicle;
  story.replaceChildren();
  write(story, "p", view.opening);
  if (view.openingNarrative) write(story, "p", view.openingNarrative, "opening-narrative");
  const narrated = new Set(view.history.filter(({ narration }) => narration).map(({ actionId }) => actionId));
  for (const entry of view.history) {
    if (narrated.has(entry.causedBy)) continue;
    const block = write(story, "div", "", "entry");
    write(block, "strong", entry.label);
    if (entry.check) {
      const { roll, attribute, training, circumstance, total, difficulty, success } = entry.check;
      const receipt = write(block, "p", `d20 ${roll} · 属性 ${attribute} · 受训 ${training} · 情境 ${circumstance} · ${total} / ${difficulty} · ${success ? "成功" : "失败"}`, "roll");
      receipt.dataset.outcome = success ? "success" : "failure";
    }
    if (entry.narration) write(block, "p", entry.narration, "story");
    else for (const event of entry.events) write(block, "p", event.narrative);
    if (entry.actorId === view.player.id) renderReceipt(block, entry);
  }
  elements.ending.hidden = !view.ending;
  const endingLabel = view.ending === "allied" && view.cityRun?.campaign ? "共同夺得并封存圣杯" : endings[view.ending] ?? view.ending;
  elements.ending.textContent = endingLabel ? `本局结束 · ${endingLabel}` : "";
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
    if (option.id.startsWith("rapport:")) continue;
    const button = write(elements.choices, "button", option.label);
    button.type = "button";
    if (view.version === 0 && view.openingChoices?.includes(option.id)) {
      button.dataset.suggested = "";
      write(button, "span", "建议", "choice-suggestion");
    }
    button.addEventListener("click", () => run(() => prepare({ choice: option.id })));
  }
  elements["preview-title"].textContent = preview?.label ?? "已确认的行动";
  elements["preview-risk"].textContent = preview?.risk ?? "可继续读取这项行动的结算结果。";
  const check = preview?.check;
  elements["preview-check"].textContent = check
    ? `${check.ability} / ${check.skill} · DC ${check.difficulty}${preview.interpretation?.difficultyBasis
      ? "（本地按难度档换算）" : ""} · d20 + 属性 ${check.attribute} + 受训 ${check.training} + 情境 (${check.circumstance})`
    : preview ? "无需掷骰" : "";
  const target = view.people.find(({ id }) => id === preview?.targetActorId);
  elements["preview-cost"].textContent = preview ? `${target ? `对象 ${target.name} · ` : ""}时段 ${preview.timeCost} · 令咒 ${preview.sealCost?.amount ?? 0}${preview.sealCost?.when === "success" ? "（成交后）" : ""}` : "";
  const interpretation = preview?.interpretation;
  elements["preview-evidence"].hidden = !interpretation;
  elements["preview-evidence"].textContent = interpretation ? `依据「${interpretation.evidence}」${interpretation.constraints.length
    ? ` · 保留限制「${interpretation.constraints.join("」「")}」` : ""}${interpretation.difficultyBasis
    ? ` · 难度依据「${interpretation.difficultyBasis}」` : ""}` : "";
  elements["confirm-action"].textContent = pending ? "恢复结算" : "确认结算";
  renderPeople();
  renderNpcScenes(view.npcScenes);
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
  room = dialogueRetry = undefined;
  sceneDialogue = false;
  elements["scene-dialogue"].hidden = true;
  elements["dialogue-dialog"].append(elements["dialogue-card"]);
  openingStatus = undefined;
  preview = pending = retryStory = undefined;
  elements["action-text"].value = "";
  const latest = view.history.findLast(({ actorId }) => actorId === view.player.id);
  if (modelEnabled && latest && !latest.narration) retryStory = latest.actionId;
  render();
}

async function generateOpening(next) {
  if (!modelEnabled || next.openingNarrative) return;
  openingStatus = { id: next.id, loading: true };
  render();
  try {
    const { narrative, suggestions } = await api(`/api/games/${next.id}/opening`, {});
    if (view.id === next.id && narrative) {
      view.openingNarrative = narrative;
      view.openingChoices = suggestions;
    }
  } catch {
    // 开场正文已可游玩，模型服务可稍后继续处理其他回合。
  } finally {
    if (view.id === next.id) {
      openingStatus.loading = false;
      render();
    }
  }
}

async function startGame(payload = {}) {
  const next = await api("/api/games", payload);
  showGame(next);
  void generateOpening(next);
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
  const response = await api(`/api/games/${view.id}/prepare`, payload);
  if (response.clarification) {
    elements.message.textContent = response.clarification;
    elements["action-text"].focus();
    return;
  }
  preview = response;
  render();
  if (!elements["dialogue-dialog"].open) focusPreview();
}

function focusPreview() {
  elements["preview-title"].focus({ preventScroll: true });
  elements["preview-title"].scrollIntoView({ block: "nearest" });
}

function dialoguePath(actorId) {
  return `/api/games/${view.id}/dialogue/${actorId}`;
}

function renderDialogue() {
  const { person, history, topics, actions } = room;
  elements["dialogue-title"].textContent = person.name;
  elements["dialogue-state"].textContent = `${person.title} · ${person.attitude} · ${person.channel}`;
  elements["dialogue-background"].textContent = person.background;
  renderEmblem(elements["dialogue-portrait"], person, true);
  const log = elements["dialogue-log"];
  log.replaceChildren();
  if (!history.length) {
    write(log, "p", person.canSpeak ? `选一个话题，或在${sceneDialogue ? "下方行动框" : "这里"}写下你想说的话。` : "这位人物暂时无法交谈。", "muted");
  }
  for (const entry of history) {
    const exchange = write(log, "article", "", "dialogue-exchange");
    write(exchange, "p", `${entry.scene} · 时段 ${entry.turn}`, "muted exchange-time");
    for (const [speaker, line] of [["你", entry.text], [person.name, entry.reply]]) {
      const turn = write(exchange, "div", "", "dialogue-turn");
      write(turn, "strong", speaker);
      write(turn, "p", line);
    }
  }
  log.scrollTop = log.scrollHeight;
  elements["dialogue-form"].hidden = sceneDialogue || !person.canSpeak;
  elements["dialogue-status"].textContent = history.length
    ? `时段消耗 0 · ${dialogueSources[history.at(-1).source]}`
    : "时段消耗 0";
  const topicsBar = elements["dialogue-topics"];
  topicsBar.replaceChildren();
  for (const topic of topics) {
    const button = write(topicsBar, "button", topic.label);
    button.type = "button";
    button.addEventListener("click", () => useDialogue(() => sendDialogue({ topic: topic.id })));
  }
  elements["dialogue-actions-panel"].hidden = !actions.length;
  const actionBar = elements["dialogue-actions"];
  actionBar.replaceChildren();
  for (const action of actions) {
    const button = write(actionBar, "button", action.label);
    button.type = "button";
    button.addEventListener("click", () => useDialogue(async () => {
      await prepare({ choice: action.id, targetActorId: person.id });
      if (elements["dialogue-dialog"].open) elements["dialogue-dialog"].close();
      focusPreview();
    }));
  }
  updateControls();
}

async function openDialogue(actorId) {
  room = await api(dialoguePath(actorId));
  sceneDialogue = actorId !== "servant";
  elements["scene-dialogue"].hidden = !sceneDialogue;
  const container = sceneDialogue ? elements["scene-dialogue"] : elements["dialogue-dialog"];
  container.append(elements["dialogue-card"]);
  elements["dialogue-error"].hidden = true;
  elements["dialogue-actions-panel"].open = false;
  elements["dialogue-text"].value = "";
  renderDialogue();
  renderPeople();
  if (sceneDialogue) {
    elements["dialogue-title"].focus({ preventScroll: true });
    const sideBySide = window.matchMedia("(min-width: 1230px)").matches;
    container.scrollIntoView({ block: sideBySide ? "nearest" : "start" });
  } else {
    elements["dialogue-dialog"].showModal();
  }
}

function closeDialogue() {
  if (elements["dialogue-dialog"].open) {
    elements["dialogue-dialog"].close();
    return;
  }
  const actor = room?.person.id;
  room = undefined;
  sceneDialogue = false;
  elements["scene-dialogue"].hidden = true;
  render();
  focusPerson(actor);
}

function focusPerson(actor) {
  const trigger = [...elements.people.querySelectorAll("button")].find((button) => button.dataset.actor === actor);
  trigger?.focus();
}

function useDialogue(operation) {
  run(async () => {
    elements["dialogue-error"].hidden = true;
    try {
      await operation();
    } catch (error) {
      elements["dialogue-error"].textContent = error.message;
      elements["dialogue-error"].hidden = false;
    }
  });
}

async function sendDialogue(payload) {
  const path = dialoguePath(room.person.id);
  const signature = JSON.stringify([path, payload]);
  if (dialogueRetry?.signature !== signature) {
    dialogueRetry = { signature, requestId: crypto.randomUUID() };
  }
  elements["dialogue-status"].textContent = `${room.person.name}正在回应…`;
  try {
    room = await api(path, { ...payload, requestId: dialogueRetry.requestId });
    dialogueRetry = undefined;
  } catch (error) {
    if (error.status === 409) {
      dialogueRetry = undefined;
      const latest = await api(path).catch(() => undefined);
      if (latest) {
        room = latest;
        renderDialogue();
      }
    }
    elements["dialogue-status"].textContent = "可以重试发送";
    throw error;
  }
  if (payload.text) (sceneDialogue ? elements["action-text"] : elements["dialogue-text"]).value = "";
  view.people = view.people.map((person) => person.id === room.person.id ? room.person : person);
  renderDialogue();
  renderPeople();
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
  elements["action-text"].value = "";
  view = { ...resolution.game, openingNarrative: resolution.game.openingNarrative ?? view.openingNarrative };
  render();
  if (sceneDialogue && room) {
    const latest = await api(dialoguePath(room.person.id)).catch(() => undefined);
    if (latest) {
      room = latest;
      renderDialogue();
    } else {
      closeDialogue();
    }
  }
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
        const next = await api(`/api/games/${save.id}/replay`, {});
        showGame(next);
        elements["saves-dialog"].close();
        void generateOpening(next);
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
  if (!text) return;
  if (sceneDialogue && room?.person.canSpeak) {
    if (event.submitter === elements["send-scene-action"]) {
      run(() => prepare({ text, targetActorId: room.person.id }));
    } else {
      useDialogue(() => sendDialogue({ text }));
    }
  } else {
    run(() => prepare({ text }));
  }
});
elements["close-dialogue"].addEventListener("click", closeDialogue);
elements["dialogue-dialog"].addEventListener("cancel", (event) => {
  if (busy) event.preventDefault();
});
elements["dialogue-dialog"].addEventListener("close", () => {
  if (!preview && !pending && room) focusPerson(room.person.id);
});
elements["dialogue-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const text = elements["dialogue-text"].value.trim();
  if (text) useDialogue(() => sendDialogue({ text }));
});
elements["confirm-action"].addEventListener("click", () => run(() => resolveAction(pending ?? preview.id)));
elements["cancel-action"].addEventListener("click", () => { preview = undefined; render(); elements["action-text"].focus(); });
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
