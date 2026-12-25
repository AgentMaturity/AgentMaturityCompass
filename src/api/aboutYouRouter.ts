/**
 * What a person told AMC about themselves (docs/ABOUT_YOU.md). Always the signed-in person's own file: the person comes
 * from the sign-in and never from the request, and no role opens the file of somebody else. The person at this computer who
 * has no account of their own reads and changes the file of the terminal, and only in a browser on this computer.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { changeAlways } from "../you/alwaysText.js";
import { aiReport, recordTaken } from "../llm/aiReport.js";
import { changeChoices } from "../you/aboutYouChoices.js";
import { isKnownAi } from "../you/aboutYouCompanies.js";
import { addLines, changeLine, forgetLine } from "../you/aboutYouLines.js";
import { aboutYouAllowed, assertAboutYouAllowed, NOBODY, pagePerson } from "../you/aboutYouPerson.js";
import { answerAsk, assertPress, countPress, type Ask } from "../you/aboutYouSignals.js";
import { ABOUT_YOU_KINDS, ABOUT_YOU_LIMITS, AboutYouError, changeAboutYou, choiceSchema, menuSchema, providerId, readAboutYou, removeAboutYou, WORK_KINDS, type AboutYou } from "../you/aboutYouStore.js";
import { firstNumberOf, ownChat, recentUses, usedAboutYou } from "../you/aboutYouUsed.js";
import { aboutYouView } from "../you/aboutYouView.js";
import { changeWay } from "../you/ownWay.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { rememberedSentence, rememberWords } from "../you/remember.js";
import { directChatSession } from "../studio/chatDraft.js";
import { ACCOUNT_NEEDED } from "../studio/nativeAdmission.js";
import { apiError, apiSuccess, bodyJsonSchema, isRequestBodyError, pathParam } from "./apiHelpers.js";
import type { NativeTaskApiContext } from "./nativeTasksRouter.js";

const something = (value: object): boolean => Object.keys(value).length > 0;
const newLine = z.strictObject({ kind: z.enum(ABOUT_YOU_KINDS), text: z.string() });
/** Without a kind it comes from a chat: "Remember that ...". */
const fromChat = z.strictObject({ text: z.string() });
const newLines = z.strictObject({ lines: z.array(newLine).min(1).max(ABOUT_YOU_LIMITS.lines), from: z.enum(["you", "brought"]).default("you"), assistant: providerId.optional() })
  .refine(({ from, assistant }) => from === "brought" || assistant === undefined);
const lineChange = z.strictObject({ text: z.string().optional(), on: z.boolean().optional(), stillTrue: z.literal(true).optional() }).refine(something);
const always = z.strictObject({ text: z.string().optional(), on: z.boolean().optional() }).refine(something);
const way = z.strictObject({ name: z.string().default(""), text: z.string() });
const knownAi = z.string().refine(isKnownAi);
const aiChoice = choiceSchema.extend({ provider: knownAi });
const choices = z.strictObject({
  on: z.boolean().optional(),
  notice: z.boolean().optional(),
  // The list a page had read can hold an AI that this AMC does not know.
  hiddenFrom: z.strictObject({ was: z.array(providerId).max(40), is: z.array(knownAi).max(40) }).optional(),
  order: z.strictObject({ was: z.array(menuSchema).max(40), is: z.array(menuSchema.extend({ provider: knownAi })).max(40) }).optional(),
  work: z.partialRecord(z.enum(WORK_KINDS), aiChoice.nullable()).optional()
}).refine(something);
const press = z.strictObject({ signal: z.string().max(100), chat: z.string().max(200) });
const reply = z.union([z.strictObject({ answer: z.literal("yes"), text: z.string().optional() }), z.strictObject({ answer: z.literal("no") })]);
const twoAnswers = z.strictObject({ took: z.string().max(200), left: z.string().max(200) });
const nothing = z.strictObject({});
const yes = z.strictObject({ confirmed: z.literal(true) });

const notUnderstood = (): AboutYouError => new AboutYouError("INPUT_INVALID", 400, "AMC did not understand this request, so nothing changed. Open the page again.");

/** The one value an address may carry: the chat somebody asks about. */
function chatOf(req: IncomingMessage): string | null {
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams;
  if ([...query.keys()].some(key => key !== "chat") || query.getAll("chat").length > 1) throw notUnderstood();
  return query.get("chat");
}

/** One press of a button under an answer. Quiet where AMC keeps nothing new: paused, not allowed, damaged, or nobody signed in. */
function pressed(workspace: string, person: string | null, principalId: string, input: z.infer<typeof press>): Ask | null {
  if (person === null) return null;
  const chat = ownChat(workspace, principalId, input.chat);
  const one = { signal: input.signal, chat: firstNumberOf(workspace, chat), provider: chat.provider, model: chat.model };
  assertPress(one);
  if (!aboutYouAllowed(workspace).allowed || readAboutYou(person) === "damaged") return null;
  let ask: Ask | null = null;
  changeAboutYou(person, value => { const counted = countPress(value, one); ask = counted.ask; return counted.value; });
  return ask;
}

