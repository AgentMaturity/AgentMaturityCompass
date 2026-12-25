import { apiGet, apiNativeRequest } from "./api.js";
import { recordDetails } from "./pageKit.js";

const preset = "local-score-v1";
const verified = "<p><strong>Local drift rules are signed.</strong> AMC records qualifying drops in this workspace. These rules do not pause actions or send notifications.</p>";
const recovery = "<p>Recover the signed drift rules and their history from a trusted backup before using this check. Ask the workspace owner for help.</p>";
/** The numbers of a person stand on the page of the agent (agentPage/scoreLimits.js). */
const own = id => `<p><a href="./agent?agent=${encodeURIComponent(id)}#agentLimits">Set your own limits</a></p>`;
const blank = value => Array.isArray(value) && value.length === 0;

// Never present another preset, a new action or a delivery channel as the local starter.
function matchesLocal(data, expectedDigest) {
  const alerts = data?.config?.alerts;
  const rule = alerts?.rules?.[0];
  const when = rule?.when;
  return typeof data?.digest === "string" && /^[a-f0-9]{64}$/.test(data.digest)
    && (expectedDigest === undefined ? data.saved === false : data.saved === true && data.digest === expectedDigest)
    && alerts?.version === 1 && blank(alerts.channels) && Array.isArray(alerts.rules) && alerts.rules.length === 1
    && rule?.id === preset && rule.recordOnly === true && Array.isArray(rule.actions) && rule.actions.length === 1
    && rule.actions[0] === "CREATE_INCIDENT" && blank(rule.freezeActionClasses)
    && when?.overallDropGte === 0.5 && when.layerDropGte === 0.7 && when.integrityDropGte === 0.15
    && when.correlationDropBelow === 0 && !!when.assuranceDropBelow && Object.keys(when.assuranceDropBelow).length === 0;
}

function terms(data) {
  return `<h3 tabindex="-1">What counts as a drop?</h3>
    <p>These rules apply to <strong>all agents in this workspace</strong>. Each comparison uses that agent’s own scores.</p>
    <ul><li>The average across all layers falls by at least <strong>0.5</strong> on the 0–5 scale.</li>
    <li>Any one layer falls by at least <strong>0.7</strong>.</li>
    <li>The evidence integrity score falls by at least <strong>15 percentage points</strong>.</li></ul>
    <p>AMC records a signed incident in this workspace. It does not pause actions and sends no notifications.
    Other policies and existing pauses still apply. These rules check scores only. They do not start a monitoring schedule.</p>
    <p>With fewer than five earlier scores, AMC compares the last two and labels a drop unconfirmed.
    With five or more it uses the median of the last five and checks the uncertainty of the change.</p>
    ${recordDetails(data, "See the settings and fingerprint")}
    <button type="button" data-save-drift>Sign and save local rules</button>
    <button type="button" class="secondary" data-cancel-drift>Cancel</button>`;
}

/** Independent of the last score. A missing or damaged policy cannot replace the user's drift result. */
export async function showDriftSetup(root, me, agentId) {
  const status = await apiGet("/api/v1/drift/alerts/verify").catch(() => null);
  if (!root.isConnected) return;
  const info = status?.ok === true ? status.data : null;
  if (info?.setup === "local" && info.valid === true) { root.innerHTML = verified + own(agentId); return; }
  if (info?.setup === "ready" && info.valid === true) {
    root.innerHTML = "<p>AMC will use your workspace’s signed drift rules.</p>" + own(agentId);
    return;
  }
  if (info?.setup === "repair") { root.innerHTML = recovery; return; }
  if (info?.setup !== "new" || info.valid !== false) {
    root.textContent = "Drift rules could not be checked. Reload before relying on a comparison.";
    return;
  }
  if (!me?.userId || me.userId === "local-demo" || me.isAdmin || !me.nativeCsrfToken || !Array.isArray(me.roles) || !me.roles.includes("OWNER")) {
    root.textContent = "Ask a workspace owner to review and sign the first drift rules.";
    return;
  }
  const submit = (body) => apiNativeRequest("/api/v1/policy/drift/init", { method: "POST", nativeCsrfToken: me.nativeCsrfToken, body });
  const fail = error => {
    root.textContent = error?.code === "DRIFT_SETUP_CONFLICT" ? error.message
      : "AMC could not confirm the rules. Reload the page to check the current account and signed history before trying again.";
  };
  function begin() {
    root.innerHTML = `<h3>Choose when to record a change</h3>
      <p>This workspace has no drift rules yet. Review a local starting point before you sign.</p>
      <button type="button" class="secondary" data-review-drift>Review local rules</button>${own(agentId)}`;
    root.querySelector("[data-review-drift]").addEventListener("click", async () => {
      root.textContent = "Checking the proposed settings…";
      try {
        const preview = await submit({ preset });
        if (!matchesLocal(preview)) return fail();
        root.innerHTML = terms(preview);
        const sign = root.querySelector("[data-save-drift]");
        root.querySelector("[data-cancel-drift]").addEventListener("click", begin);
        root.querySelector("h3").focus({ preventScroll: true });
        root.scrollIntoView({ block: "start" });
        sign.addEventListener("click", async () => {
          root.textContent = "Signing the drift rules…";
          try {
            const saved = await submit({ preset, approve: preview.digest });
            if (!matchesLocal(saved, preview.digest)) return fail();
            root.innerHTML = verified;
          } catch (error) { fail(error); }
        });
      } catch (error) { fail(error); }
    });
  }
  begin();
}
