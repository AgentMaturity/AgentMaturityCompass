/**
 * AMC's personal settings (docs/SETTINGS.md): always the signed-in person's own. The person comes from the sign-in and
 * never from the request. Nothing here writes a file of the workspace: rules for agents have their own routes and roles.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { forgetSet, keepSet } from "../settings/profiles.js";
import { changeSettings, resetSettings, SettingsError } from "../settings/settingsStore.js";
import { readAnySettings } from "../settings/otherPrograms.js";
import { MOST_FILE_CHARACTERS, settingsFile } from "../settings/transfer.js";
import { settingIdShape, storedValue } from "../settings/settingTypes.js";
import type { ChatAi } from "../settings/chatSettings.js";
import { chatView, NOBODY, settingsView } from "../settings/settingsView.js";
import { directChatPerson } from "../studio/chatDraft.js";
import { nameFromGit } from "../toolhub/personCommit.js";
import { personMonth } from "../studio/personMonth.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess, bodyJsonSchema, isRequestBodyError } from "./apiHelpers.js";
import { agentIdSchema, type NativeTaskApiContext } from "./nativeTasksRouter.js";

const PREFIX = "/api/v1/settings";
const changes = z.strictObject({ values: z.record(settingIdShape, storedValue.nullable()).refine(values => Object.keys(values).length > 0) });
const named = z.strictObject({ name: z.string().max(200) });
const words = z.strictObject({ text: z.string().max(MOST_FILE_CHARACTERS) });
const yes = z.strictObject({ confirmed: z.literal(true) });
const oneAi = z.strictObject({ provider: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), model: z.string().min(1).max(200).optional(), tools: z.enum(["none", "workspace", "web"]), agentId: agentIdSchema.optional() });
const notUnderstood = (): SettingsError => new SettingsError("INPUT_INVALID", 400, "AMC did not understand this request. Nothing changed. Open the page again.");

export async function handleSettingsRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { readonly nativeTasks?: NativeTaskApiContext; readonly revalidateAuthority?: () => boolean; readonly workspace: string }
): Promise<boolean> {
  if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) return false;
  res.setHeader("cache-control", "no-store");
  if (!context.nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  // The browser of this computer has no account yet, so its choices stay in that browser.
  const person = context.nativeTasks.admissionActor.thisComputer ? null : browserPerson(context.nativeTasks.principalId);

  const { service } = context.nativeTasks, chatAi = (ai: ChatAi, agentId?: string): ChatAi => service?.chatAi?.(ai, agentId) ?? ai;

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
    apiSuccess(res, settingsView(person));
  };

  try {
    if (pathname === PREFIX && method === "GET") { nothingAsked(); apiSuccess(res, settingsView(person)); }
    else if (pathname === `${PREFIX}/chat` && method === "GET") {
      const ai = oneAi.safeParse(asked);
      if (!ai.success || query.length !== Object.keys(asked).length) throw notUnderstood();
      const { provider, model = null, tools, agentId } = ai.data;
      apiSuccess(res, chatView(person, chatAi({ provider, model, tools }, agentId), context.workspace));
    }
    else if (pathname === `${PREFIX}/month` && method === "GET") {
      nothingAsked();
      apiSuccess(res, { month: person === null ? null : personMonth(context.workspace, person) });
    }
    else if (pathname === `${PREFIX}/commit-name` && method === "POST") {
      nothingAsked();
      if (person === null) throw new SettingsError("NO_PERSON", 403, NOBODY);
      // Git's settings belong to whoever runs this computer, so nobody from another one gets them.
      if (!directChatPerson(req, context.nativeTasks)) throw new SettingsError("NOT_HERE", 403, "AMC reads your Git settings only for a person at the computer where it runs. Write your name into the field instead.");
      await bodyJsonSchema(req, z.strictObject({}));
      const found = await nameFromGit(context.workspace);
      if (found === null) throw new SettingsError("NO_NAME", 409, "Git has no name and address of yours on this computer. Write them into the field instead.");
      if (context.revalidateAuthority?.() === false) return true;
      changeSettings(person, { "code.chat-name": `${found.name} <${found.address}>` });
      apiSuccess(res, settingsView(person));
    }
    else if (pathname === PREFIX && method === "PATCH") await change(changes, (own, input) => changeSettings(own, input.values));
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
