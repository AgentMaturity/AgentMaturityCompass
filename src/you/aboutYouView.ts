/** Everything AMC keeps about a person, as the page About you and `amc me` show it, and why no AI gets it when that is so. */
import { aboutYouPart } from "../prompt/context/aboutYouContext.js";
import { workNow } from "./aboutYouChoices.js";
import { aiCompanies, aiName, isKnownAi, type AiCompany } from "./aboutYouCompanies.js";
import { aboutYouAllowed, NOBODY } from "./aboutYouPerson.js";
import { becauseOf, noticedNow, type NoticedView } from "./aboutYouSignals.js";
import { wordsForAi } from "./alwaysText.js";
import { ABOUT_YOU_LIMITS, aboutYouEverywhere, charactersForAi, NOTHING_KEPT, readAboutYou, whyDamaged, type AboutYou, type AboutYouKind, type AboutYouLine, type AboutYouOptions } from "./aboutYouStore.js";

export interface LineView {
  readonly id: string;
  /** The number in `amc me`. It stays with the line, so a list can have gaps. */
  readonly number: number;
  readonly kind: AboutYouKind;
  readonly text: string;
  readonly on: boolean;
  readonly from: AboutYouLine["from"];
  /** The presses behind a line that AMC asked for, as a sentence. */
  readonly because: string | null;
  /** The name of the assistant the person brought the line from. */
  readonly assistant: string | null;
  readonly at: string;
  /** The last day on which the person said that it is still true. */
  readonly checked: string | null;
}

export interface AboutYouView {
  /** False while the person paused everything. */
  readonly on: boolean;
  /** Whether it counts in every folder of this computer, and not for one account only. */
  readonly everywhere: boolean;
  /** Whether this project lets an AI get the lines. */
  readonly allowed: boolean;
  /**
   * The sentence that says why no AI gets the lines, when the project or a damaged file is the cause, or why only an AI on
   * this computer does.
   */
  readonly reason: string | null;
  readonly damaged: boolean;
  readonly lines: readonly LineView[];
  /** The person's own text for every AI, or null when there is none. */
  readonly always: { readonly text: string; readonly on: boolean; readonly at: string } | null;
  /** The person's own way of answering, or null. Only a chat that chose it brings it, so it is not in `goesAlong`. */
  readonly way: { readonly name: string; readonly text: string; readonly at: string } | null;
  /**
   * Word for word what goes along with a message now, or null when nothing does. A line about tools never does.
   * `characters` counts the lines, as the limit does. `companies` says who gets it.
   */
  readonly goesAlong: { readonly text: string; readonly lines: number; readonly characters: number } | null;
  /** Whether AMC counts which buttons the person presses. */
  readonly notice: boolean;
  /** What AMC asks the person about. Other presses it counted stay in the file. */
  readonly noticed: readonly NoticedView[];
  readonly order: AboutYou["order"];
  readonly work: ReturnType<typeof workNow>;
  readonly hiddenFrom: readonly string[];
  /** Every AI company AMC knows, its AIs, and whether the person lets it have the lines. A pause does not show here. */
  readonly companies: readonly AiCompany[];
  readonly limits: typeof ABOUT_YOU_LIMITS;
}

const UNKNOWN_COMPANY = "One company on your list is not known to this version of AMC. Your lines stay here until you check the list.";

/** Claude Code answers no chat of AMC, so it is not in the list of AIs. */
const assistantName = (id: string): string => id === "claude-code" ? "Claude Code" : aiName(id);

/** `person` is null when nobody is behind the sign-in: then the page is empty and says so. */
export function aboutYouView(workspace: string, person: string | null, options: AboutYouOptions = {}): AboutYouView {
  const kept = person === null ? NOTHING_KEPT : readAboutYou(person, options), value = kept === "damaged" ? NOTHING_KEPT : kept;
  const problem = person !== null && kept === "damaged" ? whyDamaged(person, options) : null;
  const { allowed, reason } = person === null ? { allowed: false, reason: NOBODY } : aboutYouAllowed(workspace);
  const going = allowed ? wordsForAi(value) : [], lines = value.lines.filter(line => going.some(one => one.id === line.id));
  return {
    on: value.on, everywhere: person !== null && aboutYouEverywhere(person, options), allowed, reason: reason ?? problem ?? (value.hiddenFrom.every(isKnownAi) ? null : UNKNOWN_COMPANY), damaged: problem !== null,
    lines: value.lines.map(line => ({ ...line, because: becauseOf(line.because), assistant: line.assistant === undefined ? null : assistantName(line.assistant), checked: line.checked ?? null })),
    always: value.always === undefined ? null : { text: value.always.text, on: value.always.on, at: value.always.at },
    way: value.way === undefined ? null : { name: value.way.name, text: value.way.text, at: value.way.at },
    goesAlong: going.length === 0 ? null : { text: aboutYouPart(going), lines: lines.length, characters: charactersForAi(lines) },
    notice: value.notice !== false, noticed: noticedNow(value), order: value.order, work: workNow(value), hiddenFrom: value.hiddenFrom, companies: aiCompanies(value.hiddenFrom), limits: ABOUT_YOU_LIMITS
  };
}
