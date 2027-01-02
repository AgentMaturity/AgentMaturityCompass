/**
 * Who reaches the page of this AMC from another computer in the same network, and on which port: the signed file
 * .amc/studio/lan.yaml (docs/PAIRING.md), as an owner sees and changes it on the page. It counts from the next start.
 */
import { existsSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { ownHand, signOwnerFile, type OwnerFileChange } from "../net/ownerFile.js";
import { SettingsError } from "../settings/settingsStore.js";
import { LOOPBACK_CIDRS } from "../studio/clientAddress.js";
import { DEFAULT_API_PORT, resolveListenPolicy, weakCidrs } from "../studio/listenPolicy.js";
import { assertPortFree } from "../studio/studioLifecycle.js";
import { readStudioState } from "../studio/studioState.js";
import { sha256Hex } from "../utils/hash.js";
import { LAN_MODE_FILE, lanModePath, loadLanMode, verifyLanModeSignature, type LanModeConfig } from "./lanMode.js";
import { ownNetworks, type OwnNetwork } from "./ownNetworks.js";

export interface OtherDevices {
  readonly networks: OwnNetwork[];
  /** The networks that an owner let in, also one in which this computer is not now. */
  readonly chosen: string[];
  readonly on: boolean;
  readonly port: number;
  readonly seen: string | null;
  readonly problem: string | null;
  /** What the running AMC does. Its port can be another one than the saved one. */
  readonly now: { readonly on: boolean; readonly pairing: boolean; readonly port: number };
  /** What is saved counts from the next start. */
  readonly waits: boolean;
  /** Names in the shell that count instead of what is saved here. */
  readonly shell: string[];
  /** The AMC app. It opens for its own computer only. */
  readonly app: boolean;
}

const inApp = (): boolean => process.env.AMC_STUDIO_DESKTOP === "1";
const named = (name: string): boolean => Boolean(process.env[name]?.trim());

function signedAt(sigPath: string): number {
  try { return Number((JSON.parse(readFileSync(sigPath, "utf8")) as { signedTs?: unknown }).signedTs) || 0; } catch { return 0; }
}

export function otherDevices(workspace: string): OtherDevices {
  const file = lanModePath(workspace), exists = existsSync(file), { valid, sigPath } = verifyLanModeSignature(workspace);
  const lan = loadLanMode(workspace), state = readStudioState(workspace), running = state?.pid === process.pid ? state : null;
  const on = lan.enabled && valid, port = running?.apiPort ?? DEFAULT_API_PORT;
  const next = resolveListenPolicy({ env: process.env, hostMode: false, lan: { ...lan, valid } });
  return { networks: ownNetworks(), chosen: on ? lan.allowedCIDRs.filter((cidr) => !LOOPBACK_CIDRS.includes(cidr)) : [], on,
    port: next.apiPortConfigured ? next.apiPort : port, seen: exists ? sha256Hex(readFileSync(file)) : null,
    problem: valid ? null : `The signature of ${LAN_MODE_FILE} does not fit, so AMC opens for this computer only. Save it again.`,
    now: { on: running?.lanEnabled === true, pairing: running?.pairingRequired === true, port },
    waits: exists && running !== null && signedAt(sigPath) > running.startedTs,
    shell: ["AMC_BIND", "AMC_STUDIO_PORT", "AMC_ALLOWED_CIDRS"].filter(named), app: inApp() };
}

export interface DevicesChange {
  readonly workspace: string;
  readonly owner: OwnerFileChange["owner"];
  readonly checkOwner: () => void;
  /** The networks to let in. None: this computer only. */
  readonly networks: readonly string[];
  readonly port: number;
  readonly seen: string | null;
}

const refused = (message: string): SettingsError => new SettingsError("VALUE_REFUSED", 400, message);

/** Throws the sentence that says what is wrong. Nothing was changed then. */
export async function checkDevices({ workspace, networks, port, seen }: Pick<DevicesChange, "workspace" | "networks" | "port" | "seen">): Promise<void> {
  ownHand(workspace, "who may open it");
  const saved = otherDevices(workspace);
  if (saved.app && networks.length > 0) throw refused("The AMC app opens for this computer only. Quit it, type amc in a terminal in this folder, and let the network in from that page.");
  if (networks.length > 0 && weakCidrs(networks)) throw refused("Choose one network. AMC does not open to everybody.");
  const offered = [...saved.networks.map(({ cidr }) => cidr), ...saved.chosen];
  if (networks.some((cidr) => !offered.includes(cidr))) throw refused("Choose one of the networks that this computer is in now. Open the page again to see them.");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw refused("Choose a number from 1024 to 65535.");
  if (saved.seen !== seen) throw new SettingsError("SETTINGS_CHANGED", 409, "Somebody changed this while you read it. Look at it again.");
  if (port === saved.now.port) return;
  // A program can hold the port for this computer only, or for all networks, and the system lets AMC share neither.
  for (const host of ["127.0.0.1", "0.0.0.0"]) {
    try { await assertPortFree(host, port, "this page"); }
    catch { throw new SettingsError("PORT_IN_USE", 409, `Port ${port} is in use by another program. Choose another number.`); }
  }
}

/** Signs who may open this AMC. A signed row says who decided, which networks, which port, and whether it is on. */
export async function saveDevices({ workspace, owner, checkOwner, networks, port, seen }: DevicesChange): Promise<void> {
  await checkDevices({ workspace, networks, port, seen });
  const on = networks.length > 0;
  const config: LanModeConfig = { enabled: on, bind: on ? "0.0.0.0" : "127.0.0.1", port, allowedCIDRs: on ? [...networks] : ["127.0.0.1/32"], requirePairing: on };
  await signOwnerFile({ workspace, owner, checkOwner, file: LAN_MODE_FILE, bytes: Buffer.from(YAML.stringify(config)), previousDigest: seen,
    severity: on ? "HIGH" : "MEDIUM", payload: { on, networks: [...networks], port } });
}
