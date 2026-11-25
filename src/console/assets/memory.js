// Held memory (HP-18): reasoning memory items an agent wrote that do not load until a person accepts them, with the
// reason each is held. Read-only on purpose: accepting or rejecting an item needs a person at a terminal (AMC refuses it
// from an agent), so this page names the two commands with the item's digest.
import { fill, visible, short, agentFromUrl, agentPicker, bars, bootPage, card, code, el, empty, note, pill, readApi, table, when } from "./hpKit.js";

const STATUS_TONE = { pending: "wait", unverified: "stop", unreadable: "stop" };
const statusWords = (status) => { const text = String(status ?? "unknown").replaceAll("-", " "); return text[0].toUpperCase() + text.slice(1); };

void bootPage(async (app) => {
  const agentId = agentFromUrl();
  const data = await readApi(`/api/v1/console/memory/held?agentId=${encodeURIComponent(agentId)}`);
  const held = Array.isArray(data.held) ? data.held : [];
  const how = card("Accept or reject an item", note("A person decides at a terminal, not on this page, because AMC refuses a memory decision from an agent. First read the item and its digest:"),
    el("p", {}, code(`amc memory show <id> --agent ${agentId}`)), note("Then, with the digest it printed:"),
    el("p", {}, code(`amc memory show <id> --agent ${agentId} --accept <digest>`)), el("p", {}, code(`amc memory show <id> --agent ${agentId} --reject <digest>`)),
    note("Accept: the item loads from then on. Reject: its text is removed. Each decision is a signed record."));
  if (held.length === 0) {
    fill(app, agentPicker(agentId), card("Held items", empty("No memory items are held from loading for this agent.")), how);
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
    how);
});
