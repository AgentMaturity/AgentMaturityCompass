/**
 * What a person sets beside the lines: the pause, the AI companies that get nothing, the order of their AIs and the AI
 * they want first for a kind of work. The order and the work list only fill in the first choice of a chat.
 */
import { isDeepStrictEqual } from "node:util";
import { AI_COMPANIES } from "../llm/aiCompanies.js";
import { AI_IDS, aiName, mainAi } from "./aboutYouCompanies.js";
import { forgetLine } from "./aboutYouLines.js";
import { AboutYouError, type AboutYou, type AiChoice, type MenuAi, type WorkKind } from "./aboutYouStore.js";

/** A whole list as the person leaves it, and the list they had read. */
interface NewList<T> { readonly was: readonly T[]; readonly is: readonly T[] }

export interface Choices {
  readonly on?: boolean;
  /** Whether AMC counts which buttons the person presses. */
  readonly notice?: boolean;
  readonly hiddenFrom?: NewList<string>;
  readonly order?: NewList<MenuAi>;
  /** Only the kinds named here change. null takes the choice for that kind away. */
  readonly work?: Readonly<Partial<Record<WorkKind, AiChoice | null>>>;
}

/** The AI for each kind of work, now. A choice that came with a line is off while the line is off. */
export function workNow({ work, lines }: AboutYou): Readonly<Partial<Record<WorkKind, AiChoice>>> {
  return Object.fromEntries(Object.entries(work).flatMap(([kind, { line: from, ...choice }]) =>
    from === undefined || lines.some(line => line.id === from && line.on) ? [[kind, choice]] : []));
}

/** An older page does not bring back what the person changed in a newer one, such as a company they switched off. */
function listNow<T>(now: readonly T[], next: NewList<T> = { was: now, is: now }): readonly T[] {
  if (!isDeepStrictEqual(now, next.was)) throw new AboutYouError("LIST_CHANGED", 409, "It changed while you were reading. Open it again.");
  return next.is;
}

const plain = (name: string): string => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** Two AIs never answer to one name, and no AI stands there under the name of another one. */
function assertNames(order: readonly MenuAi[]): void {
  const named = order.filter(({ called }) => called !== undefined).map(ai => ({ ...ai, name: plain(ai.called!) }));
  if (new Set(named.map(({ name }) => name)).size !== named.length) throw new AboutYouError("NAME_TAKEN", 409, "You have an AI with this name already.");
  const isOther = ({ provider, model, name }: typeof named[number]): boolean => {
    const own = mainAi(provider);
    return order.some(ai => plain(ai.model) === name && (ai.model !== model || ai.provider !== provider))
      || AI_COMPANIES.some(({ id, name: company, ais }) => id !== own && [company, ais].some(real => plain(real) === name))
      || AI_IDS.some(id => mainAi(id) !== own && plain(aiName(id)) === name);
  };
  if (named.some(isOther)) throw new AboutYouError("NAME_TAKEN", 409, "Another AI has this name. Choose another one.");
}

export function changeChoices(value: AboutYou, { on = value.on, notice = value.notice !== false, hiddenFrom, order, work = {} }: Choices): AboutYou {
  if (order !== undefined) assertNames(order.is);
  const { notice: _, ...chosen } = (Object.entries(work) as [WorkKind, AiChoice | null][]).reduce(chooseFor, value);
  return { ...chosen, on, ...(notice ? {} : { notice }), hiddenFrom: [...new Set(listNow(value.hiddenFrom, hiddenFrom))], order: [...listNow(value.order, order)] };
}

function chooseFor(value: AboutYou, [kind, choice]: readonly [WorkKind, AiChoice | null]): AboutYou {
  const before = value.work[kind], line = value.lines.find(one => one.id === before?.line);
  // The line that came with a choice names its AI. With another model it stays true; with another AI it goes.
  const same = choice !== null && before !== undefined && mainAi(choice.provider) === mainAi(before.provider);
  const next = line === undefined || same ? value : forgetLine(value, line.id), { [kind]: _, ...others } = next.work;
  // A line that is off does not switch off what the person chooses now.
  return { ...next, work: choice === null ? others : { ...others, [kind]: { ...choice, ...(same && line?.on ? { line: line.id } : {}) } } };
}
