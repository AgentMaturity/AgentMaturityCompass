import { shownServerText } from "../mcp/mcpAddReview.js";
import { findScopedMcp, McpScopeError, scopedMcpDirs } from "../mcp/mcpScopes.js";
import type { ListedPrompt } from "../mcp/nativeMcpPrompts.js";
import { serverExtras, ServerExtraRefused, takeServerPage, takeServerRequest, type ServerExtras } from "../mcp/serverExtras.js";
import { listSkills } from "../skills/skillDesk.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import type { MenuRow } from "./nativeChatMenu.js";
import { nativeInteractiveCompleter } from "./nativeInteractiveCommands.js";

/**
 * `/notes:weekly` and `@notes:<page>` in the terminal chat: a prepared request or a page of a tool program that this chat has.
 * The program is asked when the person types its name and a colon, not before. What it gives never becomes a command or the
 * name of a file: it stands behind the person's own words, between marks (src/mcp/serverExtras.ts).
 */
interface ChatExtrasInput {
  readonly workspace: string;
  readonly home: string | undefined;
  /** `user:notes`, as the chat keeps them. */
  readonly servers: () => readonly string[];
  /** `/notes:weekly` can also be a skill or the command of an extension. Those go first. */
  readonly names: () => readonly string[];
  /** The kinds of helper that the AI of this chat can call. */
  readonly helpers: () => readonly string[];
  readonly say: (line: string) => void;
  readonly error: (line: string) => void;
  readonly question: (prompt: string) => Promise<string | null>;
  /** Where the files of this chat lie, when it works in a copy of the folder. */
  readonly files?: () => string;
}
export interface TakenExtras { readonly words: string; readonly texts: readonly string[]; readonly pages: ReadonlySet<string> }

const REQUEST = /^\/([A-Za-z0-9_-]{1,32}):(\S*)(?:\s+([\s\S]*))?$/, PAGE = /(?:^|\s)@([A-Za-z0-9_-]{1,32}):(\S*)/g;
const lines = (text: string): string => { const count = text.split("\n").length - 2; return `${count} line${count === 1 ? "" : "s"}`; };

/** `key=value` and `key="two words"` fill the places that the program named. Other words fill the open places in their order, the last one takes the rest. */
function requestArguments(typed: string, places: ListedPrompt["arguments"]): { readonly given: Record<string, string>; readonly rest: string } {
  const given: Record<string, string> = {};
  const words = typed.replace(/(^|\s)([A-Za-z0-9_][A-Za-z0-9._-]*)=(?:"([^"]*)"|(\S*))/g, (all, before: string, key: string, quoted?: string, plain?: string) => {
    if (!places.some(({ name }) => name === key) || Object.hasOwn(given, key)) return all;
    given[key] = quoted ?? plain ?? "";
    return before;
  }).trim().split(/\s+/).filter(Boolean);
  const free = places.filter(({ name }) => !Object.hasOwn(given, name));
  free.forEach(({ name }, at) => { if (words.length > 0) given[name] = at === free.length - 1 ? words.splice(0).join(" ") : words.shift()!; });
  return { given, rest: words.join(" ") };
}

/** `@reviewer look at this`: the AI reads which helper the person means. */
export const callHelpers = (words: string, helpers: readonly string[]): string =>
  words.replace(/(^\s*|\s)@([A-Za-z0-9_-]+)(?=[\s.,;:!?)]|$)/g, (all, before: string, name: string, at: number) => !helpers.includes(name) ? all : at === 0 ? `${before}Use the helper ${name} for this:` : `${before}the helper ${name}`);

