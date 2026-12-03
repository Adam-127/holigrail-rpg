function field(parent, name, label, type, settings = {}) {
  const wrapper = document.createElement("label");
  const input = document.createElement("input");
  Object.assign(input, { name, type, ...settings });
  wrapper.append(input, document.createTextNode(label));
  parent.append(wrapper);
}

export function bindCharacterBuilder(api, startGame, hasModel) {
  const byId = (id) => document.getElementById(id);
  const launch = byId("edit-character");
  const dialog = byId("character-dialog");
  const form = byId("character-form");
  const error = byId("character-error");
  const suggest = byId("suggest-tags");
  const confirm = byId("summon-character");
  const loading = byId("character-loading");
  const close = byId("close-character");
  const back = byId("character-back");
  const feedback = byId("tag-feedback");
  const sections = [...form.querySelectorAll("[data-character-step]")];
  const draftKey = "holigrail.character-draft.v1";
  let settings;
  let busy = false;
  let current = 0;
  let preview;

  function readForm() {
    const data = new FormData(form);
    return {
      card: {
        name: data.get("name"), background: data.get("background"), tags: data.getAll("tags"),
        trainedSkills: data.getAll("skills"),
        attributes: Object.fromEntries(settings.attributes.map((attribute) => {
          const value = data.get(`attribute:${attribute}`);
          return [attribute, value ? Number(value) : null];
        })),
      },
      campaign: data.has("campaign"),
    };
  }

  function loadDraft() {
    try {
      const value = JSON.parse(sessionStorage.getItem(draftKey) ?? "null");
      return value?.card && Number.isInteger(value.step) ? value : null;
    } catch {
      return null;
    }
  }

  function storeDraft() {
    if (!settings) return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ step: current, ...readForm() }));
    } catch {}
    launch.textContent = "继续建卡";
  }

  function restoreDraft(draft) {
    current = draft && draft.step >= 0 && draft.step < settings.steps.length ? draft.step : 0;
    const card = draft?.card;
    form.elements.namedItem("name").value = card?.name ?? "";
    form.elements.namedItem("background").value = card?.background ?? "";
    form.elements.namedItem("campaign").checked = draft?.campaign ?? true;
    for (const attribute of settings.attributes) {
      const value = card?.attributes?.[attribute];
      form.elements.namedItem(`attribute:${attribute}`).value = value === null ? "" : value ?? "0";
    }
    for (const name of ["skills", "tags"]) {
      const selected = name === "skills" ? card?.trainedSkills : card?.tags;
      for (const input of form.querySelectorAll(`input[name="${name}"]`)) {
        input.checked = Array.isArray(selected) && selected.includes(input.value);
      }
    }
  }

  function showCounts() {
    if (!settings) return;
    const { card } = readForm();
    const left = settings.attributeBudget - Object.values(card.attributes).reduce((sum, value) => sum + (value ?? 0), 0);
    byId("attribute-count").textContent = left < 0
      ? `超出 ${-left} 点 · 每项 0–${settings.attributeMax} 点`
      : `剩余 ${left} 点 · 每项 0–${settings.attributeMax} 点`;
    byId("skill-count").textContent = `已选 ${card.trainedSkills.length} / ${settings.skillCount} 项`;
    byId("tag-count").textContent = `已选 ${card.tags.length} / ${settings.tagMax} 个`;
  }

  function showStep(focus = true) {
    const step = settings.steps[current];
    for (const section of sections) section.hidden = section.dataset.characterStep !== step.id;
    [...byId("character-steps").children].forEach((item, index) => {
      if (index === current) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    });
    back.hidden = current === 0;
    confirm.textContent = step.id === "confirm" ? "确认并召唤" : "下一步";
    showCounts();
    if (focus) sections.find((section) => !section.hidden)?.querySelector("h3")?.focus();
  }

  function showPreview({ character: { card }, servant }) {
    const summary = byId("character-preview");
    summary.replaceChildren();
    const rows = [
      ["御主", card.name], ["背景", card.background],
      ["属性", Object.entries(card.attributes).map(([label, value]) => `${label} ${value}`).join("、")],
      ["受训技能", card.trainedSkills.join("、")], ["背景标签", card.tags.join("、") || "无"],
      ["契约英灵", `${servant.name} · ${servant.className}`], ["能力", servant.ability],
    ];
    for (const [label, value] of rows) {
      const term = document.createElement("dt");
      const fact = document.createElement("dd");
      term.textContent = label;
      fact.textContent = value;
      summary.append(term, fact);
    }
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    suggest.disabled = confirm.disabled = back.disabled = close.disabled = true;
    error.hidden = true;
    try {
      await operation();
    } catch (failure) {
      error.textContent = failure.message || "建卡请求失败，请重试。";
      error.hidden = false;
    } finally {
      busy = false;
      suggest.disabled = confirm.disabled = !settings;
      back.disabled = close.disabled = false;
    }
  }

  if (loadDraft()) launch.textContent = "继续建卡";
  launch.addEventListener("click", () => {
    if (dialog.open) return;
    suggest.textContent = hasModel() ? "用 DeepSeek 建议标签" : "从背景建议标签";
    dialog.showModal();
    if (settings) return showStep();
    loading.hidden = false;
    run(async () => {
      try {
        settings = await api("/api/characters/options");
      } finally {
        loading.hidden = true;
      }
      byId("character-name").maxLength = settings.nameMax;
      byId("character-background").maxLength = settings.backgroundMax;
      for (const attribute of settings.attributes) {
        field(byId("character-attributes"), `attribute:${attribute}`, attribute, "number", {
          value: "0", min: "0", max: String(settings.attributeMax), step: "1", required: true,
        });
      }
      for (const skill of settings.skills) field(byId("character-skills"), "skills", skill, "checkbox", { value: skill });
      for (const tag of settings.tags) field(byId("character-tags"), "tags", tag, "checkbox", { value: tag });
      for (const step of settings.steps) {
        const label = document.createElement("li");
        label.textContent = step.label;
        byId("character-steps").append(label);
      }
      restoreDraft(loadDraft());
      if (settings.steps[current].id === "confirm") {
        try {
          preview = await api("/api/characters/preview", { card: readForm().card });
          showPreview(preview);
        } catch (failure) {
          current = 0;
          showStep();
          throw failure;
        }
      }
      showStep();
    });
  });

  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  close.addEventListener("click", () => {
    storeDraft();
    dialog.close();
  });
  back.addEventListener("click", () => {
    if (busy || current === 0) return;
    error.hidden = true;
    current -= 1;
    storeDraft();
    showStep();
  });
  form.addEventListener("input", () => {
    showCounts();
    storeDraft();
  });
  suggest.addEventListener("click", () => run(async () => {
    const background = byId("character-background").value.trim();
    if (!background) throw new Error("请先填写背景。");
    const result = await api("/api/characters/suggest-tags", { background });
    if (background !== byId("character-background").value.trim()) {
      feedback.textContent = "背景已修改，可以重新请求建议。";
      return;
    }
    for (const checkbox of form.querySelectorAll('input[name="tags"]')) {
      checkbox.checked = result.tags.includes(checkbox.value);
    }
    const source = result.source === "model" ? "DeepSeek" : "本地规则";
    feedback.textContent = result.tags.length ? `${source}已建议标签，可以修改后确认。` : "可以手动选择合适的标签。";
    showCounts();
    storeDraft();
  }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      if (!settings) return;
      const step = settings.steps[current];
      const { card, campaign } = readForm();
      if (step.id === "confirm") {
        await startGame(preview?.character.card ?? card, campaign);
        try { sessionStorage.removeItem(draftKey); } catch {}
        launch.textContent = "创建御主";
        preview = undefined;
        restoreDraft(null);
        dialog.close();
        return;
      }
      if (settings.steps[current + 1].id === "confirm") {
        const nextPreview = await api("/api/characters/preview", { card });
        if (JSON.stringify(card) !== JSON.stringify(readForm().card)) return;
        preview = nextPreview;
        showPreview(preview);
      } else {
        await api("/api/characters/validate", { step: step.id, card });
        if (JSON.stringify(card) !== JSON.stringify(readForm().card)) return;
      }
      current += 1;
      storeDraft();
      showStep();
    });
  });
}