export async function handleAboutYouRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { readonly workspace: string; readonly nativeTasks?: NativeTaskApiContext; readonly revalidateAuthority?: () => boolean }
): Promise<boolean> {
  const prefix = "/api/v1/about-you";
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
  res.setHeader("cache-control", "no-store");
  const { workspace, nativeTasks } = context;
  if (!nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  const noPassword = nativeTasks.admissionActor?.thisComputer === true, person = pagePerson(workspace, nativeTasks.principalId, noPassword);
  if (noPassword && person === null) { apiError(res, 403, ACCOUNT_NEEDED.error, ACCOUNT_NEEDED.code); return true; }
  if (person === THIS_COMPUTER && !directChatSession(req, nativeTasks)) {
    apiError(res, 403, "AMC shows what it knows about you only in a browser on the computer where it runs.", "NOT_HERE");
    return true;
  }

  /** The words of a write, or null when the sign-in ended while they were on their way: then the check has answered. */
  const words = async <T>(schema: z.ZodType<T>): Promise<T | null> => {
    const input = await bodyJsonSchema(req, schema);
    return context.revalidateAuthority?.() === false ? null : input;
  };
  const change = async <T>(schema: z.ZodType<T>, apply: (value: AboutYou, input: T) => AboutYou): Promise<void> => {
    if (person === null) throw new AboutYouError("NO_PERSON", 403, NOBODY);
    const input = await words(schema);
    if (input === null) return;
    let before: readonly string[] = [];
    const { lines } = changeAboutYou(person, value => { before = value.lines.map(line => line.id); return apply(value, input); });
    apiSuccess(res, { ...aboutYouView(workspace, person), added: lines.map(line => line.id).filter(id => !before.includes(id)) });
  };

  try {
    const chat = chatOf(req);
    if (pathname === "/api/v1/about-you" && method === "GET") { apiSuccess(res, aboutYouView(workspace, person)); return true; }
    if (pathname === "/api/v1/about-you" && method === "PATCH") { await change(choices, changeChoices); return true; }
    if (pathname === "/api/v1/about-you" && method === "DELETE") {
      if (person === null) throw new AboutYouError("NO_PERSON", 403, NOBODY);
      if (await words(yes) === null) return true;
      removeAboutYou(person);
      apiSuccess(res, { ...aboutYouView(workspace, person), added: [] });
      return true;
    }
    if (pathname === "/api/v1/about-you/always" && method === "PUT") {
      await change(always, (value, input) => {
        // Taking words away and switching them off works everywhere.
        if (input.text?.trim() || input.on === true) assertAboutYouAllowed(workspace);
        return changeAlways(value, input);
      });
      return true;
    }
    if (pathname === "/api/v1/about-you/way" && method === "PUT") {
      await change(way, (value, input) => {
        if (input.text.trim()) assertAboutYouAllowed(workspace);
        return changeWay(value, input);
      });
      return true;
    }
    if (pathname === "/api/v1/about-you/lines" && method === "POST") {
      await change(z.union([newLine, newLines, fromChat]), (value, input) => {
        assertAboutYouAllowed(workspace);
        if (!("lines" in input) && !("kind" in input)) return rememberWords(value, input.text);
        if (!("lines" in input)) return addLines(value, [input], "you");
        return addLines(value, input.lines, input.from, input.assistant === undefined ? {} : { assistant: input.assistant });
      });
      return true;
    }
    const line = pathParam(pathname, "/api/v1/about-you/lines/:id");
    if (line && method === "PATCH") {
      await change(lineChange, (value, input) => {
        if (input.text !== undefined) assertAboutYouAllowed(workspace);
        return changeLine(value, line.id!, input);
      });
      return true;
    }
    if (line && method === "DELETE") { await change(nothing, value => forgetLine(value, line.id!)); return true; }
    if (pathname === "/api/v1/about-you/signals" && method === "POST") {
      const input = await words(press);
      if (input !== null) apiSuccess(res, { ask: pressed(workspace, person, nativeTasks.principalId, input) });
      return true;
    }
    const asked = pathParam(pathname, "/api/v1/about-you/asked/:id");
    if (asked && method === "POST") {
      await change(reply, (value, input) => {
        if (input.answer === "yes") assertAboutYouAllowed(workspace);
        return answerAsk(value, asked.id!, input);
      });
      return true;
    }
    if (pathname === "/api/v1/about-you/used" && method === "GET") {
      apiSuccess(res, chat === null ? { chats: recentUses(workspace, nativeTasks.principalId) }
        : { turns: usedAboutYou(workspace, nativeTasks.principalId, chat) });
      return true;
    }
    if (pathname === "/api/v1/about-you/ais" && method === "GET") {
      if (person === null) throw new AboutYouError("NO_PERSON", 403, NOBODY);
      let report: ReturnType<typeof aiReport>;
      try { report = aiReport(workspace, nativeTasks.principalId); }
      catch { throw new AboutYouError("CHAT_UNREADABLE", 409, "AMC could not check its records, so it gives no numbers."); }
      apiSuccess(res, report);
      return true;
    }
    if (pathname === "/api/v1/about-you/ais" && method === "POST") {
      if (person === null) throw new AboutYouError("NO_PERSON", 403, NOBODY);
      const input = await words(twoAnswers);
      if (input === null) return true;
      recordTaken(workspace, nativeTasks.principalId, nativeTasks.currentAuth?.()?.username ?? null, input);
      apiSuccess(res, { counted: true });
      return true;
    }
    apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) {
    const known = isRequestBodyError(error) ? notUnderstood() : error;
    if (!(known instanceof AboutYouError)) throw error;
    apiError(res, known.statusCode, known.message, known.code);
  }
  return true;
}
