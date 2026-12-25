/**
 * AMC's personal settings (docs/SETTINGS.md): always the signed-in person's own. The person comes from the sign-in and
 * never from the request. Nothing here writes a file of the workspace: rules for agents have their own routes and roles.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { assertHoursAllowed, withAccountRule } from "../auth/signInTime.js";
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";
import { learnLocalModel } from "../llm/companyRequest.js";
import { forgetSet, keepSet } from "../settings/profiles.js";
import { changeSettings, resetSettings, SettingsError } from "../settings/settingsStore.js";
import { readAnySettings } from "../settings/otherPrograms.js";
import { MOST_FILE_CHARACTERS, settingsFile } from "../settings/transfer.js";
import { settingIdShape, storedValue } from "../settings/settingTypes.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { chatView, NOBODY, settingsView, type SettingsView } from "../settings/settingsView.js";
import { directChatPerson } from "../studio/chatDraft.js";
import { nameFromGit } from "../toolhub/personCommit.js";
import { personMonth } from "../studio/personMonth.js";
import { browserPerson, pagePerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess, bodyJsonSchema, isRequestBodyError } from "./apiHelpers.js";
import { agentIdSchema, type NativeTaskApiContext } from "./nativeTasksRouter.js";

const PREFIX = "/api/v1/settings";
const changes = z.strictObject({ values: z.record(settingIdShape, storedValue.nullable()).refine(values => Object.keys(values).length > 0) });
const named = z.strictObject({ name: z.string().max(200) });
const words = z.strictObject({ text: z.string().max(MOST_FILE_CHARACTERS) });
const yes = z.strictObject({ confirmed: z.literal(true) });
const oneAi = z.strictObject({ provider: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), model: z.string().min(1).max(200).optional(), tools: z.enum(["none", "workspace", "web"]), agentId: agentIdSchema.optional(), effort: z.enum(["auto", ...EFFORT_LEVELS]).optional(), private: z.literal("true").optional() });
const notUnderstood = (): SettingsError => new SettingsError("INPUT_INVALID", 400, "AMC did not understand this request. Nothing changed. Open the page again.");

export async function handleSettingsRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { readonly workspace: string; readonly nativeTasks?: NativeTaskApiContext; readonly revalidateAuthority?: () => boolean }
): Promise<boolean> {
  if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) return false;
  res.setHeader("cache-control", "no-store");
  if (!context.nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  // The browser of this computer has no account yet, so its choices stay in that browser.
  const { admissionActor: { thisComputer }, principalId } = context.nativeTasks, person = thisComputer ? null : browserPerson(principalId);
  /** Their own way of answering stands in About you, which the person of this computer has too. */
  const writer = pagePerson(context.workspace, principalId, thisComputer);

  const account = person !== null && /^(?:session:)?LOCAL_USER:/.test(context.nativeTasks.principalId);
  const view = (): SettingsView => withAccountRule(context.workspace, account, settingsView(person, {}, writer));
  const { service } = context.nativeTasks, chatAi = (ai: ChatAi): ChatAi => service?.chatAi?.(ai) ?? ai;

  // A question that names something twice, or something that nothing here reads, is a mistake of the program that asks.
  const query = [...new URL(req.url ?? "/", "http://amc.invalid").searchParams], asked = Object.fromEntries(query);
  const nothingAsked = (): void => { if (query.length > 0) throw notUnderstood(); };

  /** Reads the words of a change and applies it, unless the sign-in ended while they were on their way: then the check has answered. */
  const change = async <T>(schema: z.ZodType<T>, apply: (own: string, input: T) => void): Promise<void> => {
    nothingAsked();
    if (person === null) throw new SettingsError("NO_PERSON", 403, NOBODY);
    const input = await bodyJsonSchema(req, schema);
    if (context.revalidateAuthority?.() === false) return;
    apply(person, input);
    apiSuccess(res, view());
  };

  try {
    if (pathname === PREFIX && method === "GET") { nothingAsked(); apiSuccess(res, view()); }
    else if (pathname === `${PREFIX}/chat` && method === "GET") {
      const ai = oneAi.safeParse(asked);
      if (!ai.success || query.length !== Object.keys(asked).length) throw notUnderstood();
      const { provider, model = null, tools, agentId, effort, private: secret } = ai.data;
      // Only a person who may chat makes AMC ask a program on this computer, and only at its fixed address.
      if (context.nativeTasks.executionAllowed()) await learnLocalModel(context.workspace, provider, model);
      if (context.revalidateAuthority?.() === false) return true;
      apiSuccess(res, chatView(person, chatAi({ provider, model, tools, workspace: context.workspace, agentId, effort, private: secret !== undefined }), context.workspace, writer));
    }
    else if (pathname === `${PREFIX}/month` && method === "GET") {
      nothingAsked();
      apiSuccess(res, { month: person === null ? null : personMonth(context.workspace, person) });
    }
    else if (pathname === `${PREFIX}/commit-name` && (method === "GET" || method === "POST")) {
      nothingAsked();
      if (person === null) throw new SettingsError("NO_PERSON", 403, NOBODY);
      // Git's settings belong to whoever runs this computer, so nobody from another one gets them.
      if (!directChatPerson(req, context.nativeTasks)) throw new SettingsError("NOT_HERE", 403, "AMC reads your Git settings only for a person at the computer where it runs. Write your name into the field instead.");
      const shown = method === "GET" ? undefined : (await bodyJsonSchema(req, z.strictObject({ name: z.string().max(500).optional() }))).name;
      const found = await nameFromGit(context.workspace);
      if (found === null) throw new SettingsError("NO_NAME", 409, "Git has no name and address of yours on this computer. Write them into the field instead.");
      if (context.revalidateAuthority?.() === false) return true;
      const name = `${found.name} <${found.address}>`;
      if (method === "GET") { apiSuccess(res, { name }); return true; }
      if (shown !== undefined && shown !== name) throw new SettingsError("NAME_CHANGED", 409, "Your Git settings changed while you were reading. Open this again.");
      changeSettings(person, { "code.chat-name": name });
      apiSuccess(res, view());
    }
    else if (pathname === PREFIX && method === "PATCH") await change(changes, (own, input) => { if (account) assertHoursAllowed(context.workspace, input.values); changeSettings(own, input.values); });
    else if (pathname === PREFIX && method === "DELETE") await change(yes, own => resetSettings(own));
    else if (pathname === `${PREFIX}/sets` && method === "POST") await change(named, (own, input) => { keepSet(own, input.name); });
    else if (pathname === `${PREFIX}/sets` && method === "DELETE") await change(named, (own, input) => forgetSet(own, input.name));
    else if (pathname === `${PREFIX}/file` && method === "GET") {
      if (person === null) throw new SettingsError("NO_PERSON", 403, NOBODY);
      if (query.length > 1 || query.some(([name, value]) => name !== "aboutMe" || value !== "yes")) throw notUnderstood();
      apiSuccess(res, { text: settingsFile(person, asked.aboutMe === "yes") });
    }
    // Reads the words of a file and changes nothing. The person picks from the answer.
    else if (pathname === `${PREFIX}/file` && method === "POST") {
      nothingAsked();
      if (person === null) throw new SettingsError("NO_PERSON", 403, NOBODY);
      const input = await bodyJsonSchema(req, words);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, readAnySettings(input.text));
    }
    else apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) {
    const known = isRequestBodyError(error) ? notUnderstood() : error;
    if (!(known instanceof SettingsError)) throw error;
    apiError(res, known.statusCode, known.message, known.code);
  }
  return true;
}
