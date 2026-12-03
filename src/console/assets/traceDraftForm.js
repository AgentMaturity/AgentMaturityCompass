const draftForm = document.getElementById("trace-draft");

draftForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = draftForm.querySelector("button");
  if (submit.disabled) return;
  submit.disabled = true;
  const status = document.getElementById("draft-status");
  const fields = new FormData(draftForm);
  const { agent, project, lease, event: eventId, csrf } = draftForm.dataset;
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
