/**
 * OS-level confinement (P4.4).
 *
 * AMC's most-confessed enforcement gap: every control up to here — the
 * firewall, budgets, the signed allowlist, read-before-edit — is AMC asking a
 * process to behave. This is the kernel refusing.
 *
 * THE HONESTY CONSTRAINT THAT SHAPES THIS FILE. Measured on darwin: a denied
 * write surfaces to the command as `EPERM`, and `sandbox-exec` itself reports
 * nothing. The write does not happen — confinement is real — but "was
 * something denied?" is not reliably observable, because a command that
 * swallows the error exits 0 and looks identical to one that never tried.
 *
 * So this contract reports what was ESTABLISHED, never a denial count it
 * cannot see. `confined` says a profile was applied and names the roots that
 * were writable. A `denied: boolean` here would be a field that reads false
 * for both "nothing was denied" and "we could not tell", which is the exact
 * shape of false-green this project keeps finding.
 */

import type { RecordedRemoteReceipt } from "./remoteExecution.js";

/** Where confinement came from, or why there is none. */
export type SandboxBackendKind = "seatbelt" | "landlock" | "bwrap" | "none";

export interface SandboxPolicy {
  /** Already-scrubbed process output for an owning bounded job collector. */
  readonly onOutput?: (stream: "stdout" | "stderr", text: string) => void;
  /**
   * Directories the command may write to. Everything else is read-only.
   *
   * Paths are resolved through symlinks before they reach the backend: on
   * darwin `/var` is a link to `/private/var`, and a profile naming the
   * unresolved path matches nothing at all — silently, with no error and no
   * confinement where the operator believed there was some.
   */
  readonly writableRoots: readonly string[];
  /** Wall-clock limit for the confined command. */
  readonly timeoutMs: number;
  /** How much of each output is kept, head and tail; 64,000 bytes without it. */
  readonly outputBytes?: number;
  /** Confined commands have no direct network; `allowHosts` is the only, proxied exception. */
  readonly network?: "deny";
  readonly signal?: AbortSignal;
  readonly scrubValues?: readonly string[];
  /** Values to hide at any length, for example a short password that an owner lets commands have. */
  readonly namedValues?: readonly string[] | undefined;
  /** Digest of the signed tools configuration that supplied the write grant. */
  readonly sourcePolicySha256?: string;
  /** Exact paths the command may neither read nor write; real paths where they exist. */
  readonly readDeny?: readonly string[];
  /** On a Mac: the command reads nothing else of the home folder (homeReading.ts). */
  readonly homeReading?: "closed";
  /** Folders that the command may only read, although they lie in a writable one (closedPlaces.ts). Real paths. */
  readonly readOnly?: readonly string[];
  /** Names of files and folders in the workspace that the command may neither read nor write (hiddenNames.ts). */
  readonly hiddenNames?: readonly string[];
  /** The home folder that stays for the commands of this workspace (commandHome.ts). Without it a command gets a new, empty one. */
  readonly home?: string;
  /** Places outside of the workspace that the command may read and not change (toolHomes.ts). Real paths. */
  readonly readAlso?: readonly string[];
  /** Names that lead to programs of the person, such as NVM_DIR, with their real places (toolHomes.ts), and the ones that an owner lets commands have, with their values (commandNames.ts). */
  readonly toolNames?: Readonly<Record<string, string>>;
  /** Present only with a signed egress allowlist: hosts reachable through AMC's per-call proxy. */
  readonly allowHosts?: readonly string[];
  /** On a Mac: the command may start servers on this computer, and use these ports of other programs (localPorts.ts). */
  readonly localServers?: { readonly reach: readonly number[] };
  /** Processes the command may add to the user's kernel-charged count at launch (RLIMIT_NPROC); absent applies no cap. */
  readonly maxProcesses?: number;
  /** Receives every egress proxy decision before it takes effect; a throw denies that connection. */
  readonly onEgress?: (row: ShellEgressRow) => void;
  /** Required with `allowHosts`: the workspace and agent each proxied connection is checked for (checkEgress). */
  readonly egressScope?: { readonly workspace: string; readonly agentId: string };
  /** Per-session lists that can only shrink `allowHosts` (src/sandbox/egress/sessionEgress.ts). */
  readonly egressNarrowing?: readonly (readonly string[])[];
  /** How a person allows a refused entry, in plain words, for the refusal message. */
  readonly egressHowToAllow?: (entries: readonly string[]) => string;
}

