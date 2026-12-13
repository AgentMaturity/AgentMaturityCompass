// Held memory (HP-18): reasoning memory items an agent wrote that do not load until a person accepts them, with the
// reason each is held. Reviews still require a person at a terminal. Owners can separately withdraw native access.
import { apiNativeRequest } from "./api.js";
import { fill, visible, short, agentFromUrl, agentPicker, bars, bootPage, card, code, el, empty, note, pill, readApi, table, when } from "./hpKit.js";

const STATUS_TONE = { pending: "wait", unverified: "stop", unreadable: "stop" };
const statusWords = (status) => { const text = String(status ?? "unknown").replaceAll("-", " "); return text[0].toUpperCase() + text.slice(1); };

async function nativeRecall(agentId, me) {
  const path = `/api/v1/memory?agentId=${encodeURIComponent(agentId)}`;
  const receipt = el("p", { id: "nativeMemoryReceipt", role: "status" });
  const { items } = await readApi(path);
  const actions = (item) => {
    if (!me.roles?.includes("OWNER") || !me.nativeCsrfToken) return "Owner session required";
    const button = el("button", { type: "button", class: "secondary", text: "Remove from recall", "data-roles": "OWNER" });
    let confirmed = false;
    button.addEventListener("click", async () => {
      if (!confirmed) {
        confirmed = true;
        button.textContent = "Confirm removal";
        receipt.textContent = "Only native recall will stop. The source lesson and earlier sessions remain.";
        return;
      }
      button.disabled = true;
      try {
        const result = await apiNativeRequest(path, { method: "DELETE", nativeCsrfToken: me.nativeCsrfToken,
          body: { memoryId: item.memoryId, reviewEventId: item.reviewEventId } });
        button.closest("tr")?.remove();
        receipt.textContent = `Removed ${item.memoryId} from recall. Signed receipt ${result.auditEventId}.` +
          (result.refreshed ? "" : " The old text may remain in native.md. Rebuild it with amc memory retrieve --rebuild-native for this agent.");
      } catch {
        receipt.textContent = "Removal could not be confirmed. Refresh this page and check the signed record before trying again.";
      }
    });
    return button;
  };
  return card("Native recall", note("Each review ID points to a signed decision. A tool grant is also required for recall."),
    items.length ? table(items.map(item => [item.memoryId, code(item.reviewEventId), when(item.expiresAt),
      item.projected ? "Current" : "Rebuild needed", actions(item)]),
      { head: ["Item", "Review event", "Expires", "File", "Action"] }) : empty("No reviewed lessons are available for native recall."), receipt);
}

void bootPage(async (app, me) => {
  const agentId = agentFromUrl();
  const data = await readApi(`/api/v1/console/memory/held?agentId=${encodeURIComponent(agentId)}`);
  const held = Array.isArray(data.held) ? data.held : [];
  const recall = await nativeRecall(agentId, me).catch(() => card("Native recall", note("Could not verify the native memory list. Check the review records.")));
  const how = card("Accept or reject an item", note("A person decides at a terminal, not on this page, because AMC refuses a memory decision from an agent. First read the item and its digest:"),
    el("p", {}, code(`amc memory show <id> --agent ${agentId}`)), note("Then, with the digest it printed:"),
    el("p", {}, code(`amc memory show <id> --agent ${agentId} --accept <digest>`)), el("p", {}, code(`amc memory show <id> --agent ${agentId} --reject <digest>`)),
    note("Accept: the item loads from then on. Reject: its text is removed. Each decision is a signed record."));
  if (held.length === 0) {
    fill(app, agentPicker(agentId), card("Held items", empty("No memory items are held from loading for this agent.")), recall, how);
    return;
  }
  const counts = new Map();
  for (const row of held) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  fill(app, agentPicker(agentId),
    card("At a glance", bars([...counts].map(([status, value]) => ({ label: statusWords(status), tone: STATUS_TONE[status] ?? "wait", value })), { label: "Held memory items by reason" })),
    card("Held items", table(held.map((row) => [row.memoryId ?? "no id (unreadable file)", pill(statusWords(row.status), STATUS_TONE[row.status] ?? "wait"), visible(row.reason),
      row.item ? visible(row.item.summary) : "", row.item ? when(row.item.createdAt) : "", row.item ? el("code", { title: row.item.itemSha256, text: short(row.item.itemSha256) }) : ""]),
    { head: ["Item", "State", "Why it is held", "Summary (agent text)", "Written", "Digest"] }),
    data.total > held.length ? note(`${data.total - held.length} more item(s) are listed by amc memory retrieve --pending.`) : null),
    recall, how);
});
