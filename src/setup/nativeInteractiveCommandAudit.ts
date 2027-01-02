import { randomUUID } from "node:crypto";
import { appendHumanActionEventAsync } from "../auth/humanLog.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";

const MUTATING_COMMANDS = new Set(CHAT_COMMANDS.filter(command => command.changes).map(command => command.name));

/** A record that is not there or cannot be checked, in one plain sentence. Every other reason stays as it is. */
function inPlainWords(error: unknown): unknown {
  if (!(error instanceof SessionHistoryRefused)) return error;
  return new Error(error.code === "MISSING" ? "AMC does not find the record of this chat, and this command needs it. Nothing was changed. /new starts a new chat."
    : error.code === "CHANGED" ? "Something was recorded while AMC read. Try this command again."
      : "AMC could not check the record of this folder, so this command does nothing. To see why, type /exit and then: amc session check", { cause: error });
}

/** Operational command history only; never appends to the selected native session. */
export async function runNativeInteractiveCommand<T>(input: {
  workspace: string; command: string; sessionId: string | null;
}, handler: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => { try { return await handler(); } catch (error) { throw inPlainWords(error); } };
  const { workspace, command, sessionId } = input;
  if (!CHAT_COMMANDS.some(item => item.name === command)) {
    throw new Error("Expected a canonical native chat command; no handler was dispatched.");
  }
  if (!MUTATING_COMMANDS.has(command)) return run();
  const invocationId = `nativecmd_${randomUUID()}`;
  const publish = (phase: "started" | "settled" | "refused") => appendHumanActionEventAsync({
    workspace, type: "NATIVE_COMMAND", payload: {
      auditType: "NATIVE_COMMAND", invocationId, command, sessionId, phase,
      // Settled describes the handler boundary, including a cancelled prompt.
      // Model task success and evidence verification require their own results.
      completionBoundary: "handler-return-only"
    }
  });
  await publish("started");
  let result: T;
  try { result = await run(); }
  catch (error) {
    try { await publish("refused"); }
    catch (auditError) {
      throw new AggregateError([error, auditError], "The native command handler and its refusal audit failed; inspect recorded command history before retrying.");
    }
    throw error;
  }
  await publish("settled");
  return result;
}
