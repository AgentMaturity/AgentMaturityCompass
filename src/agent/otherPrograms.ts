/**
 * Other AI programs on this computer that speak ACP, for the owner of a workspace (docs/HELPERS.md): the list, one more or
 * a changed one, and one less. They stand in the signed file `.amc/hosts.yaml`, which a person can also write by hand
 * (docs/ACP_DELEGATES.md). Starting one is not done here: that is `acp_delegate`, with a yes each time.
 *
 * A look writes nothing. It answers with the entry and the fingerprint of the whole file, the program's own fingerprint
 * included, and only exactly these bytes are signed. The other entries keep the fingerprints they have, so signing one
 * program never accepts a change in another one.
 */
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import YAML from "yaml";
import { delegateRefusal } from "../acp/client/acpDelegateClient.js";
import { delegateLaunch, hostsConfigPath, loadVerifiedHosts, parseHosts, pinLabel, publishHosts, type HostsDelegate } from "../acp/client/hostsConfig.js";
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { McpExecutableRefused, reviewMcpExecutable, type McpExecutablePin } from "../mcp/mcpExecutablePin.js";
import { assertOwnerMode } from "../mode/mode.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const TOOL = "acp_delegate", MINUTE = 60_000, MOST = 32;

/** What a person types about a program. `replaces`: it is one of the list that changes. */
export interface ProgramWords { readonly name: string; readonly place: string; readonly words: readonly string[]; readonly minutes: number; readonly folder: string | null; readonly replaces: boolean }
export interface OtherProgram extends Omit<ProgramWords, "replaces"> {
  /** Why it does not start, or null. */
  readonly problem: string | null;
}
/** One change, ready to be signed. `sign` writes; nothing before it does. */
export interface ProgramStep { readonly name: string; readonly fingerprint: string; readonly text: string; readonly place: string; readonly program: string | null; readonly sign: (checkActor: () => void) => Promise<void> }

const refuse = (code: string, message: string, status: 400 | 409 = 400): StepRefusal => new StepRefusal(status, code, message);
const CHANGED = "This program changed since you signed it, so AMC does not start it. If you know why, change the entry and sign it again.";

function capture(workspace: string) {
  const file = hostsConfigPath(workspace), previous = captureOrgPairs([file]), bytes = orgPairBytes(previous, file);
  return { previous, bytes, seen: bytes === null ? "" : sha256Hex(bytes) };
}

function problemOf(delegate: HostsDelegate): string | null {
  const { executablePin: signed } = delegate;
  if (signed === undefined) return "Nobody has looked at this program yet. Change the entry and sign it.";
  try { return canonicalize(reviewMcpExecutable(delegateLaunch(delegate, tmpdir()), signed.kind === "acknowledged-unpinned")) === canonicalize(signed) ? null : CHANGED; }
  catch (error) { return error instanceof McpExecutableRefused && error.detail === "unavailable" ? "AMC found no program here." : CHANGED; }
}

const programOf = (delegate: HostsDelegate): OtherProgram => ({ name: delegate.id, place: delegate.command, words: delegate.args, minutes: delegate.limits.wallClockMs / MINUTE,
  folder: delegate.workingDirectory ?? null, problem: problemOf(delegate) });

export function listOtherPrograms(workspace: string) {
  const { bytes, seen } = capture(workspace), hosts = bytes === null ? null : loadVerifiedHosts(workspace), rules = rulesInForce(workspace);
  const delegates = hosts?.ok ? hosts.config.hosts.delegates : [];
  return { seen, damaged: hosts !== null && !hosts.ok ? hosts.reason : null, programs: delegates.map(programOf),
    // What stops every program here, such as a folder that nobody trusted on this computer.
    stopped: delegates[0] === undefined ? null : delegateRefusal(workspace, { ...delegates[0], executablePin: delegates[0].executablePin ?? { kind: "acknowledged-unpinned", launcher: "indirect launcher" } }),
    // Whether the AI of a chat gets the tool, and what a yes leads to under the rules of this workspace.
    offered: rules.tools?.tools.allowedTools.some(({ name }) => name === TOOL) ?? false, inChat: kindOutcomes(rules, ["DATA_EXPORT"])[0]!.sentence };
}

/** The list as it stands, or a refusal: AMC adds nothing to a file that nobody signed. */
function current(workspace: string, seen: string) {
  const now = capture(workspace);
  if (now.seen !== seen) throw changedMeanwhile("PROGRAMS_CHANGED");
  if (now.bytes === null) return { ...now, delegates: [], document: YAML.parseDocument("hosts:\n  version: 1\n  delegates: []\n") };
  const hosts = loadVerifiedHosts(workspace);
  if (!hosts.ok) throw refuse("PROGRAMS_NOT_SIGNED", "AMC cannot check the list of programs, so it changes nothing in it. Look at .amc/hosts.yaml. When it is right, type amc acp sign-hosts in a terminal.", 409);
  return { ...now, delegates: hosts.config.hosts.delegates, document: YAML.parseDocument(now.bytes.toString("utf8")) };
}

