/**
 * Plan a list of literal edits against one read of a file (P1-36).
 *
 * Pure and all-or-nothing: edits apply in order to an in-memory string, and
 * the first one that cannot apply throws, so the caller writes either every
 * edit or none. Replacement is a splice, never `String.prototype.replace`,
 * which would expand `$&`, `$$`, `` $` `` and `$'` in the agent's text.
 *
 * HP-13: an edit with no exact occurrence is looked for under the canonical forms of `editMatch.ts`, once and only for
 * a single replacement; the plan names each edit that matched that way and the form.
 */
import { canonicalBudget, FORM_WORDS, searchCanonical, StyleError, styledReplacement, type CanonicalForm } from "./editMatch.js";

export interface LiteralEdit {
  readonly find: string;
  readonly replace: string;
  readonly replaceAll?: boolean;
}

interface CanonicalEditMatch {
  /** 1-based position of the edit in the call. */
  readonly edit: number;
  readonly form: CanonicalForm;
}

export interface EditPlan {
  readonly after: string;
  readonly replacements: number;
  readonly perEdit: readonly number[];
  /** Edits that matched by canonical form, not byte for byte (HP-13). Empty when every edit matched exactly. */
  readonly matches: readonly CanonicalEditMatch[];
}

export class EditPlanError extends Error {
  override readonly name = "EditPlanError";
  /** Set when an edit's text was found nowhere, exactly or by any canonical form: the text the hint looks for, and where. */
  readonly unmatched: { readonly text: string; readonly find: string } | null;
  constructor(message: string, unmatched: { readonly text: string; readonly find: string } | null = null) {
    super(message);
    this.unmatched = unmatched;
  }
}

/** Every start of `find`, overlapping ones included: in "aaa", "aa" starts twice, and picking one would be a guess. */
function occurrences(text: string, find: string): number {
  let count = 0;
  for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + 1)) count++;
  return count;
}

/** Left to right, without overlap, never rescanning inserted text. */
function replaceEvery(text: string, find: string, replace: string): { readonly text: string; readonly count: number } {
  const parts: string[] = [];
  let from = 0;
  for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, from)) {
    parts.push(text.slice(from, at), replace);
    from = at + find.length;
  }
  parts.push(text.slice(from));
  return { text: parts.join(""), count: (parts.length - 1) / 2 };
}

export function planLiteralEdits(before: string, edits: readonly LiteralEdit[], path = "the file"): EditPlan {
  let text = before;
  const perEdit: number[] = [];
  const matches: CanonicalEditMatch[] = [];
  const budget = canonicalBudget();
  edits.forEach((edit, index) => {
    const label = edits.length === 1 ? "" : `edit ${index + 1} of ${edits.length}: `;
    const refuse = (problem: string, unmatched: EditPlanError["unmatched"] = null) => new EditPlanError(label + problem, unmatched);
    if (edit.find.length === 0) throw refuse("find is empty");
    if (edit.find === edit.replace) throw refuse("find and replace are identical; nothing would change");
    const at = text.indexOf(edit.find);
    if (at === -1) {
      // The hint looks in the file as it is on disk, so its line numbers are the file's own.
      const notFound = () => refuse(`no occurrence of that text in ${path}`, { text: before, find: edit.find });
      // A canonical match replaces one place; replaceAll by canonical form would widen what one call can change.
      if (edit.replaceAll === true) throw notFound();
      const search = searchCanonical(text, edit.find, budget);
      if (search.kind === "none") throw notFound();
      if (search.kind === "spent") {
        throw refuse(`no exact occurrence of that text in ${path}, and this call has used its budget for looking again ignoring invisible differences; send fewer edits per call, copied from the file`);
      }
      if (search.kind === "ambiguous") {
        throw refuse(`that text is not in ${path} exactly, and it matches ${search.count} places ${FORM_WORDS[search.form]}; include more context, copied from the file`);
      }
      const { match } = search;
      let replacement: string;
      try {
        replacement = styledReplacement(text, match, edit.replace);
      } catch (error) {
        if (error instanceof StyleError) throw refuse(`that text matches one place ${FORM_WORDS[match.form]}, but ${error.message}`);
        throw error;
      }
      if (replacement === text.slice(match.start, match.end)) {
        throw refuse(`that text matches one place ${FORM_WORDS[match.form]}, and the replacement in the file's style is the same bytes; nothing would change`);
      }
      text = text.slice(0, match.start) + replacement + text.slice(match.end);
      perEdit.push(1);
      matches.push({ edit: index + 1, form: match.form });
      return;
    }
    if (edit.replaceAll === true) {
      const replaced = replaceEvery(text, edit.find, edit.replace);
      text = replaced.text;
      perEdit.push(replaced.count);
      return;
    }
    const count = occurrences(text, edit.find);
    if (count > 1) throw refuse(`that text appears ${count} times in ${path}; include more context or set replaceAll`);
    text = text.slice(0, at) + edit.replace + text.slice(at + edit.find.length);
    perEdit.push(1);
  });
  return { after: text, replacements: perEdit.reduce((sum, count) => sum + count, 0), perEdit, matches };
}
