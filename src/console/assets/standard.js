import { showResult } from "./pageKit.js";
import { renderSchemaViewer } from "./components/schemaViewer.js";
import { renderVerifyPanel } from "./components/verifyPanel.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pickSchema(list, preferred = "amcpass.schema.json") {
  const rows = Array.isArray(list) ? list : [];
  const found = rows.find((row) => row?.name === preferred);
  if (found?.name) return found.name;
  return typeof rows[0]?.name === "string" ? rows[0].name : preferred;
}

export async function renderStandardPage(params) {
  const [schemas, status] = await Promise.all([
    params.apiGet("/standard/schemas").catch(() => null),
    params.apiGet("/status").catch(() => null)
  ]);
  // L3: ask for a schema only once one exists, and show the one picked from the list (?schema=).
  const listed = Array.isArray(schemas?.schemas) ? schemas.schemas : [];
  const requested = new URL(window.location.href).searchParams.get("schema");
  const selected = listed.some((row) => row?.name === requested) ? requested : pickSchema(listed);
  const selectedSchema = listed.length === 0 ? null
    : await params.apiGet(`/standard/schemas/${encodeURIComponent(selected)}`).catch(() => null);
  const warnings = [];
  if (status?.passport?.policySignatureValid === false) {
    warnings.push("<div class='card status-bad'><strong>AMC could not verify the passport rules.</strong></div>");
  }
  const rows = Array.isArray(schemas?.schemas) ? schemas.schemas : [];
  // Before the first Generate there is no bundle (no meta, no schemas): that is the empty state, not a failed check.
  const noBundle = schemas?.verify?.meta == null && rows.length === 0;
  if (schemas?.verify?.ok === false && !noBundle) {
    warnings.push(`<div class='card status-warn'><strong>AMC could not verify the file rules</strong>: ${esc((schemas.verify.errors || []).join(", "))}</div>`);
  }

  params.root.innerHTML = [
    ...warnings,
    params.card(
      "File rules",
      `
      <div class="row wrap">
        <button id="standardGenerateBtn" data-roles="OWNER" class="btn go">Create file rules</button>
        <button id="standardVerifyBtn" class="secondary">Check the rules</button>
      </div>
      <div class="muted">${!schemas ? "AMC could not read the file rules. Reload to try again." : noBundle ? "No rules yet. An owner can choose Create file rules to get started."
        : `AMC found ${esc(String(rows.length))} file formats. The rules ${schemas?.verify?.ok ? "check out" : "do not check out"}.`}</div>
      <pre id="standardOut" class="scroll muted"></pre>
      `
    ),
    params.card(
      "File formats",
      rows.length > 0
        ? `<table><thead><tr><th>Name</th><th>Fingerprint (SHA256)</th></tr></thead><tbody>${
          rows.map((row) => `<tr><td><a href="?schema=${encodeURIComponent(row.name)}"${row.name === selected ? ' aria-current="true"' : ""}><code>${esc(row.name)}</code></a></td><td><code>${esc(row.sha256)}</code></td></tr>`).join("")
        }</tbody></table>`
        : schemas ? "<div class='muted'>No formats yet.</div>" : "<p>File formats are unavailable.</p>"
    ),
    selectedSchema ? renderSchemaViewer(selectedSchema)
      : rows.length ? '<p class="card status-warn">AMC could not read this format. Choose another or reload to try again.</p>' : "",
    renderVerifyPanel()
  ].join("");

  const show = (out, bad = false) => {
    const node = document.getElementById("standardOut");
    if (!node) return;
    if (typeof out !== "string") return showResult(node, out);
    node.className = `scroll ${bad ? "status-bad" : "muted"}`;
    node.textContent = out;
  };
  const failure = (error) => `${error?.status === 403 ? "Not permitted: " : ""}${String(error?.message || error)}`;

  document.getElementById("standardGenerateBtn")?.addEventListener("click", async () => {
    try {
      await params.apiPost("/standard/generate", {});
      await renderStandardPage(params);
    } catch (error) {
      show(failure(error), true);
    }
  });

  document.getElementById("standardVerifyBtn")?.addEventListener("click", async () => {
    try {
      show(await params.apiGet("/standard/verify"));
    } catch (error) {
      show(failure(error), true);
    }
  });

  document.getElementById("standardValidateBtn")?.addEventListener("click", async () => {
    const schemaId = document.getElementById("standardValidateSchema")?.value || "";
    const file = document.getElementById("standardValidateFile")?.value || "";
    const node = document.getElementById("standardValidateOut");
    let out;
    try {
      out = await params.apiPost("/standard/validate", { schemaId: schemaId.trim(), file: file.trim() });
    } catch (error) {
      // 422 carries the validation result; 400/403 carry only an error message.
      out = error?.data && Array.isArray(error.data.errors) ? error.data : { error: String(error?.message || error) };
    }
    if (!node) return;
    node.className = `scroll ${out.ok ? "status-ok" : "status-bad"}`;
    node.textContent = out.ok
      ? `Valid: ${out.file} matches ${out.schemaName}.`
      : out.error
        ? `Not validated: ${out.error}`
        : `Invalid: ${out.file} does not match ${out.schemaName}.\n${(out.errors || []).join("\n")}`;
  });
}

