const draftForm = document.getElementById("trace-draft");

if (draftForm) {
  const type = draftForm.elements.rubricType;
  const selectType = () => {
    for (const group of draftForm.querySelectorAll("fieldset[data-types]")) {
      const inactive = !group.dataset.types.split(" ").includes(type.value);
      group.disabled = inactive;
      group.hidden = inactive;
    }
  };
  type.addEventListener("change", selectType);
  selectType();

  const list = document.getElementById("category-list");
  const add = document.getElementById("add-category");
  const remove = document.getElementById("remove-category");
  const updateButtons = () => {
    add.disabled = list.childElementCount >= 64;
    remove.disabled = list.childElementCount <= 2;
  };
  const appendCategory = () => {
    const label = document.createElement("label");
    label.textContent = "Category " + (list.childElementCount + 1);
    const field = document.createElement("textarea");
    field.name = "category";
    field.rows = 1;
    field.maxLength = 256;
    field.required = true;
    label.append(field);
    list.append(label);
    updateButtons();
    return field;
  };
  appendCategory();
  appendCategory();
  add.addEventListener("click", () => appendCategory().focus());
  remove.addEventListener("click", () => {
    list.lastElementChild.remove();
    updateButtons();
    list.lastElementChild.querySelector("textarea").focus();
  });
}

draftForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = draftForm.querySelector("button[type=submit]");
  if (submit.disabled) return;
  const status = document.getElementById("draft-status");
  const fields = new FormData(draftForm);
  const { agent, project, lease, event: eventId, csrf } = draftForm.dataset;
  const type = fields.get("rubricType");
  let rubricDefinition;
  if (type !== "reference") {
    const instruction = fields.get("instruction").trim();
    const base = { version: 1, subject: "span", type, instruction };
    let error;
    if (type === "numeric") {
      const minimum = draftForm.elements.minimum.valueAsNumber;
      const maximum = draftForm.elements.maximum.valueAsNumber;
      rubricDefinition = { ...base, minimum, maximum, direction: fields.get("direction") };
      if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum > maximum)
        error = "Enter a finite score range with the minimum at or below the maximum.";
    } else if (type === "categorical") {
      const categories = fields.getAll("category").map((value) => value.trim());
      rubricDefinition = { ...base, categories, direction: "nominal" };
      if (categories.includes("") || new Set(categories).size !== categories.length)
        error = "Enter a distinct, nonblank name for each category.";
    } else {
      error = "Select an answer type.";
    }
    if (!instruction) error = "Enter a rubric instruction for the reviewers.";
    if (error) {
      status.textContent = error;
      status.focus();
      return;
    }
  }
  submit.disabled = true;
  try {
    const response = await fetch(draftForm.action, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        "x-amc-native-intent": "task-workspace-v1",
        "x-amc-native-csrf": csrf,
      },
      body: JSON.stringify({
        source: { agentId: agent, projectId: project, leaseId: lease, eventId },
        dataset: fields.get("datasetName").trim(),
        expectedHead: fields.get("head").trim(),
        prompt: fields.get("prompt"),
        rubricDefinition,
        reviewers: [fields.get("first").trim(), fields.get("second").trim()],
      }),
    });
    const result = await response.json();
    if (response.ok) {
      status.textContent =
        (result.created ? "Assigned draft " : "Existing draft ") + result.id;
      draftForm.remove();
    } else {
      status.textContent = result.message || "The draft could not be created.";
    }
  } catch {
    status.textContent =
      "The response is unavailable. Retry with the same details to recover this draft.";
  } finally {
    submit.disabled = false;
    status.focus();
  }
});
