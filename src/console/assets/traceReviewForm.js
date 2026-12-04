const form = document.getElementById("trace-review");
if (form)
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (form.dataset.pending) return;
    const output = document.getElementById("review-status");
    const announce = (message) => {
      output.textContent = message;
      output.focus();
    };
    const decision = event.submitter?.value;
    const answer = form.elements.answer.value;
    const reason = form.elements.recusal.value;
    let action;
    if (decision === "answer") {
      if (!answer.trim()) {
        announce("Enter an answer before submitting.");
        return;
      }
      const kind = form.dataset.kind;
      action = {
        action: "label",
        label: { kind, value: kind === "numeric" ? Number(answer) : answer },
      };
    } else if (decision === "reject" || decision === "abstain") {
      action = { action: "label", label: { kind: decision } };
    } else if (decision === "recuse") {
      if (!reason.trim()) {
        announce("Enter a reason for recusal.");
        return;
      }
      action = { action: "recuse", reason };
    } else return;
    form.dataset.pending = "1";
    try {
      const reply = await fetch("trace-reviews", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-amc-native-intent": "task-workspace-v1",
          "x-amc-native-csrf": form.dataset.csrf,
        },
        body: JSON.stringify({
          id: form.dataset.id,
          sequence: Number(form.dataset.sequence),
          rubric: form.dataset.rubric,
          action,
        }),
      });
      const result = await reply.json();
      if (reply.ok) form.remove();
      announce(
        result.message || "Review unavailable. Reopen your assignments."
      );
    } catch {
      announce(
        "The result is unavailable. Reopen your assignments to check its status."
      );
    } finally {
      delete form.dataset.pending;
    }
  });
