/** Writes one `"word": true` into an object of a JSON text, or takes it out, and leaves every other character as a person wrote it. */
interface Member { readonly key: string; readonly start: number; readonly value: Node }
interface Node { readonly end: number; readonly items: readonly Node[]; readonly members: readonly Member[] }

/** Where each value stands. Only for a text that JSON.parse took. */
function nodeAt(text: string, from: number): Node {
  const past = (at: number, pattern: RegExp): number => { pattern.lastIndex = at; return pattern.exec(text) === null ? at : pattern.lastIndex; };
  const blank = (at: number): number => past(at, /\s*/y), quoted = (at: number): number => past(at, /"(?:[^"\\]|\\.)*"/y);
  let at = blank(from);
  const close = text[at] === "{" ? "}" : text[at] === "[" ? "]" : null, items: Node[] = [], members: Member[] = [];
  if (close === null) return { end: text[at] === '"' ? quoted(at) : past(at, /[^\s,\]}]+/y), items, members };
  for (at = blank(at + 1); text[at] !== close; at = blank(text[at] === "," ? at + 1 : at)) {
    const start = at;
    if (close === "}") at = blank(quoted(at)) + 1;
    const value = nodeAt(text, at);
    if (close === "}") members.push({ key: JSON.parse(text.slice(start, quoted(start))) as string, start, value }); else items.push(value);
    at = blank(value.end);
  }
  return { end: at + 1, items, members };
}

/** `way`: the keys and numbers that lead to the object. */
export function withJsonWord(text: string, way: readonly (string | number)[], word: string, on: boolean): string {
  let node = nodeAt(text, 0), object = JSON.parse(text) as Record<string | number, unknown>;
  const whole = object;
  for (const step of way) {
    node = typeof step === "number" ? node.items[step]! : node.members.filter(({ key }) => key === step).at(-1)!.value;
    object = object[step] as Record<string | number, unknown>;
  }
  if (on) object[word] = true; else delete object[word];
  const number = node.members.findIndex(({ key }) => key === word), here = node.members[number], next = node.members[number + 1], last = node.members.at(-1);
  let changed = text;
  if (on && here === undefined && last !== undefined) changed = `${text.slice(0, last.value.end)},${/\s*$/.exec(text.slice(0, last.start))![0] || " "}"${word}": true${text.slice(last.value.end)}`;
  if (!on && here !== undefined) changed = number > 0 ? text.slice(0, node.members[number - 1]!.value.end) + text.slice(here.value.end) : text.slice(0, here.start) + text.slice(next?.start ?? here.value.end);
  // A word that stood there as false, or twice: then the text is written anew.
  return JSON.stringify(JSON.parse(changed)) === JSON.stringify(whole) ? changed : JSON.stringify(whole, null, 2) + "\n";
}
