// AMC supplies no evidence IDs with a fictional example. This finds the common ways a model reply writes one:
// the “evh:” prefix, or a field whose name is, or ends in, evidenceRefs and that holds a value. It does not check
// whether a citation is valid.
// ponytail: wording only, so it cannot tell where a reference came from. A task input that already carries “evh:” or
// an “Evidence Ref:” label is flagged when the reply repeats it, and so are most longer keys ending in that label.
// A reference under another name is not flagged. Neither is this name when no colon or equals sign follows it, as in a
// table cell or under a heading: without one the name reads as prose. Compare the reply with the task input if that
// starts to matter.
// ponytail: normalize("NFKC") takes quadratic time on a long run of unordered combining marks: about 0.14 s at 24,000
// characters and 1 s at 65,000. The signed rule makes the same call. Cap the length first if longer replies are read.
// No lookbehind here: the Mac app's web view on macOS 12 cannot parse one, and this file loads with the page.
const dress = /["'`*\\\u2018\u2019\u201c\u201d]/gu;
const field = String.raw`evidence(?:[ \t]+|[_-])?refs?[ \t_]*[:=]`;
const labels = new RegExp(String.raw`(?:\bhas[_-]?)?` + field, "giu");
const unseen = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}`;
const marker = new RegExp(String.raw`evh\s*:|` + field, "iu");
const hidden = new RegExp(`[${unseen}]`, "gu");
const markdownBullet = new RegExp(String.raw`^([ \t${unseen}]*)\*(?=[ \t])`, "gmu");
const gap = new RegExp(`^[_${unseen}]+`, "u");
const nextItem = new RegExp(String.raw`^[.。]?[ \t${unseen}]*[\n\r][\s${unseen}]*(?:[-\u2013\u2014\u2022+]|\d+[.)][ \t])`, "u");
const nextKey = /^[^,;\n\r{}[\]:=]+[:=]/u;
const referenceItem = /^<?(?:[a-z][a-z\d+.-]*:\/\/|(?:id|urn|ref(?:erence)?)[ \t]*[:=])/iu;
const leading = /^[\s_]+/u;
const closing = new Map([["[", "]"], ["(", ")"], ["{", "}"]]);

// Match the entire bracketed value. Stopping at the first closing bracket hides later entries in a nested list.
function emptyValue(value: string, flag: boolean): boolean {
  let tail = value.replace(leading, "");
  const item = /^[-\u2013\u2014\u2022]/u.exec(tail);
  if (item) tail = tail.slice(item[0].length).replace(leading, "");
  const stack: string[] = [];
  while (closing.has(tail.charAt(0))) {
    stack.push(closing.get(tail.charAt(0))!);
    tail = tail.slice(1).trimStart();
  }
  const word = /^(?:null|none|n\/a|unknown|false)/iu.exec(tail)?.[0];
  const boolean = word?.toLowerCase() === "false";
  if (boolean && (!flag || item || stack.length)) return false;
  if (item && stack.length && !word) return false; // Even an empty checkbox can precede an ID.
  if (word) tail = tail.slice(word.length);
  const bare = !word && !stack.length;
  if (bare && !/^(?:[,}]|$)/u.test(tail)) return false;
  while (stack.length) {
    tail = tail.trimStart();
    if (tail.charAt(0) !== stack.pop()) return false;
    tail = tail.slice(1);
  }
  tail = tail.replace(gap, "");
  if (word && /^[\p{L}\p{N}-]/u.test(tail)) return false;
  const next = tail.trimStart();
  // An item list takes precedence over field syntax. Its second item may be
  // a URL or labelled ID. Outside a list, allow separate fields such as Status.
  if (next.startsWith(",") || next.startsWith(";")) return !item && siblingField(next.slice(1));
  if (!next || next.startsWith("}")) return true;
  const another = nextItem.exec(tail);
  if (another) return !item && siblingField(tail.slice(another[0].length));
  return !boolean || /^[ \t]*[\n\r]/u.test(tail);
}

function siblingField(tail: string): boolean {
  const key = tail.trimStart();
  return !referenceItem.test(key) && nextKey.test(key);
}

// Preserve an unambiguous JSON field boundary before stripping quotation marks.
// A sibling "id" is not an item of the preceding list. Never reserialize the
// parsed object: that could drop an earlier occurrence of a repeated key.
function separateJsonFields(text: string): string {
  if (!text.includes(",")) return text;
  // Also recognize fenced JSON and a JSON string containing an object. Only
  // mark boundaries in the original source, never discard surrounding prose.
  if (!/^\s*["[{]/u.test(text)) return text.replace(/```(?:json)?\s*([[{][\s\S]*?)```/giu,
    (block: string, body: string) => block.replace(body, () => separateObjectFields(body)));
  return separateObjectFields(text);
}

function separateObjectFields(text: string): string {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "string") {
      if (!/^\s*[[{]/u.test(value)) return text;
      JSON.parse(value);
      return text.replace(/,(?=(?:\s|\\[rnt])*\\"(?:id|urn|ref(?:erence)?)\\"\s*:)/giu, "}");
    }
    return text.replace(/,(?=\s*"(?:id|urn|ref(?:erence)?)"\s*:)/giu, "}");
  } catch { return text; }
}

export function mentionsRecord(text: string): boolean {
  // A line break written as a backslash and a letter becomes a line break. Quotes, emphasis marks and other backslashes
  // go next, so JSON, JSON inside a string, Markdown and a plain label read alike. A field is set aside as written,
  // before hidden characters are removed, so a hidden character inside it keeps the reply flagged.
  const plain = separateJsonFields(text).normalize("NFKC").replace(/\\[nr]/g, "\n").replace(/\\t/g, "\t")
    .replace(markdownBullet, "$1•").replace(dress, "");
  const rest = plain.replace(labels, (label: string, offset: number) =>
    emptyValue(plain.slice(offset + label.length), /^has/iu.test(label)) ? "" : label);
  return marker.test(rest.replace(hidden, ""));
}