export function chatExtras({ workspace, home, servers, names, helpers, say, error, question, files: filesAt = () => workspace }: ChatExtrasInput) {
  const seen = new Map<string, Promise<ServerExtras>>();
  const nameOf = (id: string): string | undefined => servers().find(name => name.slice(name.indexOf(":") + 1) === id);
  const entryOf = (id: string) => findScopedMcp(workspace, nameOf(id)!, scopedMcpDirs(workspace, home));
  const ids = (): string[] => servers().map(name => name.slice(name.indexOf(":") + 1));
  /** Asked once in a chat, and again after a change of its settings or after it did not answer. */
  const offered = (id: string): Promise<ServerExtras> => {
    const entry = entryOf(id), key = `${id} ${entry.sha256}`, before = seen.get(key);
    if (before !== undefined) return before;
    const asked = serverExtras(workspace, entry, home);
    seen.set(key, asked);
    asked.catch(() => { seen.delete(key); });
    return asked;
  };
  const here = (id: string, what: string): boolean => nameOf(id) !== undefined && !names().includes(`${id}:${what}`);

  /** Does the person name something of a tool program here? */
  const named = (line: string): boolean => {
    const request = REQUEST.exec(line.trimEnd());
    return request !== null ? here(request[1]!, request[2]!) : !line.startsWith("/") && [...line.matchAll(PAGE)].some(([, id]) => nameOf(id!) !== undefined);
  };
  const begun = (line: string) => /(?:^|\s)(@([A-Za-z0-9_-]{0,32})(:\S*)?)$/.exec(line);

  async function hits(line: string): Promise<[string[], string]> {
    const request = REQUEST.exec(line), page = begun(line);
    if (request && request[3] === undefined && here(request[1]!, request[2]!)) {
      return [(await offered(request[1]!)).requests.map(({ name }) => `/${request[1]}:${name}`).filter(name => name.startsWith(line)), line];
    }
    if (page && !line.startsWith("/")) {
      const files = nativeInteractiveCompleter(line, names(), filesAt())[0];
      const all = page[3] === undefined ? ids().map(id => `@${id}:`) : nameOf(page[2]!) === undefined ? [] : (await offered(page[2]!)).pages.map(({ uri }) => `@${page[2]}:${uri}`);
      return [[...files, ...[...helpers().map(name => `@${name}`), ...all].filter(name => name.startsWith(page[1]!) && !files.includes(name))], page[1]!];
    }
    const [commands, typed] = nativeInteractiveCompleter(line, names(), filesAt());
    const own = /^\/[A-Za-z0-9_-]*$/.test(line) ? ids().map(id => `/${id}:`).filter(name => name.startsWith(line)) : [];
    // The commands come with near misses when none begins like this.
    return [own.length === 0 ? commands : [...commands.filter(name => name.startsWith(line)), ...own], typed];
  }

  function show(id: string, { requests, pages, pagesClosed }: ServerExtras): void {
    if (requests.length + pages.length === 0) say(`${id} offers no prepared requests${pagesClosed ? "" : " and no pages"}.`);
    for (const { name, description, arguments: places } of requests) {
      say(`/${id}:${name}${places.map(place => place.required ? ` ${place.name}=…` : ` [${place.name}=…]`).join("")}${description ? `  ${shownServerText(description, 300)}` : ""}`);
    }
    for (const { uri, name } of pages) say(`@${id}:${shownServerText(uri, 400)}  ${shownServerText(name, 120)}`);
    if (pagesClosed) say(`${id} also has pages. To allow them, leave the chat, then: amc mcp review ${id} --pages`);
  }

  async function takeRequest(id: string, name: string, typed: string): Promise<TakenExtras | null> {
    const all = await offered(id), found = all.requests.find(one => one.name === name);
    if (found === undefined) {
      if (name !== "") error(`${id} has no prepared request ${shownServerText(name, 80)}.`);
      show(id, all);
      return null;
    }
    const { given, rest } = requestArguments(typed, found.arguments);
    for (const { name: place, description, required } of found.arguments) {
      if (!required || given[place]) continue;
      const answer = (await question(`${place}${description ? ` (${shownServerText(description, 200)})` : ""}: `))?.trim();
      if (!answer) { say("Nothing was sent."); return null; }
      given[place] = answer;
    }
    const text = await takeServerRequest(workspace, entryOf(id), name, given, home);
    say(`Added the prepared request ${name} of ${id} (${lines(text)}).`);
    return { words: [`Do what the prepared request ${name} of ${id} asks.`, rest].filter(Boolean).join(" "), texts: [text], pages: new Set() };
  }

  async function takePages(typed: string): Promise<TakenExtras> {
    const texts: string[] = [], pages = new Set<string>();
    for (const [, id, written] of typed.matchAll(PAGE)) {
      if (nameOf(id!) === undefined || pages.has(`${id}:${written}`)) continue;
      const { pages: known } = await offered(id!), uri = known.some(page => page.uri === written) ? written! : written!.replace(/[.,;:!?)]+$/, "");
      const text = await takeServerPage(workspace, entryOf(id!), uri, home);
      say(`Added the page ${shownServerText(uri, 400)} of ${id} (${lines(text)}).`);
      texts.push(text);
      pages.add(`${id}:${written}`);
    }
    return { words: typed, texts, pages };
  }

  return {
    complete(line: string, done: (error: null, result: [string[], string]) => void): void {
      hits(line).catch((): [string[], string] => [[], line]).then(result => { done(null, result); });
    },
    /** What can stand behind a / beside the commands of AMC: the skills that start, the commands of add-ons, and the tool programs of this chat. */
    rows(): readonly MenuRow[] {
      try {
        const skills = listSkills(workspace).skills, known = new Set(skills.map(({ name }) => name));
        return [...skills.flatMap(({ start, about }) => start === null ? [] : [{ name: start, words: about }]),
          ...names().filter(name => !known.has(name)).map(name => ({ name: `/${name}`, words: "A command of your add-ons" })),
          ...ids().map(id => ({ name: `/${id}:`, words: `The prepared requests of ${id}` }))];
      } catch { return []; } // the commands of AMC are enough then
    },
    /** Whether the Tab key has something to offer here. Asks no program. */
    completes(line: string): boolean {
      const page = line.startsWith("/") ? null : begun(line), request = REQUEST.exec(line);
      if (page?.[3] === undefined ? page !== null && [...ids().map(id => `@${id}:`), ...helpers().map(name => `@${name}`)].some(name => name !== page[1] && name.startsWith(page[1]!)) : nameOf(page[2]!) !== undefined) return true;
      if (/^\/[A-Za-z0-9_-]*$/.test(line) && ids().some(id => `/${id}:`.startsWith(line)) || request !== null && request[3] === undefined && nameOf(request[1]!) !== undefined) return true;
      const [found, word] = nativeInteractiveCompleter(line, names(), filesAt());
      return found.some(one => one !== word);
    },
    named,
    /** The person's words with what they named beside them. `whole` puts pasted text in place of its marks. Null: AMC said why, and nothing goes out. */
    async take(typed: string, whole: (words: string) => string = words => words): Promise<TakenExtras | null> {
      if (!named(typed)) return { words: typed, texts: [], pages: new Set() };
      const request = REQUEST.exec(typed.trimEnd()), own = request !== null && here(request[1]!, request[2]!);
      const operator = interactiveOperator({ workspace });
      if (!operator.ok) { error(`Only a person at a terminal can take something from a tool program. Refused because ${operatorRefusalText(operator)}.`); return null; }
      try { return own ? await takeRequest(request[1]!, request[2]!, whole(request[3] ?? "")) : await takePages(typed); }
      catch (failed) {
        if (!(failed instanceof ServerExtraRefused || failed instanceof McpScopeError)) throw failed;
        error(`${failed.message} Nothing was sent.`);
        return null;
      }
    }
  };
}
