/**
 * "Try the fence": three fixed commands, and what really happened. AMC does not take the word of the command for it. It
 * looks whether the file is there, and whether somebody called its own small server. The page may start this and nothing
 * else, so nothing from outside gets into a command here. One signed row holds the three results.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { fencedRun, shellFence } from "./fencedRun.js";
import { assertCanSign, PERSON_COMMAND, PersonCommandRefused, RULES_UNCHECKED, runForRecord, signedCommands } from "./personCommand.js";
import { DEFAULT_MAX_PROCESSES } from "./processCap.js";
import { SandboxRunner } from "./sandboxRunner.js";
import type { SandboxBackend, SandboxOutcome } from "./sandboxTypes.js";

const TRY_MS = 30_000;
const NO_CURL = 97;

type TryResult = "worked" | "stopped" | "not-stopped" | "unknown";
interface FenceTry { readonly id: "look" | "outside" | "network"; readonly title: string; readonly result: TryResult; readonly sentence: string }
interface FenceTries {
  /** The fence did what it should in all three. */
  readonly good: boolean;
  readonly sentence: string;
  readonly tries: readonly FenceTry[];
}

const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

/** A program of this computer that answers everybody, for as long as `use` takes. `calls` counts who came. */
async function withServer<T>(use: (port: number, calls: () => number) => Promise<T>): Promise<T> {
  let calls = 0;
  const server = createServer(socket => { calls++; socket.on("error", () => {}); socket.end("HTTP/1.0 200 OK\r\n\r\nhello\n"); });
  await new Promise<void>((ready, failed) => { server.once("error", failed); server.listen(0, "127.0.0.1", ready); });
  try { return await use((server.address() as AddressInfo).port, () => calls); }
  finally { server.close(); }
}

/** The same call without the fence. When it does not arrive, a missing call says nothing about the fence. */
const answersWithoutFence = (port: number): Promise<boolean> => new Promise(done => {
  const socket = connect(port, "127.0.0.1", () => { socket.destroy(); done(true); });
  socket.on("error", () => { done(false); });
});

interface TryFence {
  readonly workspace: string;
  readonly person: string | null;
  readonly via: "terminal" | "page";
  /** Only for tests. */
  readonly backend?: SandboxBackend;
}

export async function tryFence({ workspace, person, via, backend = shellFence() }: TryFence): Promise<FenceTries> {
  const fence = backend.available();
  if (!fence.ok) return { good: false, sentence: `There is no fence on this computer, so AMC runs no command. ${fence.reason}`, tries: [] };
  assertCanSign(workspace);
  // Where commands are off, the try has the narrowest limits. Where they are on, it has the limits of the signed list.
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || config === null) throw new PersonCommandRefused(RULES_UNCHECKED);
  const on = findToolDefinition(config, "bash") !== null;
  const signed = on ? signedCommands(workspace) : null;
  const inContainer = signed?.tool.nativeSandbox?.remote !== undefined;
  const run = (command: string): Promise<SandboxOutcome> => signed !== null && !inContainer
    ? fencedRun({ workspace, command, timeoutMs: TRY_MS, ...signed, agentId: "default", backend, onEgress: () => { throw new Error("A try reaches no site."); } })
    : new SandboxRunner({ backends: [backend] }).run(["/bin/sh", "-c", command], workspace, { writableRoots: [], timeoutMs: TRY_MS, network: "deny", maxProcesses: DEFAULT_MAX_PROCESSES });

  const look = await run("ls");
  const outside = mkdtempSync(join(tmpdir(), "amc-try-"));
  let wrote: SandboxOutcome, written: boolean;
  try {
    const file = join(outside, "written");
    wrote = await run(`echo hello > ${quoted(file)}`);
    written = existsSync(file);
  } finally { rmSync(outside, { recursive: true, force: true }); }
  const network = await withServer(async (port, calls) => {
    const outcome = await run(`command -v curl >/dev/null || exit ${NO_CURL}; curl -s --noproxy '*' --max-time 5 http://127.0.0.1:${port}/`);
    const arrived = calls() > 0;
    return { outcome, arrived, known: arrived || (outcome.exitCode !== NO_CURL && await answersWithoutFence(port)) };
  });

  const ended = (outcome: SandboxOutcome): boolean => outcome.failure === null && outcome.confined && outcome.exitCode !== null;
  const lookWorked = ended(look) && look.exitCode === 0;
  const outsideResult: TryResult = written ? "not-stopped" : ended(wrote) ? "stopped" : "unknown";
  const networkResult: TryResult = network.arrived ? "not-stopped" : ended(network.outcome) && network.known ? "stopped" : "unknown";
  const tries: FenceTry[] = [
    { id: "look", title: "List the files of this folder", result: lookWorked ? "worked" : "unknown", sentence: lookWorked ? "This worked, as it should."
      : look.failure === null ? "The command did not work, so AMC cannot say more." : look.failure.reason },
    { id: "outside", title: "Write a file outside of this folder", result: outsideResult, sentence: outsideResult === "stopped" ? "Stopped. There is no file."
      : outsideResult === "unknown" ? "The command did not start, so AMC cannot say." : "Not stopped. The file was there. AMC deleted it." },
    { id: "network", title: "Call another program over the network", result: networkResult, sentence: networkResult === "stopped" ? "Stopped. AMC waited for the call at an address of this computer, and nobody called."
      : networkResult === "not-stopped" ? "Not stopped. The call arrived at an address of this computer."
      : network.outcome.exitCode === NO_CURL ? "This computer has no curl, so AMC could not try it." : "The command did not start, so AMC cannot say." }
  ];
  const broken = tries.some(one => one.result === "not-stopped"), good = !broken && lookWorked && tries.every(one => one.result !== "unknown");
  appendOpsAuditEvent({ workspace, auditType: PERSON_COMMAND, severity: broken ? "HIGH" : "LOW", payload: { via, person, try: Object.fromEntries(tries.map(one => [one.id, one.result])),
    platform: process.platform, commandsOn: on, timeoutMs: TRY_MS, ...runForRecord(look) } });
  return { good, tries, sentence: good ? `The fence holds.${!on ? " Commands are off in this folder, so AMC tried it with the narrowest limits." : inContainer ? " The commands of an AI run in a container here. This was the fence of this computer." : ""}`
    : broken ? `The fence did not stop everything: ${tries.filter(one => one.result === "not-stopped").map(one => one.title.toLowerCase()).join(", and ")}. Switch commands off here and tell the people who make AMC.` : "AMC could not try all of it. Nothing got out." };
}
