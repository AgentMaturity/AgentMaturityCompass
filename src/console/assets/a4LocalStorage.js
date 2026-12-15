// A first local declaration is separate from approving a plan or allowing providers.
// Keep a comparison only in this page, for the exact head and account that saw it.
import { registerStageAction } from "./a4Cards.js";
import { actionButton, esc } from "./a4View.js";

let review;
const action = (label, name) => actionButton(label, name, { allowed: true });
const key = (project, head, account) => JSON.stringify([project, head, account]);

function storageReview(data) {
  const classes = data.dataClasses.length ? data.dataClasses.map(esc).join(", ") : "No data classes declared";
  return `<div class="a4-storage-review">
    <h4>Keep evidence on this computer</h4>
    <p>All agents in this workspace will use the same rule. You selected <strong>${esc(data.jurisdiction)}</strong>.
      AMC cannot verify where the computer, its backups or synced folders are located.</p>
    <p>The project declares these data classes<br><strong>${classes}</strong></p>
    <p>No model provider is allowed by this rule. Once the plan is active, tasks that need a model will wait for a separate provider rule.</p>
    <details><summary>Check the record</summary><p>Local store · ${esc(data.backend)}<br>Review fingerprint<br><code>${esc(data.reviewDigest)}</code></p></details>
    <label class="a4-storage-confirm"><input type="checkbox" data-storage-confirm>
      <span>I checked the location and we’re allowed to store this workspace’s evidence here.</span></label>
    <div class="row wrap">${action("Save local storage rule", "storage-save")}${action("Change location", "storage-reset")}</div>
  </div>`;
}

export function firstStorageHtml(ctx) {
  const { project, me } = ctx;
  if (project.destinationRegistry !== "missing" || project.residencyHeld || !me?.roles?.includes("OWNER")) return "";
  const signed = ctx.readiness?.items?.some(row => row.id === "plan_signed" && row.status === "READY");
  if (!signed) return "<p>Finish Build in Adapt to set up local evidence storage.</p>";
  const locations = ctx.stageRevision?.spec?.profile?.jurisdictions?.value;
  if (!Array.isArray(locations) || !locations.length) return "<p>Add the location to your project and build the plan again.</p>";
  if (review?.key === key(project.projectId, project.headSeq, me.username)) return storageReview(review.data);
  return `<div class="a4-storage-review">
    <h4>Store evidence on this computer</h4>
    <p>Only choose a location if it matches this computer. If you use a server, cloud storage or another location, ask the workspace owner to set up storage separately.</p>
    <label>Where is this computer?
      <select name="evidenceLocation" required>
        <option value="">Choose a location in your plan</option>
        ${locations.map(place => `<option value="${esc(place)}">${esc(place)}</option>`).join("")}
      </select>
    </label>
    ${action("Review local storage", "storage-review")}
  </div>`;
}

export function registerFirstStorage() {
  const path = "/stages/adapt/storage";
  registerStageAction("adapt", "storage-review", ({ projectPath, projectId, me, value, headBinding }) => {
    const jurisdiction = value("evidenceLocation");
    if (!jurisdiction) throw new Error("Choose the location of this computer first.");
    const binding = headBinding();
    return { label: "Review local storage", path: projectPath(path), body: { action: "inspect", jurisdiction, ...binding },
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
    const { jurisdiction, reviewDigest } = review.data;
    return { label: "Save local storage rule", path: projectPath(path), clears: ["activation:evidenceLocation"],
      body: { action: "prepare", jurisdiction, reviewDigest, confirmLocalStorage: true, ...binding },
      got: () => { review = undefined; } };
  });
}
