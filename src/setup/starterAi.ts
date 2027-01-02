/**
 * `amc` and `amc chat` without the name of an AI: the AI of the last chat here, else a list of what can answer now. AMC looks only at the programs on this computer by
 * itself. It asks a company for its AIs after the person chose this company, and never a company whose key it lacks.
 */
import { basename } from "node:path";
import inquirer from "inquirer";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { AI_COMPANIES, type AiCompanyId } from "../llm/aiCompanies.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { placedKey } from "../llm/companyRequest.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { myAis, type MyAis } from "../llm/myAis.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { checkedAddress, hostOf, placeOf, usualBase } from "../llm/workspaceAis.js";
import { chatStartOf } from "../studio/chatStart.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { pathExists } from "../utils/fs.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { browserPerson, terminalPerson } from "../you/aboutYouPerson.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { renderNativeGuideCommand } from "./nativeFirstUseGuide.js";
import { listChats } from "./nativeInteractiveNavigation.js";
import { addressesOf } from "./starterAddresses.js";

export interface ChosenAi {
  readonly provider: string;
  /** Missing: AMC has no list, so it asks for the name. */
  readonly model?: string;
  /** Another address on this computer than the one that counts here. */
  readonly baseUrl?: string;
}
type Local = (typeof STUDIO_LOCAL_PROVIDERS)[number];
type Found = Pick<MyAis, "name" | "models"> & { readonly provider: Local; readonly baseUrl?: string; /** The folder where the person used this address; "" for one with the name of this folder. */ readonly folder?: string | undefined };

interface Row<T> { readonly name: string; readonly value: T }
export interface StarterAsk {
  readonly workspace: string;
  readonly agentId: string;
  readonly credentials: Pick<CredentialsService, "resolve"> & Partial<Pick<CredentialsService, "describe">>;
  readonly log: (line: string) => void;
  /** Why the saved keys stay closed. A person reads it where a key is missing, and never before an AI that needs none. */
  readonly closed?: string | undefined;
  /** One of these rows; null when the person leaves the list. */
  readonly pick: <T>(message: string, rows: readonly Row<T>[]) => Promise<T | null>;
  /** Words that the person types; null when the person leaves the question. */
  readonly ask: (message: string) => Promise<string | null>;
  /** Asks for this key without showing it and keeps it. False: nothing was typed. */
  readonly keepKey: (name: string) => Promise<boolean>;
  /** The AIs that the rules here do not allow. */
  readonly refused: (providers: readonly string[]) => Promise<ReadonlySet<string>>;
}

const TYPE_IT = "type" as const;
const PER_PROGRAM = 6; // more than these stand behind one line of their program
const LOOK_MS = 3000;

/** A program that hangs does not hold up the list. */
const inTime = async <T>(work: Promise<T>, otherwise: T): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([work.catch(() => otherwise), new Promise<T>(done => { timer = setTimeout(() => { done(otherwise); }, LOOK_MS); })]); }
  finally { clearTimeout(timer); }
};

/** What the programs on this computer answer, at their usual addresses or at another one here. No company is asked and nothing leaves the computer. */
async function askedHere(workspace: string, only: readonly Local[], at?: string): Promise<readonly (Found & Pick<MyAis, "problem" | "silent">)[]> {
  const none: readonly MyAis[] = [], credentials = { resolve: () => null };
  const all = await Promise.all(only.map(async provider => (await inTime(myAis({ workspace, credentials, only: provider, at }), none)).map(one => ({ ...one, provider, ...(at === undefined ? {} : { baseUrl: at }) }))));
  return all.flat();
}
const aisHere = async (workspace: string, only: readonly Local[] = STUDIO_LOCAL_PROVIDERS, at?: string): Promise<readonly Found[]> =>
  (await askedHere(workspace, only, at)).filter(({ models }) => models.length > 0);

/** What a person needs to know before the press: Ollama can also run an AI in its own cloud. */
const whereItRuns = (leaves: boolean | null | undefined, program: string): string =>
  leaves === true ? `in the cloud of ${program}, can cost money` : leaves === false ? "on this computer, free" : "on this computer";

