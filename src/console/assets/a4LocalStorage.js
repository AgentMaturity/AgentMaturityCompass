// A first local declaration is separate from approving a plan or allowing providers.
// Keep a comparison only in this page, for the exact head and account that saw it.
import { labelFor } from "./a4Choices.js";
import { registerStageAction } from "./a4Cards.js";
import { actionButton, esc } from "./a4View.js";

let review;
const deviceNotice = model => `<p><strong>Qwen3 on this Mac</strong> · One fictional example at a time, after plan approval. Only the project creator can run it while they are a workspace owner.
  The model can return text only. This rule gives no tools or network access.</p><p>Model · <code>${esc(model)}</code></p>`;
const action = (label, name, extra = "") => actionButton(label, name, { allowed: true }, extra);
const key = (project, head, account) => JSON.stringify([project, head, account]);

function storageReview(data) {
  const staging = data.action === "stage";
  const classes = data.dataClasses.length ? data.dataClasses.map(value => esc(labelFor(value))).join(", ") : "No data classes declared";
  return `<div class="a4-storage-review">
    ${staging ? `<h4>Prepare the revised profile</h4>
    <p>The current plan stays active until a separate vote and completion. The location stays <strong>${esc(data.jurisdiction)}</strong>.</p>` :
    `<h4>Keep evidence on this computer</h4>
    <p>All agents in this workspace will use the same rule. You selected <strong>${esc(data.jurisdiction)}</strong>.
      AMC cannot verify where the computer, its backups or synced folders are located.</p>`}
    <p>The project lists these types of data<br><strong>${classes}</strong></p>
    <p>${staging ? "This saves a signed copy for review. The existing evidence and model permissions stay the same." :
      data.allowOfflineProbe ? "Allow AMC’s built-in offline rehearsal to repeat test input on this computer." +
        (data.deviceModel ? "" : " Connections to real models still need a separate rule.") :
      data.deviceModel ? "Only the local example below can use a model under this new rule." :
      "No model provider is allowed by this rule. A new rehearsal or a real model call will need a separate provider rule."}</p>
    ${data.deviceModel ? deviceNotice(data.deviceModel) : ""}
    <details><summary>Check the record</summary><p>Data classes<br><code>${data.dataClasses.map(esc).join(", ") || "None"}</code><br>
      Local store · ${esc(data.backend)}<br>
      ${staging ? `Active plan<br><code>${esc(data.previousPlan)}</code><br>` : ""}Review fingerprint<br><code>${esc(data.reviewDigest)}</code></p></details>
    <label class="a4-storage-confirm"><input type="checkbox" data-storage-confirm>
      <span>${staging ? "I checked the changes and this location is allowed for the revised project." :
        "I checked the location and we’re allowed to store this workspace’s evidence here."}</span></label>
    <div class="row wrap">${action(staging ? "Prepare signed copy" : "Save local storage rule", "storage-save")}
      ${action(staging ? "Cancel" : "Change location", "storage-reset")}</div>
  </div>`;
}

export function firstStorageHtml(ctx) {
  const { project, me } = ctx;
  const staging = project.planStorage?.status === "PROFILE_REQUIRED";
  if ((!staging && project.destinationRegistry !== "missing") || project.residencyHeld || !me?.roles?.includes("OWNER")) return "";
  const signed = ctx.readiness?.items?.some(row => row.id === "plan_signed" && row.status === "READY");
  if (!signed) return "<p>Finish Build in Adapt to set up local evidence storage.</p>";
  const locations = ctx.stageRevision?.spec?.profile?.jurisdictions?.value;
  if (!Array.isArray(locations) || !locations.length) return "<p>Add the location to your project and build the plan again.</p>";
  if (review?.key === key(project.projectId, project.headSeq, me.username) && staging === (review.data.action === "stage")) {
    // Reveal the explicit confirmation only after the last refresh of this write.
    return ctx.readingDetails ? '<p class="a4-storage-review" role="status">Checking the review…</p>' : storageReview(review.data);
  }
  if (staging) {
    const place = project.planStorage.jurisdiction;
    if (!locations.includes(place)) return "<p>The current location is outside this project’s list. Ask the owner to review the rules.</p>";
    return `<div class="a4-storage-review"><h4>Use the same storage for this revision</h4>
      <p>Check whether the existing rules cover this project’s new profile. This step leaves the current plan in place.</p>
      ${action("Review this version", "storage-review", `data-jurisdiction="${esc(place)}"`)}</div>`;
  }
  const draft = [project.projectId, project.headSeq, project.revisionNo, me.userId, me.username, locations, ctx.options?.workspace?.onDevice];
  return `<div class="a4-storage-review" data-storage-draft="${esc(JSON.stringify(draft))}">
    <h4>Store evidence on this computer</h4>
    <p>Only choose a location if it matches this computer. If you use a server, cloud storage or another location, ask the workspace owner to set up storage separately.</p>
    <label>Where is this computer?
      <select name="evidenceLocation" required>
        <option value="">Choose a location in your plan</option>
        ${locations.map(place => `<option value="${esc(place)}">${esc(place)}</option>`).join("")}
      </select>
    </label>
    <label class="a4-storage-confirm"><input type="checkbox" data-allow-offline>
      <span>Allow future offline rehearsals with AMC’s built-in test model. It repeats input here without contacting a provider.
        Building a revision may require this permission.</span></label>
    ${ctx.options?.workspace?.onDevice ? `<label class="a4-storage-confirm"><input type="checkbox" data-allow-device>
      <span>Allow one fictional example at a time with Qwen3 on this Mac after the plan is approved. The agent can draft text only.</span></label>` : ""}
    <p>Leave all boxes above empty to allow storage only.</p>
    ${action("Review local storage", "storage-review")}
  </div>`;
}

