import { redactSdkText } from "../sdk/amcEvidence.js";
import { secretRegions, type Region } from "../shield/redaction/redactSecrets.js";

/** Text before the waiting part that is read again with it: enough for the public beginning of every secret. */
const BEFORE = 4096;
/**
 * How an unfinished secret could go on. The redaction table (src/shield/redaction/secretPatterns.ts) matches whole
 * secrets only, so the end of the text is read as if this followed it: letters and digits that every key accepts (and
 * that decode to a `name:password` pair at each place of a Basic token), then the two further parts of a signed token.
 */
const MORE = "AAA6A".repeat(26);
const TOKEN = `${MORE}.${"A".repeat(86)}.${"A".repeat(10)}`;
/** The same for a password in a web address, a secret only once its "@" is there, and for a Slack address. */
const ADDRESSES = new Set(["password_in_url", "slack_webhook"]), ADDRESS_ENDS = ["@", "A:A@", "BA/A", "TA/BA/A"];
/**
 * The names of the elements in the text. A field such as `<password>` is a secret only once its closing tag is there, so
 * its text waits for the next tag or for the end of the answer, however long that takes. Length and form say nothing.
 */
const ELEMENT = /<([^\s<>"'=/!]{1,64})[\s>]/g;
/** What may stand between a field's text and its closing tag: nothing, or the end of a CDATA section or a comment. */
const FIELD = new Set(["secret_field"]), CLOSES = ["", "]]>", "-->"];
/** The start of a tag at the end of the text. A CDATA section and a comment are a field's own text. */
const TAG_STARTS = /^<(?!!\[CDATA\[|!--)[^<>]*$/;
/** An `<input` tag that is still open at the end of the text; its `name` may follow its `value`. */
const OPEN_INPUT = /<input\s(?:[^<>"']|"[^"<]*"|'[^'<]*')*(?:"[^"<]*|'[^'<]*)?$/i;

/** Where an ending starts that may still become a secret when more text follows; the length of `text` when none may. */
function unfinishedSecret(text: string): number {
  let start = text.length;
  const goesOn = (end: number, more: string, types?: ReadonlySet<string>): void => {
    for (const region of secretRegions(text.slice(0, end) + more, types)) {
      if (region.start < end && region.end > end) start = Math.min(start, region.start);
    }
  };
  let end = text.length;
  while (text[end - 1] === "\\") end -= 1; // the start of an escaped "/" inside a token
  goesOn(end, TOKEN);
  for (const more of ADDRESS_ENDS) goesOn(end, more, ADDRESSES);

  const tag = text.lastIndexOf("<"), field = tag >= 0 && TAG_STARTS.test(text.slice(tag)) ? tag : text.length;
  // A field ends after more text, at once (the rule has a longest section), or with the rest of an end that has begun.
  const begun = (close: string): string[] => [2, 1].filter(length => close !== "" && text.slice(0, field).endsWith(close.slice(0, length))).map(length => close.slice(length));
  const ends = CLOSES.flatMap(close => [MORE + close, close, ...begun(close)]);
  for (const name of new Set(Array.from(text.matchAll(ELEMENT), match => match[1]!))) {
    if (secretRegions(`<${name}>${MORE}</${name}>`, FIELD).length > 0) for (const more of ends) goesOn(field, `${more}</${name}>`, FIELD);
  }
  const input = OPEN_INPUT.exec(text);
  if (input !== null) start = Math.min(start, input.index);
  if (start === text.length) return start;

  // A secret can hold another one. The text never ends inside one that is whole already, or its first part would show.
  const whole = secretRegions(text), around = (at: number): Region | undefined => whole.find(region => region.start < at && region.end > at);
  for (let outer = around(start); outer !== undefined; outer = around(start)) start = outer.start;
  return start;
}

/**
 * What a person may see of an answer that is still being written: the text so far with its secrets replaced, without an
 * ending that may still become a secret. `waits` is where that ending starts; give it back with the next, longer text.
 */
export function showable(text: string, waited: number): { readonly text: string; readonly waits: number } {
  const from = Math.max(0, waited - BEFORE), waits = from + unfinishedSecret(text.slice(from));
  const ready = text.slice(0, waits), shown = redactSdkText(ready);
  if (shown === ready) return { text: shown, waits };
  // A key that touches the end of another secret can be seen only once that one is replaced, so the ending is read again.
  const tail = Math.max(0, shown.length - BEFORE);
  return { text: shown.slice(0, tail + unfinishedSecret(shown.slice(tail))), waits };
}
