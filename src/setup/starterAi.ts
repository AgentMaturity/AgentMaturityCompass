/**
 * `amc` and `amc chat` without the name of an AI: the AI of the last chat here, else a list of what can answer now. AMC looks only at the programs on this computer by
 * itself. It asks a company for its AIs after the person chose this company, and never a company whose key it lacks.
 */
import inquirer from "inquirer";
import { AI_COMPANIES, type AiCompanyId } from "../llm/aiCompanies.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { placedKey } from "../llm/companyRequest.js";
import { myAis, type MyAis } from "../llm/myAis.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { placeOf } from "../llm/workspaceAis.js";
import { chatStartOf } from "../studio/chatStart.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { listChats } from "./nativeInteractiveNavigation.js";

export interface ChosenAi { readonly provider: string; /** Missing: AMC has no list, so it asks for the name. */ readonly model?: string }
type Local = (typeof STUDIO_LOCAL_PROVIDERS)[number];
type Found = Pick<MyAis, "name" | "models"> & { readonly provider: Local };

interface Row<T> { readonly name: string; readonly value: T }
export interface StarterAsk {
  readonly workspace: string;
  readonly agentId: string;
  readonly credentials: Pick<CredentialsService, "resolve"> & Partial<Pick<CredentialsService, "describe">>;
  readonly log: (line: string) => void;
  /** One of these rows; null when the person leaves the list. */
  readonly pick: <T>(message: string, rows: readonly Row<T>[]) => Promise<T | null>;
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

/** The AIs of the programs that run on this computer. No company is asked and nothing leaves the computer. */
async function aisHere(workspace: string, only: readonly Local[] = STUDIO_LOCAL_PROVIDERS): Promise<readonly Found[]> {
  const none: readonly MyAis[] = [], credentials = { resolve: () => null };
  const all = await Promise.all(only.map(async provider => (await inTime(myAis({ workspace, credentials, only: provider }), none)).map(one => ({ provider, name: one.name, models: one.models }))));
  return all.flat().filter(({ models }) => models.length > 0);
}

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

const modelRows = ({ provider, name, models }: Found): Row<ChosenAi>[] =>
  models.map(({ id, leaves }) => ({ name: `${id} · ${name} · ${whereItRuns(leaves, name)}`, value: { provider, model: id } }));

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

/** The AI of the newest chat here. */
function lastAi({ workspace, agentId }: StarterAsk): { readonly provider: string; readonly model: string } | null {
  try { return listChats(workspace, agentId).find(({ ai }) => ai !== null)?.ai ?? null; } catch { return null; }
}

/** The AI of the last chat answers again without a question while it can; /model and --ai take another. `type`: AMC asks for the names, as somebody wants who knows them. Null: the person leaves. */
export async function chooseAi(ask: StarterAsk, company?: string): Promise<ChosenAi | typeof TYPE_IT | null> {
  const known = AI_COMPANIES.find(({ id }) => id === company)?.id, program = STUDIO_LOCAL_PROVIDERS.find(id => id === company);
  // Looked up without asking a password program: only the AI that is chosen needs its key.
  const hasKey = (id: AiCompanyId): boolean => placedKey(ask.workspace, id, name => { const ref = credentialRef(name), here = ask.credentials.describe?.(ref); return here === undefined ? ask.credentials.resolve(ref) : here.configured ? "saved" : null; }) !== null;
  if (company !== undefined) {
    if (known !== undefined) return hasKey(known) ? ofCompany(known, ask) : TYPE_IT;
    const [found] = program === undefined ? [] : await aisHere(ask.workspace, [program]);
    return found === undefined ? TYPE_IT : ask.pick(`Which AI of ${found.name}?`, modelRows(found));
  }
  const refused = await ask.refused([...STUDIO_LOCAL_PROVIDERS, ...AI_COMPANIES.map(({ id }) => id)]);
  const here = (await aisHere(ask.workspace)).filter(({ provider }) => !refused.has(provider));
  const allowed = AI_COMPANIES.filter(({ id }) => !refused.has(id)), last = lastAi(ask);
  if (last !== null && (here.some(({ provider, models }) => provider === last.provider && models.some(({ id }) => id === last.model)) || allowed.some(({ id }) => id === last.provider && hasKey(id)))) return last;
  if (here.length === 0) ask.log("No AI runs on this computer now. Ollama and LM Studio are free programs that run one here.");
  for (;;) {
    const keyed = allowed.filter(({ id }) => hasKey(id)), keyless = allowed.filter(({ id }) => !hasKey(id)).map(({ id }) => id);
    const direct = here.filter(({ models }) => models.length <= PER_PROGRAM).flatMap(modelRows);
    type Step = () => Promise<ChosenAi | typeof TYPE_IT | null>;
    const step = await ask.pick<Step>("Which AI should answer?", [
      ...direct.map(({ name, value }) => ({ name, value: async () => value })),
      ...here.filter(({ models }) => models.length > PER_PROGRAM).map(found => ({ name: `${found.name}, ${found.models.length} AIs on this computer`, value: async () => ask.pick(`Which AI of ${found.name}?`, modelRows(found)) })),
      ...keyed.map(({ id, ...company }) => ({ name: `${named(company)} · your key is here, you pay by use`, value: async () => ofCompany(id, ask) })),
      ...(keyless.length === 0 ? [] : [{ name: "Paste the key of an AI company", value: async () => newKey(ask, keyless) }]),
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
