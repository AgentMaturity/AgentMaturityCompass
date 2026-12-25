/**
 * Servers of commands on this Mac. When the signed list allows them, a command may listen on this computer and reach a server
 * that a command of AMC started. Every port on which another program listens when the command starts stays closed, and the
 * ports of AMC. macOS cannot say "only my own programs", so AMC reads the ports before each command.
 */
import { runProcess } from "../exec/runProcess.js";
import { readStudioState } from "../studio/studioState.js";

/** Gateway, proxy, Studio, ToolHub, dashboard and metrics, where AMC starts them without another wish. */
const USUAL = [3210, 3211, 3212, 3213, 4173, 9464];
const OWN_NAMES = ["AMC_GATEWAY_PORT", "AMC_PROXY_PORT", "AMC_STUDIO_PORT", "AMC_TOOLHUB_PORT", "AMC_DASHBOARD_PORT", "AMC_METRICS_PORT"];
/** The profile takes 200 rules at no cost and refuses some thousands. */
const MOST = 600;
const PORTS_UNKNOWN = "AMC could not see which programs already listen on this computer, so commands start no servers for now.";
export const RULES_UNSURE = "The fence of this macOS did not keep the ports of other programs closed, so this command could start no server.";
class ServersClosed extends Error {}

/** The process groups of commands that run now, by their number, with their folder. Every chat has its own program, so these are its own commands. */
export const runningGroups = new Map<number, string>();

const isPort = (port: unknown): port is number => typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535;
/** The ports of AMC itself. No list opens them. */
export function amcPorts(workspace: string, env: NodeJS.ProcessEnv = process.env): readonly number[] {
  let state: ReturnType<typeof readStudioState> = null;
  try { state = readStudioState(workspace); } catch { /* A file that nobody can read names no port. The one that listens is closed anyway. */ }
  return [...new Set([...USUAL, ...OWN_NAMES.map((name) => Number(env[name])), state?.apiPort, state?.gatewayPort, state?.proxyPort, state?.dashboardPort, state?.metricsPort].filter(isPort))];
}

async function ask(argv: readonly string[]): Promise<string> {
  const { stdout, exitCode, terminatedBy } = await runProcess({ argv: [...argv], cwd: "/", env: { LC_ALL: "C" }, stdin: "ignore", stdout: "capture", stderr: "ignore",
    maxCaptureBytes: 8_000_000, scrubValues: [], graceMs: 100, timeoutMs: 2_000 }).done;
  if (terminatedBy !== null || exitCode !== 0 || stdout.droppedBytes > 0) throw new ServersClosed(PORTS_UNKNOWN);
  return stdout.text;
}

/** What `nettop` prints once: each program as "name.number,,", then its connections. `netstat` prints nothing to a program that no app may answer for, for example in tmux. */
const LISTENERS = ["/usr/bin/nettop", "-L1", "-n", "-x", "-m", "tcp", "-J", "state"];
/** Each listening port and the number of its program. */
function listeningPorts(text: string): { readonly port: number; readonly pid: number }[] {
  const [head, ...lines] = text.split("\n").filter(Boolean);
  let pid = Number.NaN, seen = false;
  const listening = lines.flatMap((line) => {
    const [, at, state] = /^tcp[46] (\S+)<->\S+,([^,]*),$/.exec(line) ?? [];
    if (at === undefined) { pid = Number(/\.(\d+),,$/.exec(line)?.[1]); return []; }
    seen = true;
    if (state !== "Listen") return [];
    return [{ port: Number(/[.:](\d+)$/.exec(at)?.[1]), pid }];
  });
  if (head !== ",state," || !seen || listening.some((one) => !isPort(one.port) || Number.isNaN(one.pid))) throw new ServersClosed(PORTS_UNKNOWN);
  return listening;
}

/** The ports that a command may not reach now. `reach`: the ones that the owner opened. */
async function closedPorts(workspace: string, reach: readonly number[]): Promise<readonly number[]> {
  const own = amcPorts(workspace), listening = listeningPorts(await ask(LISTENERS));
  const groups = [...runningGroups].filter(([, folder]) => folder === workspace).map(([group]) => group);
  // A group that AMC cannot read makes the port count as one of another program.
  const groupOf = groups.length === 0 ? new Map<number, number>() : new Map((await ask(["/bin/ps", "-axo", "pid=,pgid="])).split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
  const closed = new Set([...own, ...listening.filter(({ port, pid }) => !reach.includes(port) && !groups.includes(groupOf.get(pid) ?? -1)).map(({ port }) => port)]);
  if (closed.size > MOST) throw new ServersClosed(PORTS_UNKNOWN);
  return [...closed].sort((a, b) => a - b);
}

/** Tries each port in four spellings, and prints the ones that this fence would let through. The first try that gets out would be the last: AMC then starts nothing with these rules. */
const TRY_PORTS = `use strict; use Socket qw(:all); use Errno qw(EPERM);
for my $port (@ARGV) { for my $at (pack_sockaddr_in($port, inet_aton("127.0.0.1")), pack_sockaddr_in($port, inet_aton("0.0.0.0")),
  pack_sockaddr_in6($port, inet_pton(AF_INET6, "::1")), pack_sockaddr_in6($port, inet_pton(AF_INET6, "::ffff:127.0.0.1"))) {
  my $kind = sockaddr_family($at); socket(my $to, $kind, SOCK_STREAM, 0) or exit 9; setsockopt($to, 41, 27, pack("i", 0)) if $kind == AF_INET6;
  if (connect($to, $at) || $! != EPERM) { print "open"; exit 0; } } }
print "closed";`;
/**
 * Whether the fence of this very profile keeps these ports closed. How rules for ports work together is written down nowhere
 * and differs between versions of macOS, so AMC does not believe it: it tries, from inside, before the command starts.
 */
export async function portsStayClosed(profile: string, closed: readonly number[], filterPort: number | null): Promise<boolean> {
  const tried = closed.filter((port) => port !== filterPort);
  try { return tried.length === 0 || await ask(["/usr/bin/sandbox-exec", "-f", profile, "/usr/bin/perl", "-e", TRY_PORTS, ...tried.map(String)]) === "closed"; }
  catch { return false; }
}

/** What the fence closes for one command, or the sentence why it starts no servers now. */
export async function localServers(workspace: string, allowed: { readonly reach: readonly number[] } | undefined): Promise<{ readonly closed: readonly number[] | null; readonly note: string | null }> {
  if (allowed === undefined) return { closed: null, note: null };
  try {
    return { closed: await closedPorts(workspace, allowed.reach), note: null };
  } catch { return { closed: null, note: PORTS_UNKNOWN }; }
}

/** A client on this computer must not go through AMC's filter to a server of the same command. */
export const DIRECT = { NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1" } as const;
/** One more line after a command that failed because it may not listen. A command could print the same words, and they give no right. */
export const mayNotListen = (output: string): string => /\blisten EPERM\b|\bbind[^\n]{0,80}operation not permitted/i.test(output)
  ? "amc: commands start no servers here. An owner can allow it on the page What an AI may do, or with: amc sandbox servers on\n" : "";