/** An AI that answers without a question about it. Without `ai` it is for `amc chat` to say which one. */
export interface ReadyAi { readonly name: string; readonly ai?: { readonly provider: string; readonly model: string } }

/** For the menu of `amc`: the person's usual AI, else what runs on this computer. Null when AMC knows none. No company is asked. */
export async function readyAi(workspace: string): Promise<ReadyAi | null> {
  try {
    if ((chatStartOf(terminalPerson(workspace))?.ais ?? []).length > 0) return { name: "your usual AI" };
    const here = (await aisHere(workspace)).flatMap(({ provider, models }) => models.filter(({ leaves }) => leaves !== true).map(({ id: model }) => ({ provider, model }))), [one] = here;
    return one === undefined ? null : here.length === 1 ? { name: `${one.model} on this computer`, ai: one } : { name: "an AI on this computer" };
  } catch { return null; }
}

const modelRows = ({ provider, name, models, baseUrl, folder }: Found): Row<ChosenAi>[] => models.map(({ id, leaves }) =>
  ({ name: `${id} · ${name}${baseUrl === undefined ? "" : ` at ${hostOf({ baseUrl })}`}${folder === undefined ? "" : folder === "" ? ", as last time" : `, as in the folder ${folder}`} · ${whereItRuns(leaves, name)}`, value: { provider, model: id, ...(baseUrl === undefined ? {} : { baseUrl }) } }));

/** An address as people copy it from their program: with or without http://, with "localhost", with /v1 at the end. */
const asAddress = (typed: string): string => typed.trim().replace(/^(?![a-z]+:\/\/)/i, "http://").replace(/^http:\/\/localhost(?=[:/]|$)/i, "http://127.0.0.1");
const EXAMPLE = "http://127.0.0.1:1234";

/** The AIs at an address on this computer that the person typed. Null, with the reason said: AMC got no list there. */
async function aisAt({ workspace, log, pick }: StarterAsk, typed: string, local: readonly Local[]): Promise<Found | null> {
  const written = asAddress(typed), usual = URL.canParse(written) ? local.find(id => new URL(usualBase(id)!).origin === new URL(written).origin) : undefined;
  // Ollama has a list of its own and takes no path. The other programs share one way, so the person says which one runs there.
  const shared = local.filter(id => id !== "ollama");
  let at: string;
  try { at = usual === undefined ? checkedAddress(shared[0] ?? "ollama", written) : new URL(written).origin; } catch (error) { log((error as Error).message); return null; }
  const asks = usual !== undefined ? [usual] : [...local.filter(id => id === "ollama" && new URL(at).pathname === "/"), ...shared.slice(0, 1)];
  const answers = await askedHere(workspace, asks, at), found = answers.find(({ models }) => models.length > 0);
  if (found === undefined) {
    log(answers.find(({ problem, silent }) => problem !== null && !silent)?.problem ?? `No AI answers at ${at} now. Start its program, then try again.`);
    return null;
  }
  if (usual !== undefined || found.provider === "ollama" || shared.length === 1) return found;
  const provider = await pick(`Which program runs at ${hostOf({ baseUrl: at })}? For one that is not here, take ${aiName(shared[0]!)}.`, shared.map(id => ({ name: aiName(id), value: id })));
  return provider === null ? null : { ...found, provider, name: aiName(provider) };
}

async function ofCompany(id: AiCompanyId, ask: StarterAsk): Promise<ChosenAi | null> {
  const { workspace, credentials } = ask, [one] = await myAis({ workspace, credentials, only: id });
  if (one === undefined || one.problem !== null || one.models.length === 0) {
    if (one !== undefined && one.problem !== null) ask.log(one.problem);
    return { provider: id };
  }
  return ask.pick(`Which AI of ${one.name}?`, one.models.map(({ id: model }) => ({ name: model, value: { provider: id, model } })));
}

