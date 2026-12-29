import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { onReturn } from "../self/reads.js";
import { get, change, loadMine, problem, writes } from "../mine/common.js";
import { batches, count, current, lineLimit, pastedGroup, report, undoable } from "./facts.js";
import { review } from "./view.js";

// Remember only the random return handles. No file names, pasted words or lines leave page memory.
function receiptKey(me) {
  return JSON.stringify(["amc-bring", location.pathname, me.userId, me.issuedTs]);
}
function earlier(me) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(receiptKey(me)) ?? "[]");
    return saved.filter(r => ["undo", "line"].includes(r.kind) && /^[a-f0-9]{32}$/.test(r.id));
  } catch { return []; }
}
function record(api, receipts) {
  if (!api.me) return;
  api.set({ receipts });
  try { sessionStorage.setItem(receiptKey(api.me), JSON.stringify(receipts)); }
  catch { api.toast("Take it back before you leave this page. This tab cannot remember the copy."); }
}

async function discover() {
  const list = await get("bring").catch(error => ({ error }));
  if (list.error?.status === 401 || list.error?.status === 403) throw list.error;
  const found = list.found ?? [];
  return { found, here: list.here, groups: [], about: undefined, skills: undefined, errors: list.error ? [problem(list.error)] : [],
    pending: found.some(p => p.items.length) ? batches(found) : null, first: 0, edit: "", picked: {}, edits: {} };
}
export const load = ({ me }) => loadMine(me, "bring", async () => ({ ...await discover(), receipts: earlier(me) }));

// Only one reader for this generation. Redrawing, paging and switching tabs reuse the same previews.
async function preview(api, pending) {
  api.set({ reading: true });
  for (const { name, from, items } of pending) {
    if (!api.me || pending !== api.state.pending) return;
    let result;
    try {
      result = await change(api, "bring/preview", { from, items });
    } catch (error) {
      if (pending !== api.state.pending) return;
      api.draw({ errors: [...api.state.errors, name + " · " + problem(error)] });
      continue;
    }
    if (pending !== api.state.pending) return;
    const { groups, picked } = api.state;
    const next = { ...picked };
    result.items.forEach((item, i) => {
      // Only a clean skill can start ticked. It still waits for a separate decision before use.
      if (item.comes && ["skill", "command"].includes(item.kind) && !item.warnings.length) {
        next["found-" + groups.length + "-" + i] = true;
      }
    });
    api.draw({ groups: [...groups, { ...result, name }], picked: next });
  }
  if (pending === api.state.pending) api.draw({ pending: null, reading: false });
}

export function mount(main, api) {
  const { pending, reading, found } = api.state;
  if (!found) return;
  if (api.state.about === undefined && !api.state.counting) {
    api.set({ counting: true });
    void get("about-you").catch(() => null).then(about => {
      if (api.state.found === found && !api.state.about) api.draw({ about });
    });
    void get("skills").catch(() => null).then(list => {
      if (api.state.found === found) api.draw({ skills: list?.skills ?? null });
    });
  }
  if (pending && !reading) void preview(api, pending);
  const answer = main.querySelector("#n-answer");
  if (answer) answer.oninput = () => api.set({ answer: answer.value });
  return onReturn(api, async (_, safe) => {
    if (api.state.answer || api.state.edit || Object.keys(api.state.picked).length || api.state.pending) {
      return api.toast("Your choices are still here. Look again to check for changes.");
    }
    const data = await discover();
    if (safe()) api.draw({ ...data, counting: false, reading: false, done: new Set() });
  });
}

async function refresh(api, patch = {}) {
  const data = await discover();
  api.draw({ ...data, reading: false, counting: false, ...patch });
}

async function saveLines(api, part, results) {
  const { lines, from } = part;
  if (!lines.length) return;
  const body = { lines, from: "brought", ...(from !== "paste" && { assistant: from }) };
  const about = await change(api, "about-you/lines", body);
  if (!api.me) return;
  api.set({ about });
  record(api, [...api.state.receipts, ...about.added.map(id => ({ kind: "line", id }))]);
  results.push(count(about.added.length, "new line") + " in About you.");
  if (about.added.length < lines.length) results.push("Some words were there already.");
}

async function apply(_, button, api) {
  const { reviewed, groups, pasted, paste } = api.state;
  if (!reviewed || (!paste && reviewed.groups !== groups) || reviewed.pasted !== pasted || paste !== reviewed.paste) {
    api.shut();
    return api.toast("It changed while you were reading. Open it again.");
  }
  const results = [], done = new Set();
  api.set({ reviewed: null });
  api.shut();
  api.draw({ result: "Copying your choices…", results, edit: "" });
  for (const part of reviewed.selected) {
    if (!api.me) return;
    const { from, items, digest } = part;
    results.push(from === "paste" ? "Your other assistant" : api.state.found.find(p => p.id === from)?.name);
    try {
      if (from !== "paste") {
        const copy = await change(api, "bring/apply", { from, items, digest });
        if (!api.me) return;
        if (copy.undo) record(api, [...api.state.receipts, { kind: "undo", id: copy.undo }]);
        if (copy.of) results.push(...report(copy));
        for (const row of reviewed.chosen) {
          if (!row.line && row.group.from === from && row.group.digest === digest &&
            !copy.left.some(one => one.name === row.item.name)) done.add(row.key);
        }
      }
      await saveLines(api, part, results);
    } catch (error) {
      results.push(problem(error));
      if (error.status === 429 || error.status === 401) break;
    }
  }
  const tools = api.state.tools || reviewed.chosen.some(row => row.kind === "tool" && done.has(row.key));
  // Keep the results and the unselected lines in view.
  api.draw({ result: "Copy results", results, tools, picked: {}, skills: undefined, done: new Set([...api.state.done ?? [], ...done]) });
}

