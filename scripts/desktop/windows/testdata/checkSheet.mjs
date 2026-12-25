// Exercise the same download callback that feeds the native save dialog.
// No system dialog, workspace, network lookup or real regulation is required.
export function checkSheet(mountSources) {
  const panel = document.createElement("details");
  const pack = { id: "health-review", stationId: "health", name: "Fictional review", task: "List forms that need a signature." };
  const url = "https://example.org/guide?edition=2&area=health";
  const entry = { id: "fictional", packIds: [pack.id], jurisdiction: "US", instrument: "Sample guide",
    sources: [{ host: "example.org", url, title: "Fictional source", publisher: "Example", retrievedAt: "2026-12-01" }] };
  const saved = [];
  mountSources(panel, pack, [entry], (...fields) => saved.push(fields));
  const field = panel.querySelector("#trialSourceResults input[readonly]");
  if (field?.value !== url) throw new Error("Missing copyable address");
  panel.querySelector("#trialSourceSave").click();
  const [text, name, type] = saved[0] || [];
  if (saved.length !== 1 || name !== "amc-review-health-review-linked.txt" || type !== "text/plain;charset=utf-8" ||
      !text.includes(url) || !text.includes(pack.task) || text.includes("<!doctype")) throw new Error("Unexpected review sheet");
  return { name, type };
}