const named = ({ name, ais }: { readonly name: string; readonly ais: string }): string => name === ais ? name : `${name} (${ais})`;

async function newKey(ask: StarterAsk, without: readonly AiCompanyId[]): Promise<ChosenAi | null> {
  const taken = await ask.pick("Which company is your key from?", AI_COMPANIES.filter(({ id }) => without.includes(id)).map(company => ({ name: named(company), value: company })));
  if (taken === null) return null;
  ask.log(`You get a key at ${taken.keyPage}. Paste it here. AMC does not show it and keeps it on this computer. Enter alone goes back.`);
  return await ask.keepKey(placeOf(ask.workspace, taken.id)!.keyName!) ? ofCompany(taken.id, ask) : null;
}

/** `at`: it was asked at another address than the usual one, and no owner named one for this folder. `folder`: where the person used that address, as in {@link Found}. */
interface LastAi { readonly ai: { readonly provider: string; readonly model: string }; readonly at?: string; readonly folder?: string }

/** The chats that somebody else began on the page. With one account here, each chat is one of this person. */
function ofOthers(workspace: string): ReadonlySet<string | null> {
  if (!pathExists(usersConfigPath(workspace)) || listVerifiedUsers(workspace).users.length < 2) return new Set();
  const me = terminalPerson(workspace);
  return new Set([...new NativeTaskDescriptors(workspace).scan()].flatMap(({ principalId, sessionId }) => browserPerson(principalId) === me ? [] : [sessionId]));
}

/** The AI that this person's last new chat here began with, when it is a real one and the rules allow it. Another AI that a person took in a chat counts for that chat. */
function lastAi({ workspace, agentId }: StarterAsk, refused: ReadonlySet<string>): LastAi | null {
  try {
    const others = ofOthers(workspace), last = listChats(workspace, agentId).filter(({ chat }) => !others.has(chat.sessionId)).map(({ ai, address, begun = { at: 0, ai, address } }) => ({ address: begun.address, ai: begun.ai ?? null, at: begun.at }))
      .filter(({ ai }) => ai !== null).sort((one, other) => other.at - one.at)[0];
    if (last === undefined || last.ai === null || last.ai.provider === "stub" || refused.has(last.ai.provider)) return null;
    const now = last.address === undefined ? null : placeOf(workspace, last.ai.provider);
    return last.address === undefined || now?.own === true || (now !== null && hostOf(now) === hostOf({ baseUrl: last.address })) ? { ai: last.ai } : { ai: last.ai, at: last.address };
  } catch { return null; }
}

/** The AI at the address on this computer that the person used last in another folder. An address that an owner named for this folder comes before it. */
function lastElsewhere({ workspace }: StarterAsk, local: readonly Local[]): LastAi | null {
  try {
    const [used] = addressesOf(terminalPerson(workspace));
    return used === undefined || !local.includes(used.provider) || placeOf(workspace, used.provider)?.own !== false ? null
      : { ai: { provider: used.provider, model: used.model }, at: used.baseUrl, folder: used.folder === basename(workspace) ? "" : escapeTerminalControls(used.folder) };
  } catch { return null; }
}

/**
 * The program of the last chat at that other address, its AI of then first.
 * Null, with the command said: that address is not on this computer, so AMC does not ask there before the person says so.
 */
async function lastPlace({ workspace, log }: StarterAsk, last: LastAi | null, local: readonly Local[]): Promise<readonly Found[] | null> {
  if (last?.at === undefined) return [];
  const { ai, at } = last, provider = local.find(id => id === ai.provider);
  if (provider === undefined || !isLoopbackHttp(new URL(at))) {
    const command = renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "chat", "--ai", `${ai.provider}/${ai.model}`, "--base-url", at] });
    log(escapeTerminalControls(`Your last chat here asked ${ai.model} at ${hostOf({ baseUrl: at })}. To ask there again, type: ${command}${provider === undefined ? " --credential <name of its key>" : ""}`));
    return null;
  }
  const first = ({ id }: { readonly id: string }): number => id === ai.model ? 0 : 1;
  return (await aisHere(workspace, [provider], at)).map(found => ({ ...found, folder: last.folder, models: [...found.models].sort((one, other) => first(one) - first(other)) }));
}

