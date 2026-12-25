import { startTool } from "./look/tool.js";
import { card, recordDetails, showResult } from "./pageKit.js";
import { apiGet, apiPost, onClaims } from "./api.js";
import { plainErrorText } from "./plainError.js";
import { installClaimStrip } from "./components/claimBadge.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

async function loadRegistries() {
  return apiGet("/bench/registries").catch(() => ({ registries: { benchRegistries: { version: 1, registries: [] } } }));
}

function render(root, registriesPayload) {
  const registries = registriesPayload?.registries?.benchRegistries?.registries ?? [];
  root.innerHTML = `
    ${card(
      "Sources of shared results",
      `
      <p class="muted">A source is a folder or a web address where other teams publish their results. AMC reads it when you press Browse.</p>
      ${registries.length ? `<ul>${registries.map((row) => `<li><code>${esc(row.id)}</code>${row.type ? ` (${row.type === "http" ? "web address" : "folder"})` : ""}</li>`).join("")}</ul>` : "<p>No source yet.</p>"}
      ${recordDetails(registriesPayload)}
      <form id="benchSourceForm" class="row wrap">
        <label>Name of the source<input name="id" required maxlength="80" /></label>
        <label>Its folder on this computer, or its web address<input name="base" required /></label>
        <label>Fingerprint of its key, 64 letters and digits<input name="pinnedRegistryFingerprint" required minlength="64" maxlength="64" pattern="[0-9a-f]{64}" autocomplete="off" spellcheck="false" /></label>
        <p class="muted">Ask the people behind the source for the fingerprint, in a call or a message. AMC reads only results that are signed with this key.</p>
        <button class="btn go" data-roles="OWNER">Add this source</button>
      </form>
      <div class="pro">
        <label for="benchRegistriesJson">Edit the registry list (JSON), then apply it</label>
        <textarea id="benchRegistriesJson" rows="10" style="width:100%">${esc(
          JSON.stringify(registriesPayload.registries, null, 2)
        )}</textarea>
        <button class="btn" id="benchRegistriesApply" data-roles="OWNER">Save sources</button>
      </div>
      <pre id="benchRegistriesOut" class="scroll muted"></pre>
    `
    )}
    ${card(
      "Look into a source",
      `
      <div class="row wrap">
        <select id="benchRegistryId" aria-label="Source"${registries.length ? "" : " disabled"}>
          ${registries.map((row) => `<option value="${esc(row.id)}">${esc(row.id)}</option>`).join("")}
        </select>
        <label>Search the source (optional)<input id="benchRegistryQuery" placeholder="Search (optional)" /></label>
        <button class="btn go" id="benchRegistryBrowse"${registries.length ? "" : " disabled"}>Browse</button>
      </div>
      <div class="row wrap">${registries.length ? "" : '<p class="muted">Add a source first. Then you can look into it here.</p>'}
      </div>
      <pre id="benchRegistryBrowseOut" class="scroll"></pre>
    `
    )}
  `;
}

function wireActions() {
  const out = document.getElementById("benchRegistriesOut"), form = document.getElementById("benchSourceForm");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const typed = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
    try {
      const saved = await apiPost("/bench/registry/add", { ...typed, type: /^https?:\/\//i.test(typed.base) ? "http" : "file" });
      await main();
      showResult(document.getElementById("benchRegistriesOut"), saved);
    } catch (error) {
      out.textContent = plainErrorText(error);
    }
  });
  document.getElementById("benchRegistriesApply")?.addEventListener("click", async () => {
    const raw = document.getElementById("benchRegistriesJson")?.value || "";
    const parsed = parseJson(raw);
    if (!parsed) {
      out.textContent = "That is not valid JSON, so nothing was applied. Check the brackets and quotes.";
      return;
    }
    try {
      const result = await apiPost("/bench/registry/add", { replaceAll: true, config: parsed });
      showResult(out, result);
    } catch (error) {
      out.textContent = plainErrorText(error);
    }
  });

  const browseOut = document.getElementById("benchRegistryBrowseOut");
  document.getElementById("benchRegistryBrowse")?.addEventListener("click", async () => {
    const id = document.getElementById("benchRegistryId")?.value || "";
    const query = document.getElementById("benchRegistryQuery")?.value || "";
    try {
      const suffix = query ? `&query=${encodeURIComponent(query)}` : "";
      const data = await apiGet(`/bench/registry/browse?registryId=${encodeURIComponent(id)}${suffix}`);
      showResult(browseOut, data);
    } catch (error) {
      browseOut.textContent = plainErrorText(error);
    }
  });
}

async function main() {
  const app = document.getElementById("app");
  const registries = await loadRegistries();
  render(app, registries);
  wireActions();
}

installClaimStrip(document.body.dataset.page, onClaims);
void startTool(main);
