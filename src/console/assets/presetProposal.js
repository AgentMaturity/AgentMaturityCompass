import { apiNativeRequest } from "./api.js";

export function bindPresetProposal(card, me) {
  if (!me?.roles?.includes("OWNER") || !me.nativeCsrfToken || me.userId === "local-demo") return;
  const form = document.createElement("form");
  form.className = "card";
  form.innerHTML = `<h2>Local agent preset</h2>
    <p>Try a task with the offline stand-in model. This preset has no tools or delegation. Previewing saves nothing.</p>
    <div class="row wrap">
      <label>New preset ID <input name="id" required maxlength="63" placeholder="notes"></label>
      <label>Preset description <input name="description" maxlength="240" placeholder="Draft meeting notes"></label>
      <label>Clone signed preset (optional) <input name="clone" maxlength="63"></label>
    </div>
    <p role="status" aria-live="polite"></p>
    <div class="row wrap"><button type="submit">Preview preset</button>
    <button type="button" hidden>Approve preset</button></div>`;
  const status = form.querySelector('[role="status"]');
  const approve = form.querySelector('[type="button"]');
  const preview = form.querySelector('[type="submit"]');
  let digest, revision = 0;
  form.addEventListener("input", () => {
    revision++;
    approve.hidden = true;
    digest = undefined;
    status.textContent = "";
  });
  async function submit(sign) {
    if (preview.disabled || (sign && !digest) || !form.reportValidity()) return;
    const data = new FormData(form);
    const body = { id: data.get("id"), description: data.get("description") || undefined,
      clone: data.get("clone") || undefined, approve: sign ? digest : undefined };
    const submitted = revision;
    preview.disabled = true;
    approve.hidden = true;
    digest = undefined;
    for (const input of form.querySelectorAll("input")) input.readOnly = true;
    status.textContent = sign ? "Signing the reviewed preset…" : "Checking the signed presets…";
    try {
      const row = await apiNativeRequest("/api/v1/agents/proposals", { method: "POST", nativeCsrfToken: me.nativeCsrfToken, body });
      if (revision !== submitted) return;
      const p = row.preset;
      if (row.approved) {
        status.textContent = "Signed " + p.id + ". Run it with amc agent-loop run hello --preset " + p.id;
        return;
      }
      status.textContent = [p.id, p.description, p.model, "No tools or delegation", (p.maxSteps ?? "Default") + " steps",
        (p.maxTokens ?? "Default") + " tokens", "SHA-256 " + row.digest].join(" · ");
      digest = row.digest;
      approve.hidden = false;
    } catch (error) {
      status.textContent = error.message || "Check the preset and preview it again.";
    } finally {
      preview.disabled = false;
      for (const input of form.querySelectorAll("input")) input.readOnly = false;
    }
  }
  form.addEventListener("submit", e => { e.preventDefault(); void submit(false); });
  approve.addEventListener("click", () => void submit(true));
  card.after(form);
}
