function field(parent, name, label, type, settings = {}) {
  const wrapper = document.createElement("label");
  const input = document.createElement("input");
  Object.assign(input, { name, type, ...settings });
  wrapper.append(input, document.createTextNode(label));
  parent.append(wrapper);
}

export function bindCharacterBuilder(api, startGame, hasModel) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId("character-dialog");
  const form = byId("character-form");
  const error = byId("character-error");
  const suggest = byId("suggest-tags");
  const confirm = byId("summon-character");
  const back = byId("close-character");
  const feedback = byId("tag-feedback");
  let settings;
  let busy = false;

  function scores(data) {
    return Object.fromEntries(settings.attributes.map((attribute) => [attribute, Number(data.get(`attribute:${attribute}`))]));
  }

  function showCounts() {
    if (!settings) return;
    const data = new FormData(form);
    const left = settings.attributeBudget - Object.values(scores(data)).reduce((sum, value) => sum + value, 0);
    byId("attribute-count").textContent = left < 0
      ? `超出 ${-left} 点 · 每项 0–${settings.attributeMax} 点`
      : `剩余 ${left} 点 · 每项 0–${settings.attributeMax} 点`;
    byId("skill-count").textContent = `已选 ${data.getAll("skills").length} / ${settings.skillCount} 项`;
    byId("tag-count").textContent = `已选 ${data.getAll("tags").length} / ${settings.tagMax} 个`;
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    suggest.disabled = confirm.disabled = back.disabled = true;
    error.hidden = true;
    try {
      await operation();
    } catch (failure) {
      error.textContent = failure.message || "建卡请求失败，请重试。";
      error.hidden = false;
    } finally {
      busy = false;
      suggest.disabled = confirm.disabled = !settings;
      back.disabled = false;
    }
  }

  byId("edit-character").addEventListener("click", () => {
    if (dialog.open) return;
    suggest.textContent = hasModel() ? "用 DeepSeek 建议标签" : "从背景建议标签";
    dialog.showModal();
    if (settings) return;
    run(async () => {
      settings = await api("/api/characters/options");
      byId("character-name").maxLength = settings.nameMax;
      byId("character-background").maxLength = settings.backgroundMax;
      for (const attribute of settings.attributes) {
        field(byId("character-attributes"), `attribute:${attribute}`, attribute, "number", {
          value: "0", min: "0", max: String(settings.attributeMax), step: "1", required: true,
        });
      }
      for (const skill of settings.skills) field(byId("character-skills"), "skills", skill, "checkbox", { value: skill });
      for (const tag of settings.tags) field(byId("character-tags"), "tags", tag, "checkbox", { value: tag });
      showCounts();
    });
  });

  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  back.addEventListener("click", () => dialog.close());
  form.addEventListener("input", showCounts);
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
  }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      if (!settings) return;
      const data = new FormData(form);
      const attributes = scores(data);
      const trainedSkills = data.getAll("skills");
      const tags = data.getAll("tags");
      if (Object.values(attributes).reduce((sum, value) => sum + value, 0) !== settings.attributeBudget) {
        throw new Error(`请分配完 ${settings.attributeBudget} 点属性。`);
      }
      if (trainedSkills.length !== settings.skillCount) throw new Error(`请选择 ${settings.skillCount} 项受训技能。`);
      if (tags.length > settings.tagMax) throw new Error(`背景标签至多 ${settings.tagMax} 个。`);
      await startGame({ name: data.get("name"), background: data.get("background"), attributes, trainedSkills, tags }, data.has("campaign"));
      dialog.close();
    });
  });
}
