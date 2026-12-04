const editor = document.getElementById("prompt-editor");
const status = document.getElementById("prompt-status");
const comparison = document.getElementById("comparison");
let revision = 0;
function clearPreview() {
  revision++;
  comparison.hidden = true;
  for (const id of ["difference", "baseline-preview", "candidate-preview", "candidate-digest"])
    document.getElementById(id).textContent = "";
  status.textContent = "";
}
editor.addEventListener("input", clearPreview);
editor.elements.file.addEventListener("change", async () => {
  clearPreview();
  const current = revision;
  const file = editor.elements.file.files[0];
  if (!file) return;
  try {
    if (file.size > 16 * 1024) throw new Error();
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    if (revision !== current) return;
    editor.elements.candidate.value = text;
    status.textContent = "Opened local candidate text.";
  } catch {
    if (revision === current) status.textContent = "Open a valid UTF-8 text file of at most 16 KiB.";
  }
});

editor.addEventListener("submit", async event => {
  event.preventDefault();
  clearPreview();
  const current = revision;
  const download = event.submitter?.value === "download";
  let variables;
  try {
    variables = JSON.parse(editor.elements.variables.value);
  } catch {
    status.textContent = "Enter variables as a valid JSON object.";
    status.focus();
    return;
  }
  try {
    const response = await fetch(location.href, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": editor.dataset.csrf },
      body: JSON.stringify({ baseline: editor.elements.baseline.value, candidate: editor.elements.candidate.value, variables }),
    });
    const result = await response.json();
    if (revision !== current) return;
    if (!response.ok) throw new Error(result.error || "The candidate is unavailable.");
    document.getElementById("baseline-preview").textContent = result.baseline ?? "Baseline omitted.";
    document.getElementById("candidate-preview").textContent = result.candidate;
    document.getElementById("candidate-digest").textContent = "Candidate SHA-256 " + result.candidateSha256;
    document.getElementById("difference").textContent = result.baseline === null ? "Candidate preview."
      : result.firstChangedLine === null ? "The rendered texts match." : "First changed line " + result.firstChangedLine + ".";
    comparison.hidden = false;
    if (download) {
      const url = URL.createObjectURL(new Blob([new TextEncoder().encode(result.candidate)], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "candidate-" + result.candidateSha256.slice(0, 12) + ".txt";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    status.textContent = download ? "Candidate text downloaded." : "Local preview ready.";
  } catch (error) {
    if (revision !== current) return;
    status.textContent = error.message || "Preview unavailable.";
  }
  status.focus();
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