/** One `NATIVE_SHELL_EGRESS` decision by the shell's egress proxy. */
export interface ShellEgressRow {
  readonly host: string;
  readonly port: number;
  readonly decision: "allow" | "deny";
  readonly reason: string;
  /** On the row a tunnel records once open: the checked address it reached. */
  readonly connectedAddress?: string | null;
  /** Only for a connection that the proxy of the company carries. */
  readonly lookedUp?: "checked here" | "looked up by the proxy";
}

/**
 * Why a confined run failed, when it was not the command's own fault.
 *
 * `runner-failure` exists so an unusable profile is never reported as a
 * command that misbehaved. Blaming the command for the harness's own broken
 * configuration sends a person to debug the wrong thing.
 */
export type SandboxFailure =
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "runner-failure"; readonly reason: string };

export interface SandboxOutcome {
  /** True only when a real backend applied a real profile. */
  readonly confined: boolean;
  readonly backend: SandboxBackendKind;
  /** Set when the run could not be attempted, or the runner itself broke. */
  readonly failure: SandboxFailure | null;
  /** The command's own result. Null when it never ran or no trustworthy exit receipt exists. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  /** The writable roots that were in force, as the backend saw them. */
  readonly writableRoots: readonly string[];
  readonly treeExitProven?: boolean;
  /** AMC refused before it launched anything, so nothing of the command ran. Absent when that is not certain. */
  readonly notStarted?: true;
  readonly leftoverCleanup?: import("../exec/processTypes.js").ShellProcessCleanup;
  readonly cancelled?: boolean;
  readonly droppedBytes?: number;
  /** HP-17: present only when a remote execution backend was selected; its isolation claim, never proven by AMC. */
  readonly remote?: RecordedRemoteReceipt;
  readonly enforcement?: {
    readonly boundary: "linux-bwrap" | "macos-seatbelt";
    readonly hostWrites: "declared-roots-only";
    readonly reads: "workspace-ro-and-runtime" | "open-except-denylist" | "home-closed";
    readonly network: "denied" | "proxy-allowlist";
    readonly allowHosts: readonly string[];
    readonly processLimit: { readonly mechanism: "rlimit-nproc"; readonly max: number } | null;
    /** The command could start servers on this computer. How many ports of other programs were closed for it, and not which. */
    readonly localServers?: { readonly closedPorts: number };
    /** Files and folders of the write grants that AMC closed, because they share content with a file outside (writeGrant.ts). */
    readonly closed?: { readonly files: number; readonly folders: readonly string[]; readonly folderCount: number };
    /** Places where programs of the person start what stands there: Git's hooks and settings, folders of editors (closedPlaces.ts). */
    readonly closedPlaces?: { readonly git: boolean; readonly places: number; readonly names: number; readonly renamed: number };
    /** Whether the command had the home folder that stays, and the names that AMC added for programs of the person. Never a value. */
    readonly keptHome?: boolean;
    readonly toolNames?: readonly string[];
    readonly readonlyRoots: readonly string[];
    readonly privateWritableRoots: readonly string[];
    readonly launcherStatus: "command-exited";
    readonly sourcePolicySha256: string | null;
    readonly limitations: readonly string[];
  };
}

/**
 * A confinement backend.
 *
 * `available()` is separate from `run()` so a host can report what a machine
 * can do before it tries to do it — a first-run diagnostic that says "no
 * sandbox backend on this platform" is more useful than a failed command.
 */
export interface SandboxBackend {
  readonly kind: SandboxBackendKind;
  /** Whether backend prerequisites exist. Actual enforcement is established by run(), not this check. */
  available(): { ok: true } | { ok: false; reason: string };
  run(command: readonly string[], cwd: string, policy: SandboxPolicy): Promise<SandboxOutcome>;
}