function pinOf(delegate: HostsDelegate): McpExecutablePin {
  try { return reviewMcpExecutable(delegateLaunch(delegate, tmpdir()), false); }
  catch (error) {
    if (error instanceof McpExecutableRefused && error.code === "mcp-executable-unpinned") {
      throw refuse("PROGRAM_STARTS_OTHERS", "AMC cannot check this program, because it is a script or starts other code by itself. Name the program that it starts, with its full place.");
    }
    throw refuse("PROGRAM_NOT_FOUND", "AMC found no program here.");
  }
}

function step(workspace: string, name: string, before: ReturnType<typeof current>, pin: McpExecutablePin | null): ProgramStep {
  const bytes = Buffer.from(before.document.toString(), "utf8"), { delegates } = parseHosts(bytes).hosts, one = delegates.find(({ id }) => id === name);
  return { name, fingerprint: sha256Hex(bytes), text: one === undefined ? "" : YAML.stringify(one), place: pin?.kind === "files" ? pin.executable.path : "", program: pin?.kind === "files" ? pin.executable.sha256 : null,
    sign: async (checkActor) => {
      const beforePublish = (): void => { checkActor(); assertOwnerMode(workspace, "acp sign-hosts"); };
      try {
        beforePublish();
        await publishHosts(workspace, bytes, delegates.map(delegate => ({ id: delegate.id, pin: pinLabel(delegate.executablePin) })), { previous: before.previous, beforePublish });
      } catch (error) {
        if (error instanceof StepRefusal) throw error;
        throw refuse("PROGRAMS_NOT_SAVED", "AMC could not sign the list of programs. Open the page again. If it happens again, type amc doctor in a terminal.", 409);
      }
    } };
}

export function planProgram(workspace: string, { name, place, words, minutes, folder, replaces }: ProgramWords, seen: string): ProgramStep {
  const before = current(workspace, seen), at = before.delegates.findIndex(({ id }) => id === name);
  if (at >= 0 && !replaces) throw refuse("PROGRAM_TAKEN", "There is a program with this name already. Change that one, or take another name.", 409);
  if (at < 0 && replaces) throw changedMeanwhile("PROGRAMS_CHANGED");
  if (at < 0 && before.delegates.length >= MOST) throw refuse("PROGRAMS_FULL", `This list holds ${MOST} programs at most. Remove one first.`, 409);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) throw refuse("PROGRAM_NAME", "Give it a name with small letters, numbers and dashes, for example second-reader.");
  if (!isAbsolute(place)) throw refuse("PROGRAM_PLACE", "Give the full place of the program. It begins with a slash.");
  if (statSync(place, { throwIfNoEntry: false })?.isFile() !== true) throw refuse("PROGRAM_NOT_FOUND", "AMC found no program here.");
  const wanted = { ...(at < 0 ? {} : before.delegates[at]), id: name, command: place, args: [...words], limits: { maxOutputBytes: before.delegates[at]?.limits.maxOutputBytes ?? 65_536, wallClockMs: minutes * MINUTE } };
  const { executablePin: _old, workingDirectory: _folder, ...entry } = wanted as typeof wanted & Partial<HostsDelegate>;
  let delegate: HostsDelegate;
  try { delegate = parseHosts(Buffer.from(YAML.stringify({ hosts: { version: 1, delegates: [{ ...entry, ...(folder === null ? {} : { workingDirectory: folder }) }] } }))).hosts.delegates[0]!; }
  catch { throw refuse("PROGRAM_WORDS", "AMC cannot use one of these values. The folder is a place inside this workspace, such as notes. The words are at most 64 lines without control signs."); }
  const pin = pinOf(delegate);
  before.document.setIn(["hosts", "delegates", at < 0 ? before.delegates.length : at], before.document.createNode({ ...delegate, executablePin: pin }));
  return step(workspace, name, before, pin);
}

/** The entry goes, the program stays on the computer. */
export function planProgramRemoval(workspace: string, name: string, seen: string): ProgramStep {
  const before = current(workspace, seen), at = before.delegates.findIndex(({ id }) => id === name);
  if (at < 0) throw changedMeanwhile("PROGRAMS_CHANGED");
  before.document.deleteIn(["hosts", "delegates", at]);
  return step(workspace, name, before, null);
}
