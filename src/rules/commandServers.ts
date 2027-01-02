/** Whether a command may start a server on this Mac, for example for a test, and which other programs it may use there. */
import { amcPorts } from "../sandbox/localPorts.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { editFence, fenceOf } from "./fenceEdit.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { listNotTrusted } from "./listRefusal.js";
import { byName } from "./ruleWords.js";

const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);
const MAC_ONLY = "AMC can allow this on a Mac only.";
/** With `port`: a program that runs already, for example a database on 5432. */
export interface CommandServerEdit { readonly on: boolean; readonly port?: number | undefined }
export interface CommandServersView { readonly on: boolean; readonly reach: readonly number[]; readonly refusal: string | null }

export function editCommandServers(workspace: string, { on, port }: CommandServerEdit, platform = process.platform): ListEdit {
  if (on && platform !== "darwin") throw no(MAC_ONLY);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65_535)) throw no("A port is a number from 1 to 65535.");
  return editFence(({ localServers }) => {
    if (port === undefined) return { localServers: on ? localServers ?? { reach: [] } : undefined };
    if (localServers === undefined) throw no("First let commands start servers on this computer.");
    if (on && amcPorts(workspace).includes(port)) throw no("AMC keeps its own ports closed for commands.");
    const reach = [...new Set(on ? [...localServers.reach, port] : localServers.reach.filter((one) => one !== port))].sort((a, b) => a - b);
    if (reach.length > 32) throw no("The list holds 32 ports at most.");
    return { localServers: { reach } };
  }, port === undefined ? on ? "Commands may start servers already." : "Commands start no servers here." : on ? "Commands may use this port already." : "This port is not on the list for commands.");
}

export function serversNow(workspace: string): CommandServersView {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || config === null) throw new ListRefusal("RULES_NOT_TRUSTED", listNotTrusted(workspace));
  fenceOf(config);
  return commandServersView(config);
}
export function commandServersView(list: ToolsConfig, platform = process.platform): CommandServersView {
  const servers = byName(list).get("bash")?.nativeSandbox?.localServers;
  return { on: servers !== undefined, reach: servers?.reach ?? [], refusal: platform === "darwin" ? null : MAC_ONLY };
}