async function fromAddress(ask: StarterAsk, local: readonly Local[]): Promise<ChosenAi | null> {
  const typed = (await ask.ask(`Its address, for example ${EXAMPLE} (Enter goes back): `))?.trim(), found = typed ? await aisAt(ask, typed, local) : null;
  return found === null ? null : ask.pick(`Which AI of ${found.name}?`, modelRows(found));
}

/**
 * The AI of the last chat answers again without a question while it can; /model and --ai take another. `type`: AMC asks for the names, as somebody wants who knows them. Null: the person leaves.
 * @param address where the person says that an AI answers (--base-url)
 * @param asks the person wants the list (/model), also where the last AI can answer
 */
export async function chooseAi(ask: StarterAsk, company?: string, address?: string, asks = false): Promise<ChosenAi | typeof TYPE_IT | null> {
  const sayClosed = (): void => { if (ask.closed !== undefined) ask.log(ask.closed); };
  const known = AI_COMPANIES.find(({ id }) => id === company)?.id, program = STUDIO_LOCAL_PROVIDERS.find(id => id === company);
  // Looked up without asking a password program: only the AI that is chosen needs its key.
  const hasKey = (id: AiCompanyId): boolean => placedKey(ask.workspace, id, name => { const ref = credentialRef(name), here = ask.credentials.describe?.(ref); return here === undefined ? ask.credentials.resolve(ref) : here.configured ? "saved" : null; }) !== null;
  if (company !== undefined && address === undefined) {
    if (known !== undefined) { if (hasKey(known)) return ofCompany(known, ask); sayClosed(); return TYPE_IT; }
    if (program === undefined) return TYPE_IT;
    const [found] = await askedHere(ask.workspace, [program]);
    if (found?.models.length) return ask.pick(`Which AI of ${found.name}?`, modelRows(found));
    if (found?.problem && !found.silent) ask.log(found.problem);
    else {
      const place = placeOf(ask.workspace, program);
      ask.log(`${aiName(program)} does not answer${place === null ? "" : ` at ${place.baseUrl}`}. Start it, or use amc models address ${program} <address>.`);
    }
    return TYPE_IT;
  }
  const refused = await ask.refused([...STUDIO_LOCAL_PROVIDERS, ...AI_COMPANIES.map(({ id }) => id)]);
  const local = STUDIO_LOCAL_PROVIDERS.filter(id => !refused.has(id) && (company === undefined || id === program));
  if (address !== undefined) {
    const written = asAddress(address);
    if (local.length === 0 || !URL.canParse(written) || !isLoopbackHttp(new URL(written))) return TYPE_IT; // a server elsewhere needs a key, so AMC does not ask it for a list
    const found = await aisAt(ask, address, local);
    if (found !== null) return ask.pick(`Which AI of ${found.name}?`, modelRows(found));
    if (company !== undefined) return TYPE_IT;
    ask.log("Does it run already? Then name the AI too, for example: --ai lmstudio/<model>");
    return null;
  }
  const allowed = AI_COMPANIES.filter(({ id }) => !refused.has(id)), last = lastAi(ask, refused) ?? lastElsewhere(ask, local);
  const [there, usual] = await Promise.all([lastPlace(ask, last, local), aisHere(ask.workspace, local)]), here = [...there ?? [], ...usual];
  // An address out of a record counts by itself only when this person used it on this computer. One of another folder is always asked.
  const mine = last !== null && last.folder === undefined && (last.at === undefined || addressesOf(terminalPerson(ask.workspace)).some(({ provider, baseUrl }) => provider === last.ai.provider && baseUrl === last.at));
  if (!asks && mine && here.some(({ provider, baseUrl, models }) => provider === last.ai.provider && baseUrl === last.at && models.some(({ id }) => id === last.ai.model))) return last.at === undefined ? last.ai : { ...last.ai, baseUrl: last.at };
  if (!asks && mine && last.at === undefined && allowed.some(({ id }) => id === last.ai.provider && hasKey(id))) return last.ai;
  sayClosed();
  const quiet = there === null || (last?.at === undefined ? usual : there).some(({ provider }) => provider === last?.ai.provider) ? undefined : local.find(id => id === last?.ai.provider);
  const own = quiet === undefined ? null : placeOf(ask.workspace, quiet), at = last?.at ?? (own?.own === true ? own.baseUrl : undefined);
  if (last !== null && quiet !== undefined) ask.log(`${escapeTerminalControls(last.ai.model)} answered in your last chat${last.folder === undefined ? " here" : last.folder === "" ? "" : ` in the folder ${last.folder}`}, but not now. Start ${aiName(quiet)}${at === undefined ? "" : ` at ${hostOf({ baseUrl: at })}`} and try again, or choose another AI.`);
  else if (here.length === 0) ask.log("AMC finds no AI on this computer now. Ollama and LM Studio are free programs that run one here.");
  for (;;) {
    const keyed = allowed.filter(({ id }) => hasKey(id)), keyless = allowed.filter(({ id }) => !hasKey(id)).map(({ id }) => id);
    const direct = here.filter(({ models }) => models.length <= PER_PROGRAM).flatMap(modelRows);
    type Step = () => Promise<ChosenAi | typeof TYPE_IT | null>;
    const step = await ask.pick<Step>("Which AI should answer?", [
      ...direct.map(({ name, value }) => ({ name, value: async () => value })),
      ...here.filter(({ models }) => models.length > PER_PROGRAM).map(found => ({ name: `${found.name}, ${found.models.length} AIs on this computer`, value: async () => ask.pick(`Which AI of ${found.name}?`, modelRows(found)) })),
      ...keyed.map(({ id, ...company }) => ({ name: `${named(company)} · your key is here, you pay by use`, value: async () => ofCompany(id, ask) })),
      ...(keyless.length === 0 ? [] : [{ name: "Paste the key of an AI company", value: async () => newKey(ask, keyless) }]),
      ...(local.length === 0 ? [] : [{ name: "Type the address of an AI on this computer", value: async () => fromAddress(ask, local) }]),
      { name: "Look around first, with made-up answers", value: async () => ({ provider: "stub" }) },
      { name: "Type the name of a company and its AI", value: async () => TYPE_IT }
    ]);
    if (step === null) return null;
    const chosen = await step();
    if (chosen !== null) return chosen;
  }
}

