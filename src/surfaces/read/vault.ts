/** Vault: the key store of this folder, for how many AI companies a key is saved, and which files stay closed. Never a key, a name of a file or a word. */
import { companyOf, connectedAis } from "../../leaves/leaves.js";
import { closedNames } from "../../rules/closedNames.js";
import { settingsOf } from "../../settings/settingsStore.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { vaultStatus } from "../../vault/vault.js";
import { many, type Answer, type Look } from "./look.js";

export async function readVault({ workspace, sees, person }: Look): Promise<Answer> {
  const { exists, unlocked } = vaultStatus(workspace), ais = await connectedAis(workspace, null), list = loadVerifiedToolsConfigSnapshot(workspace);
  const closed = list.signatureValid && list.config !== null ? closedNames(list.config) : null, names = closed === null ? 0 : closed.usual.length + closed.own.length + closed.byHand.length;
  const connect = { label: "Connect an AI", page: "./connect" }, companies = [...new Set((ais ?? []).map(companyOf))];
  const settings = person === undefined || person === null ? null : settingsOf(person, { workspace });
  const facts = [{ label: "Key store", value: !exists ? "Not made yet" : unlocked ? "Open, so AMC can sign" : "Closed" },
    { label: "Saved AI keys", value: ais === null ? "AMC cannot read them now" : ais.length === 0 ? "None" : sees === "all" ? `${companies.length} (${companies.join(", ")})` : `${companies.length}` },
    { label: "Closed files", value: closed === null ? "An AI opens no files here" : `${many(names, "name")}${closed.commands === "closed" ? ", also for commands" : ""}` },
    ...(settings === null || settings.problem !== null ? [] : [{ label: "Words an AI does not see", value: `${settings.get("code.hidden-words").length}` }])];
  if (!exists) return { state: "empty", brief: "No key store yet", says: "This folder has no key store yet. AMC needs one to sign what an agent did.", facts, steps: [{ label: "Set up this folder", command: "init" }], at: null };
  const says = unlocked ? "The key store is open, and what AMC records is signed." : "The key store is closed. AMC opens it with your password when it has to sign.";
  return { state: "good", brief: ais === null || ais.length === 0 ? "No AI key saved" : many(companies.length, "AI key"), says: `${says} Nobody sees a key here, and no AI does.`, facts,
    steps: [...(unlocked ? [] : [{ label: "Open the key store", command: "vault unlock" }]), ...(ais?.length === 0 ? [connect] : []), { label: "See what leaves this computer", page: "./leaves", command: "leaves" }], at: null };
}