// Late comments or members can replace the editor mid-choice. Keep only this editor's
// inputs on consecutive renders. Never carry confirmation across a review or a changed plan.
export function restoreStorageChoices(root, previous, focused) {
  const editor = root.querySelector("[data-storage-draft]");
  if (!editor || previous?.dataset.storageDraft !== editor.dataset.storageDraft) return;
  for (const selector of ['[name="evidenceLocation"]', "[data-allow-offline]", "[data-allow-device]"]) {
    const before = previous.querySelector(selector), after = editor.querySelector(selector);
    if (!before || !after) continue;
    if (after.type === "checkbox") after.checked = before.checked;
    else after.value = before.value;
    if (before === focused) after.focus({ preventScroll: true });
  }
}

export function registerFirstStorage() {
  const path = "/stages/adapt/storage";
  registerStageAction("adapt", "storage-review", ({ button, projectPath, projectId, me, value, headBinding }) => {
    const jurisdiction = button.dataset.jurisdiction ?? value("evidenceLocation");
    const holder = button.closest(".a4-storage-review");
    const rehearsal = holder?.querySelector("[data-allow-offline]")?.checked ? { allowOfflineProbe: true } : {};
    const device = holder?.querySelector("[data-allow-device]")?.checked ? { allowDeviceExample: true } : {};
    if (!jurisdiction) throw new Error("Choose the location of this computer first.");
    const binding = headBinding();
    return { label: button.dataset.jurisdiction ? "Review this version" : "Review local storage", path: projectPath(path), body: { action: "inspect", jurisdiction, ...rehearsal, ...device, ...binding },
      got: data => { review = { data, key: key(projectId, binding.expectedHeadSeq, me.username) }; } };
  });
  registerStageAction("adapt", "storage-reset", () => { review = undefined; return { local: true }; });
  registerStageAction("adapt", "storage-save", ({ button, projectPath, projectId, me, headBinding }) => {
    if (!button.closest(".a4-storage-review")?.querySelector("[data-storage-confirm]")?.checked) {
      throw new Error("Check the location and permission to store evidence before saving.");
    }
    const binding = headBinding();
    if (!review || review.key !== key(projectId, binding.expectedHeadSeq, me.username)) {
      throw new Error("This project changed. Review where the evidence will be stored again.");
    }
    const { jurisdiction, reviewDigest, allowOfflineProbe, allowDeviceExample } = review.data;
    const staging = review.data.action === "stage";
    const choice = staging ? { action: "stage", confirmProfileUpdate: true } :
      { action: "prepare", confirmLocalStorage: true, ...(allowOfflineProbe ? { allowOfflineProbe: true } : {}),
        ...(allowDeviceExample ? { allowDeviceExample: true } : {}) };
    return { label: staging ? "Prepare signed copy" : "Save local storage rule", path: projectPath(path), clears: ["activation:evidenceLocation"],
      body: { ...choice, jurisdiction, reviewDigest, ...binding },
      got: () => { review = undefined; } };
  });
}

export function declaredStorageHtml(view) {
  if (!view) return "";
  if (!view.registrySha256) return `<p class="status-bad">The storage destination could not be verified. Ask the workspace owner to check the settings.</p>`;
  const why = view.matchesReview ? "These settings match the review request." :
    view.needsNewVote ? "The previous activation failed. Open a fresh review of this version before trying again." :
    view.status === "REVIEW_CHANGED" ? "Storage settings changed after the request. Ask an owner to open a fresh review." :
    view.status === "PROFILE_REQUIRED" ? "The signed storage settings do not include this version of the plan yet." :
    "Check these settings before opening the plan review.";
  return `<div class="a4-storage-review" data-storage-declaration>
    <h4>Evidence storage for the workspace</h4>
    <p><strong>${esc(view.destinationId)}</strong> · ${esc(view.jurisdiction)} · ${esc(view.region)}</p>
    <p>${why} The owner declared this location. Check whether backups and synced folders follow the same rules.</p>
    <p>${view.offlineOnly ? "Only the built-in offline rehearsal is listed for model calls. Real models still need a separate rule." :
      view.providerAccess ? "There are model destinations. Each call still needs permission." :
      "No model provider is listed. A task that needs one will stop under this plan."}</p>
    ${view.deviceModel ? deviceNotice(view.deviceModel) : ""}
    <p>Declared channels · ${view.channels.map(esc).join(", ")}</p>
    <details data-a4-open="storage-record"><summary>Check destinations and fingerprint</summary>
      <ul>${view.destinations.map(row => `<li>${esc(row.id)} · ${esc(row.jurisdiction ?? "Location unknown")} ·
        ${esc(row.region ?? "Region unknown")} · ${row.channels.map(esc).join(", ")}
        ${row.hosts ? `<br>Hosts · <code>${row.hosts.map(esc).join(", ")}</code>${row.port ? `<br>Port · <code>${esc(row.port)}</code>` : ""}
          <br>Paths · <code>${row.pathPrefixes.map(path => path === "/" ? "All paths" : esc(path)).join(", ")}</code>` : ""}</li>`).join("")}</ul>
      <p>Registry SHA-256<br><code>${esc(view.registrySha256)}</code></p>
    </details>
  </div>`;
}
