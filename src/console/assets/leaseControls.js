// Temporary access for another agent. The server validates these exact paths
// against inferenceEndpoint and enforces the active workspace policy.
const services = [
  ["local", "Local model server", "/local/v1/chat/completions"],
  ["openai", "OpenAI API", "/openai/v1/chat/completions"],
  ["anthropic", "Anthropic API", "/anthropic/v1/messages"],
  ["gemini", "Gemini API", "/gemini/v1beta/models/{model}:generateContent"]
];

export function leaseFields() {
  return `<p>Give an external agent temporary access to one model through the AMC gateway. Choose a service you have already connected. This does not sign in or call a model.</p>
    <fieldset id="leaseFields" class="lease-fields" data-roles="OWNER">
      <legend>What can this agent use?</legend>
      <label>Model service<select id="leaseService">${services.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
      <label>Model ID<input id="leaseModel" autocomplete="off" spellcheck="false" maxlength="128" placeholder="Enter the name from your model service" aria-describedby="leaseModelHelp"></label>
      <label>Duration<select id="leaseMinutes">${[1, 5, 10, 15, 30, 60].map(n =>
        `<option value="${n}"${n === 5 ? " selected" : ""}>${n} ${n === 1 ? "minute" : "minutes"}</option>`).join("")}</select></label>
      <small id="leaseModelHelp">Use the model ID shown by your service. Never enter a password or API key.</small>
      <details><summary>Request limits</summary>
        <p>AMC checks recent usage before each call. A single response can take usage over the token limit.</p>
        <label>Requests per minute<input type="number" min="1" step="1" id="leaseRequests" value="6"></label>
        <label>Tokens per minute<input type="number" min="1" step="1" id="leaseTokens" value="8192"></label>
      </details>
    </fieldset>`;
}

function positiveInt(field) {
  const value = field.valueAsNumber;
  if (!Number.isSafeInteger(value) || value < 1) throw Error("Enter a whole number above zero for each request limit.");
  return value;
}

function accessRequest(fields) {
  const model = fields.querySelector("#leaseModel").value.trim();
  if (/^(?:sk-|AIza|hf_|gh[pousr]_|github_pat_|xai-|AKIA|ASIA|eyJ[A-Za-z0-9_-]+\.)/u.test(model)) {
    fields.querySelector("#leaseModel").value = "";
    throw Error("Remove the key. Enter only a model ID. You can manage keys in Connections.");
  }
  const service = services.find(item => item[0] === fields.querySelector("#leaseService").value);
  if (!service || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model) || (service[0] === "gemini" && model.includes(":"))) {
    throw Error("Enter one model ID without spaces or wildcards.");
  }
  return {
    ttl: fields.querySelector("#leaseMinutes").value + "m", scopes: "gateway:text",
    routes: service[2].replace("{model}", model), models: model,
    rpm: positiveInt(fields.querySelector("#leaseRequests")), tpm: positiveInt(fields.querySelector("#leaseTokens"))
  };
}

export function clearLeaseToken() {
  const field = document.getElementById("leaseToken");
  if (!field) return;
  field.value = "";
  const holder = document.getElementById("leaseOut");
  holder.querySelector(".row")?.remove();
  holder.querySelector(".lease-note").textContent = "Token cleared from this page. Access continues until it expires or you revoke it.";
}

// Resolve the element at the time of the event. Do not retain a previous grant after a refresh.
window.addEventListener("pagehide", clearLeaseToken);

export function bindLeaseFields(root, agentId, post, onAction, setStatus, deliver) {
  const fields = root.querySelector("#leaseFields"), review = root.querySelector("#leaseReview");
  const preview = root.querySelector("#leasePreview"), issue = root.querySelector("#issueLeaseBtn");
  const summary = root.querySelector("#leaseSummary");
  let pending, busy = false;
  function invalidate() {
    pending = null;
    review.hidden = true;
    summary.textContent = "";
    review.querySelector(".action-error")?.remove();
    preview.parentElement?.querySelector(".action-error")?.remove();
  }
  fields.addEventListener("input", invalidate);
  fields.addEventListener("change", invalidate);
  onAction(preview, "click", () => {
    if (busy) return;
    invalidate();
    pending = accessRequest(fields);
    const label = fields.querySelector("#leaseService").selectedOptions[0].textContent;
    const span = fields.querySelector("#leaseMinutes").selectedOptions[0].textContent;
    summary.textContent = `${agentId} can send text messages to ${pending.models} through ${label} for ${span}. ` +
      `The agent cannot use tools with this permission. Limits per minute are ${pending.rpm} requests and ${pending.tpm} tokens. Model charges may apply.`;
    issue.hidden = false;
    setStatus("Review the limits before granting access.");
    review.hidden = false;
    summary.focus();
  });
  onAction(issue, "click", async () => {
    if (busy || !pending) return;
    if (JSON.stringify(accessRequest(fields)) !== JSON.stringify(pending)) {
      invalidate();
      throw Error("The access settings changed. Review them again.");
    }
    busy = true;
    fields.disabled = preview.disabled = issue.disabled = true;
    try {
      const response = await post(`/agents/${encodeURIComponent(agentId)}/lease`, pending);
      // An earlier server may have returned a credential without an ID. Never show it as revocable.
      if (response?.agentId !== agentId || !/^lease_[0-9a-f]{32}$/.test(response?.leaseId) ||
          !Number.isSafeInteger(response?.expiresTs) || !response.lease) {
        throw Error("Studio could not confirm the grant. Check the access record before trying again.");
      }
      if (!root.contains(fields)) return;
      pending = null;
      review.hidden = true;
      preview.hidden = true;
      deliver(response);
      setStatus("Access granted.");
    } catch (error) {
      // A lost reply may still have issued a lease. Require a fresh review before another request.
      pending = null;
      issue.hidden = true;
      fields.disabled = preview.disabled = issue.disabled = false;
      summary.textContent = "Check the access record before trying again.";
      throw error;
    } finally {
      busy = false;
    }
  });
}
