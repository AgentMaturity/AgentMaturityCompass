export const askOther = 'Write down what you have saved or learned about me that would help a new assistant. Use these headings. How I like answers. My work and projects. Tools I use. Things I asked you not to do. Write one short sentence per point and add the date if you know it. Write "not sure" beside anything you are guessing. Leave out passwords, keys, card numbers, health details and anything about other people. Tell me at the end if you left something out.';

export function batches(found) {
  return found.flatMap(p => {
    const ids = [...new Set(p.items.map(item => item.id))];
    return Array.from({ length: Math.ceil(ids.length / 1000) }, (_, i) =>
      ({ name: p.name, from: p.id, items: ids.slice(1000 * i, 1000 * (i + 1)) }));
  });
}

export const count = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const joined = parts => parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " and " + parts.at(-1);
const some = (n, noun, more = noun + "s") => n > 0 && n + " " + (n === 1 ? noun : more);
const helpers = here => some(here.helpers, "kind of helper", "kinds of helper"), skills = here => [some(here.skills, "skill"), some(here.commands, "command")];
/** What the open folder has besides its tool programs, each with the page where a person decides on it. */
export function ofFolder(here) {
  const read = here && joined(skills(here).filter(Boolean));
  return !here ? [] : [
    { what: some(here.hooks, "hook"), why: "A hook starts a program by itself.", press: "Look at them", to: "./hooks?take=1" },
    { what: helpers(here), why: "A chat can hand work to a helper.", press: "Bring them", to: "./settings#helpers" },
    { what: some(here.rules, "rule"), why: "A rule here forbids the AI something.", press: "Bring them", to: "./ai-rules#bring" },
    { what: read, why: "AMC reads them in the folder itself.", press: "Read them", to: "./skills" }
  ].filter(one => one.what);
}
/** The same for a folder that nobody trusted yet: one sentence. Empty when nothing waits there. */
export function waitsFor(here, tools) {
  if (!here || here.trusted) return "";
  const parts = [helpers(here), ...skills(here), here.settings && "settings of Claude Code", tools && "tool programs in .mcp.json"].filter(Boolean);
  return parts.length > 0 ? `This folder has ${joined(parts)}. AMC opens them after you trust the folder.` : "";
}

export const undoable = (lines, id) => lines.some(l => l.id === id && l.from === "brought" && l.on);

export function reason(line) {
  if (!line.text) return "AMC left out a possible key or password.";
  if (line.holds.length) return "It holds " + line.holds.join(" and ") + ". Say it in other words.";
  if (line.tooLong) return "Make this line shorter before you keep it.";
  return "";
}

export function entries(groups, about) {
  const existing = new Set(about?.lines.map(l => l.text));
  return groups.flatMap((group, i) => group.items.flatMap((item, n) => {
    const key = i + "-" + n, source = { group, item };
    const blocked = item.comes ? "" : item.why || "This stays behind.";
    if (item.kind === "note" || item.kind === "instructions") {
      return item.lines.map((line, j) => ({ ...source, kind: "line", line, key: key + "-" + j,
        blocked: blocked || reason(line) || (existing.has(line.text) ? "In AMC already." : "") }));
    }
    return [{ ...source, key, kind: item.kind === "tool" ? "tool" : "skill", blocked }];
  }));
}

export function pastedGroup(data) {
  return { name: "Your other assistant", from: "paste", items: [{ id: "paste", kind: "note", comes: true, lines: data.lines,
    changed: [], leftOut: data.leftOut, warnings: [] }] };
}

export function plan(rows, picked) {
  const plans = new Map();
  for (const { group, item, line, key, blocked } of rows) {
    if (blocked || !picked[key]) continue;
    if (!plans.has(group)) plans.set(group, { from: group.from, digest: group.digest, items: new Set(), lines: [] });
    const part = plans.get(group);
    part.items.add(item.id);
    if (line) part.lines.push({ kind: line.kind, text: line.text });
  }
  return [...plans.values()].map(part => ({ ...part, items: [...part.items] }));
}

export function current(s) {
  const groups = s.paste ? s.pasted ? [s.pasted] : [] : s.groups;
  const rows = entries(groups, s.about).map(row => {
    const key = (s.paste ? "paste-" : "found-") + row.key, edit = s.edits?.[key];
    if (s.done?.has(key)) return { ...row, key, blocked: "Already copied. Look again to check its state." };
    if (!edit) return { ...row, key };
    const blocked = s.about?.lines.some(l => l.text === edit.text) ? "In AMC already." : reason(edit);
    return { ...row, key, line: edit, blocked };
  });
  const chosen = rows.filter(row => !row.blocked && s.picked[row.key]);
  return { groups, rows, chosen, selected: plan(chosen, s.picked) };
}

export function lineLimit(about, n) {
  if (!n) return "";
  if (!about) return "AMC could not read About you. Look again before copying lines.";
  if (!about.allowed || about.damaged) return about.reason || "AMC cannot keep new lines here.";
  const room = about.limits.lines - about.lines.length;
  return n > room ? "You have room for " + count(room, "line") + ". Choose fewer lines." : "";
}

export function report(result) {
  const left = result.left.map(one => one.name + " · " + one.why);
  const message = result.takenBack == null ? `Copied ${result.brought} of ${result.of}.` : `Took back ${result.takenBack} of ${result.of}.`;
  return [message, ...left, ...(result.kept ? ["AMC put the files in " + result.kept + "."] : [])];
}