/** A list with the arrow keys; more than 12 rows get shorter while the person types. Without moving signs it has numbers. */
export function rowPicker(io: { readonly plain: boolean; readonly log: (line: string) => void; readonly ask: (message: string) => Promise<string | null> }): StarterAsk["pick"] {
  return async <T>(message: string, rows: readonly Row<T>[]): Promise<T | null> => {
    const names = rows.map(({ name }) => escapeTerminalControls(name));
    if (io.plain) {
      names.forEach((name, at) => { io.log(`${at + 1}. ${name}`); });
      for (;;) {
        const taken = (await io.ask(`${message} Type a number (Enter leaves): `))?.trim();
        if (!taken) return null;
        const row = /^[1-9][0-9]*$/.test(taken) ? rows[Number(taken) - 1] : undefined;
        if (row !== undefined) return row.value;
        io.log("This number is not in the list.");
      }
    }
    const choices = names.map((name, value) => ({ name, value }));
    try {
      const { taken } = rows.length > 12
        ? await inquirer.prompt<{ taken: number }>([{ type: "search", name: "taken", message: `${message} Type a part of the name:`, pageSize: 12, source: (term?: string) => choices.filter(({ name }) => name.toLowerCase().includes((term ?? "").toLowerCase().trim())) }])
        : await inquirer.prompt<{ taken: number }>([{ type: "select", name: "taken", message, choices, pageSize: 12, loop: false }]);
      return rows[taken]?.value ?? null;
    } catch { return null; } // Ctrl+C
  };
}