async function undo(_, button, api) {
  api.shut();
  const results = [], remaining = [...api.state.receipts];
  let taken = 0, skipped = 0, about;
  for (const receipt of api.state.receipts) {
    if (!api.me) return;
    try {
      if (receipt.kind === "undo") {
        results.push(...report(await change(api, "bring/undo", { undo: receipt.id })));
      } else {
        // The response to each deletion includes the current lines. Never remove a line the person has rewritten.
        about ??= await get("about-you");
        if (about.damaged) throw new Error();
        if (undoable(about.lines, receipt.id)) {
          about = await change(api, "about-you/lines/" + encodeURIComponent(receipt.id), {}, "DELETE");
          taken++;
        } else skipped++;
      }
    } catch (error) {
      results.push(problem(error));
      if (error.code !== "BRING_UNKNOWN" && error.code !== "LINE_NOT_FOUND") break;
    }
    remaining.shift();
    record(api, [...remaining]);
  }
  if (taken) results.push("Took back " + count(taken, "line") + ". Old chats keep the words they were given.");
  if (skipped) results.push("Left " + count(skipped, "line") + " alone because they changed or were gone.");
  api.draw({ result: "What AMC took back", results, about: about ?? api.state.about, skills: undefined, done: new Set(), picked: {} });
}

async function askCodex(_, button, api) {
  const { tools } = await change(api, "bring/codex", {});
  if (!api.me) return;
  await refresh(api);
  api.toast(tools ? "Codex named " + count(tools, "tool program") + "." : "Codex has no tool programs.");
}
const instruction = (api, val) => { const [i, n] = val.split("-"); return api.state.groups[i]?.items[n]; };
async function takeWhole(val, _, api) {
  const item = instruction(api, val);
  if (!item?.text) return;
  api.shut();
  const about = await change(api, "about-you/always", { text: item.text }, "PUT");
  if (!api.me) return;
  api.draw({ about, result: "Kept as your text for every AI. You do not need its single lines as well. Change it or take it away in About you.", results: [] });
}

function prepare(_, button, api) {
  if ((!api.state.paste && api.state.pending) || api.state.busy || api.state.edit) return;
  const { chosen, selected } = current(api.state), { groups, pasted, paste, about } = api.state;
  const limit = lineLimit(about, chosen.filter(r => r.line).length);
  if (!chosen.length || limit) return api.toast(limit || "Tick what you want first.");
  api.set({ reviewed: { groups, pasted, paste, selected, chosen } });
  api.show(review(chosen), { label: "Review the copy", look: "n-review" });
}

async function editLine(key, form, api) {
  const text = form.elements.words.value.trim();
  const checked = await change(api, "bring/pasted", { text });
  const [line] = checked.lines;
  if (checked.lines.length !== 1 || !line.text || line.tooLong || line.holds.length || checked.leftOut.length) {
    return api.toast("Write one short line without personal numbers, keys or email addresses.");
  }
  const old = current(api.state).rows.find(r => r.key === key);
  api.draw({ edit: "", edits: { ...api.state.edits, [key]: { ...line, kind: old.line.kind } },
    picked: { ...api.state.picked, [key]: false } });
}

export const bringActs = {
  "n-way": (v, _, api) => api.draw({ paste: v === "paste", first: 0, edit: "" }),
  "n-page": (v, _, api) => api.draw({ first: Number(v), edit: "" }),
  "n-tick": (key, _, api) => {
    if (api.state.busy) return;
    const picked = { ...api.state.picked, [key]: !api.state.picked[key] };
    api.draw({ picked });
    api.say(count(current(api.state).chosen.length, "thing") + " selected.");
  },
  "n-edit": (edit, _, api) => {
    api.draw({ edit });
    document.getElementById("n-line-" + edit)?.focus();
  },
  "n-reset": (_, b, api) => api.draw({ pasted: null, first: 0, edit: "" }),
  "n-copy": prepare,
  "n-whole": (val, button, api) => api.state.about?.always ? api.ask("Replace your text?", "You have a text for every AI already. This one takes its place.",
    html`${btn("Replace it", { act: "n-whole-now", val })}${btn("Keep mine", { act: "amc-shut", quiet: true })}`) : bringActs["n-whole-now"](val, button, api),
  "n-back": (_, b, api) => api.ask("Take it all back?",
    "This includes the copies you made in this tab during this sign-in. Edited lines and accepted or changed skills stay. Old chats keep the words they were given.",
    html`${btn("Take it all back", { act: "n-undo" })}${btn("Cancel", { act: "amc-shut" })}`),
  "n-refresh": (_, b, api) => !api.state.busy && refresh(api, { done: new Set() }),
  ...writes({
    "n-cut": async (_, b, api) => {
      const text = api.state.answer ?? "";
      if (!text.trim()) return api.toast("Paste the answer first.");
      const pasted = pastedGroup(await change(api, "bring/pasted", { text }));
      const foundOnly = map => Object.fromEntries(Object.entries(map).filter(([k]) => !k.startsWith("paste-")));
      api.draw({ pasted, picked: foundOnly(api.state.picked), edits: foundOnly(api.state.edits), first: 0 });
    },
    "n-codex": askCodex, "n-whole-now": takeWhole, "n-keep": editLine, "n-apply": apply, "n-undo": undo
  })
};
