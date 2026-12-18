// AMC supplies no evidence IDs with a fictional example. This finds the common ways a model reply writes one:
// the “evh:” prefix, or a field whose name is, or ends in, evidenceRefs and that holds a value. It does not check
// whether a citation is valid.
// ponytail: wording only, so it cannot tell where a reference came from. A task input that already carries “evh:” or
// an “Evidence Ref:” label is flagged when the reply repeats it, and so is a longer key such as hasEvidenceRefs.
// A reference under another name is not flagged. Compare the reply with the task input if that starts to matter.
// ponytail: normalize("NFKC") takes quadratic time on a long run of unordered combining marks: about 0.14 s at 24,000
// characters and 1 s at 65,000. The signed rule makes the same call. Cap the length first if longer replies are read.
// No lookbehind here: the Mac app's web view on macOS 12 cannot parse one, and this file loads with the page.
const dress = /["'`*\\\u2018\u2019\u201c\u201d]/gu;
const field = String.raw`evidence[ _-]?refs?[ \t_]*[:=]`;
const unseen = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}`;
// A word for no reference. Letters, digits or a hyphen after it make it a value, also behind a hidden character.
const word = String.raw`(?:null|none|n\/a|unknown)(?![_${unseen}]*[\p{L}\p{N}-])`;
// A field that says no reference was given: nothing after the name, empty brackets, or a value that starts with one such
// word, bare, alone in brackets or as a list item. A bullet before empty brackets is a checkbox, not an empty list.
// Only the field and that word are set aside. The rest of the reply is still read for “evh:” and for another field,
// but not as this field's value, so “none, see X” passes. A value that starts any other way counts as a reference,
// also one that says “not provided” in other words.
const none = new RegExp(field + String.raw`[\s_]*(?:[\[({][\s\[({]*[\])}]|(?:[-\u2013\u2014\u2022][\s_]*)?(?:[\[({][\s\[({]*${word}\s*[\])}]|${word}|(?=[,}]|$)))`, "giu");
const marker = new RegExp(String.raw`evh\s*:|` + field, "iu");
const hidden = new RegExp(`[${unseen}]`, "gu");

export function mentionsRecord(text) {
  // A line break written as a backslash and a letter becomes a line break. Quotes, emphasis marks and other backslashes
  // go next, so JSON, JSON inside a string, Markdown and a plain label read alike. A field is set aside as written,
  // before hidden characters are removed, so a hidden character inside it keeps the reply flagged.
  return marker.test(text.normalize("NFKC").replace(/\\[nrt]/g, "\n").replace(dress, "").replace(none, "").replace(hidden, ""));
}

/** Pass `saved` only where the page offers a working control for the signed record of this run. */
export function recordWarning(text, saved = false) {
  if (!mentionsRecord(text)) return "";
  return `<p class="try-warn" role="status"><strong>This reply contains what looks like an AMC evidence ID.</strong> AMC supplied no evidence IDs for this example and has not looked this one up in the AMC ledger. Check where it came from before using the reply.${saved ? " You can still save the signed record of this run." : ""}</p>`;
}
