/**
 * `amc ask --tell`: a message in the channels that AMC uses already, when the question has ended. The message holds the
 * time, how it ended and the number of the record, never words of the question or the answer.
 */
import { existsSync } from "node:fs";
import { isConnectorChannel } from "../../integrations/connectorAdapters.js";
import { dispatchManualIntegrationEvent } from "../../integrations/integrationDispatcher.js";
import { integrationsConfigPath, loadIntegrationsConfig, verifyIntegrationsConfigSignature } from "../../integrations/integrationStore.js";
import { getMode } from "../../mode/mode.js";
import type { AskResult } from "./askAnswer.js";
import { AskRefusal } from "./askWords.js";

const EVENT = "ANSWER_READY";
const NO_CHANNEL = "AMC has no channel for messages yet. Add one under Connections, Messages.";
const NOT_SIGNED = "The list of channels does not match its signature, so AMC sends no message. An owner looks at it under Connections, Messages.";

/** `--tell` may stand right before the question. A channel has no space in its name, so such words are the question. */
export function tellOrQuestion(tell: string | true | undefined, words: readonly string[]): { readonly tell: string | true | undefined; readonly words: readonly string[] } {
  return typeof tell === "string" && words.length === 0 && /\s/.test(tell) ? { tell: true, words: [tell] } : { tell, words };
}

/** Finds the channels before the question goes out, so that a wrong name costs nothing. Gives back what tells them. */
export function tellReady(folder: string, agentId: string, tell: string | true, say: (line: string) => void): (result: AskResult, quiet?: boolean) => Promise<void> {
  if (!existsSync(integrationsConfigPath(folder))) throw new AskRefusal(NO_CHANNEL);
  if (!verifyIntegrationsConfigSignature(folder).valid) throw new AskRefusal(NOT_SIGNED);
  const { channels: all, routing } = loadIntegrationsConfig(folder).integrations, on = all.filter(one => one.enabled);
  if (on.length === 0) throw new AskRefusal(NO_CHANNEL);
  const names = on.map(one => one.id).join(", ");
  const chosen = on.filter(one => tell === true ? routing[EVENT]?.includes(one.id) : one.id === tell);
  if (chosen.length === 0) {
    throw new AskRefusal(tell === true ? `No channel gets a message when a question has ended. Name one, for example: --tell ${on[0]!.id}. Or switch it on under Connections, Messages.`
      : `AMC has no channel with the name ${tell} that is switched on. It has: ${names}.`);
  }
  // In agent mode the channels of the page stay silent: an owner decides about them.
  const silent = getMode(folder) === "agent" ? isConnectorChannel : () => false, left = chosen.filter(one => silent(one)), told = chosen.filter(one => !silent(one));
  if (left.length > 0) say(`This folder is in agent mode, so no message goes to: ${left.map(one => one.id).join(", ")}.`);
  return async ({ exitCode, record }, quiet = false) => {
    const status = exitCode === 0 || exitCode === 6 ? "ANSWERED" : exitCode === 1 ? "FAILED" : "STOPPED";
    for (const { id } of told) {
      const failed = await dispatchManualIntegrationEvent({ workspace: folder, eventName: EVENT, agentId, summary: "A question to an AI has ended.", details: { eventId: record, status }, forceChannelId: id })
        .then(({ dispatched, queued }) => dispatched.length > 0 ? null : queued.length > 0 ? "AMC tries again while it is running." : "", () => "");
      if (failed !== null) say(`The message to ${id} did not go out. ${failed || "Look under Connections, Messages."}`);
      else if (!quiet) say(`AMC sent a message to ${id}.`);
    }
  };
}
