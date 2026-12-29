import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";

export type AMCMode = "owner" | "agent";

function modeFile(workspace: string): string {
  return join(workspace, ".amc", "mode.json");
}

/**
 * DXA-49: fails closed. Only a file that does not exist reads as owner: agent mode is opt-in, and a fresh workspace
 * (before `amc init`, which agent mode blocks) and every workspace that never entered agent mode have no file. A file
 * that exists but cannot be read, parsed or names no known mode is agent.
 *
 * mode.json is not signed. With an absent file meaning owner, anyone who can forge the file can delete it to the same
 * effect, so a signature would add no protection; raw writes under .amc are the confinement layer's boundary.
 * ponytail: deletion is the ceiling; a signed or ledger-anchored agent-mode marker is the upgrade if .amc is ever agent-writable.
 */
export function getMode(workspace: string): AMCMode {
  let raw: string;
  try {
    raw = readFileSync(modeFile(workspace), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "owner" : "agent";
  }
  try {
    const parsed = JSON.parse(raw) as { mode?: unknown } | null;
    return parsed?.mode === "owner" ? "owner" : "agent";
  } catch {
    return "agent";
  }
}

export function setMode(workspace: string, mode: AMCMode): void {
  ensureDir(join(workspace, ".amc"));
  writeFileAtomic(
    modeFile(workspace),
    JSON.stringify(
      {
        mode,
        updatedTs: Date.now()
      },
      null,
      2
    ),
    0o600
  );
}

/**
 * DXA-49: `amc mode owner` from agent mode needs owner proof, the vault passphrase. The caller supplies it from a prompt,
 * never from AMC_VAULT_PASSPHRASE, which an agent process may share. A wrong passphrase or a workspace without a vault refuses.
 */
export async function leaveAgentMode(workspace: string, passphrase: string): Promise<void> {
  if (getMode(workspace) === "agent") {
    // Loaded here: the vault's key modules import this module.
    const { unlockVault, vaultExists } = await import("../vault/vault.js");
    if (!vaultExists(workspace)) throw new Error("Leaving agent mode needs the vault passphrase, and this workspace has no vault.");
    if (passphrase.length === 0) throw new Error("Leaving agent mode needs the vault passphrase.");
    try {
      unlockVault(workspace, passphrase);
    } catch {
      throw new Error("Leaving agent mode refused: the vault passphrase did not unlock the vault.");
    }
  }
  setMode(workspace, "owner");
}

/**
 * Commands agent mode refuses before they start (assertCommandAllowed); the vault's governance confirmation
 * (src/vault/operatorContext.ts) reuses them. A command whose own code calls assertOwnerMode stands here too.
 */
export const OWNER_ONLY_COMMAND_PATHS: readonly string[] = [
    "init",
    "quickstart",
    "up",
    "down",
    "fleet init",
    "agent add",
    "agent remove",
    "agent use",
    "provider add",
    // They say where every question goes and with which key.
    "models address",
    "credentials agent",
    "gateway init",
    "gateway bind-agent",
    "policy action init",
    "policy approval init",
    "tools init",
    "workorder create",
    "workorder expire",
    "ticket issue",
    // SH-INTEG: signing integrations.yaml chooses where notifications go.
    "integrations sign",
    // SH-INTEG-02: writing or signing the source policy grants admission authority; observe and admit trust a local
    // payload file and store rows, which an agent could forge into an allowed sender's request.
    "integrations source init",
    "integrations source sign",
    "integrations source observe",
    "integrations source admit",
    "lease issue",
    "lease revoke",
    // The destination registry admits or holds every session once a plan is active; profile writes under .amc/.
    "residency init",
    "residency profile",
    // Each writes a signed record. `amc residency-policy --list` reads, so agent mode runs it.
    "residency-policy --region",
    "tenant-register",
    // P1-23: clearing the hook audit latch (src/bridge/hookAuditLatch.ts).
    "connect hooks health --recover-latch",
    // HP-06: restoring files from a session's checkpoints is the person's act, never an agent's.
    "session rewind",
    // It shows the text of files before a change, which AMC keeps for the person.
    "session changes",
    "watch profiler-start",
    "compliance regulatory-check",
    "target set",
    "vault init",
    "vault unlock",
    "vault lock",
    "vault rotate-keys",
    "vault passphrase",
    // P1-08: every state-changing key-set operation, checked again inside the function that does the work.
    "keys rotate",
    "keys revoke",
    "keys resume",
    "keys restore",
    "keys accept",
    "keys quarantine",
    "keys commit",
    "certify",
    "bundle export",
    "ci init",
    "tune",
    "upgrade",
    "archetype apply",
    "fix-signatures",
    "budgets init",
    "budgets reset",
    "domain apply --sign-profile",
    "domain apply --activate-profile",
    "catalog compile",
    "passport card",
    "alerts init",
    "alerts test",
    "freeze lift",
    "bom sign",
    "loop init",
    "loop run",
    "loop schedule",
    "snapshot",
    "assurance patch",
    "assurance run",
    "firewall enable",
    "firewall disable",
    "firewall migrate-signature",
    "guardrails enable",
    "guardrails disable",
    "guardrails profile",
    "approvals approve",
    "approvals deny",
    "action resolve",
    "whatif targets",
    "whatif equalizer",
    "benchmark ingest",
    "ops init",
    "retention run",
    "backup create",
    "backup restore",
    "backup open",
    "maintenance vacuum",
    "maintenance reindex",
    "maintenance rotate-logs",
    "maintenance prune-cache",
    "adapters init",
    "adapters configure",
    "adapters init-project",
    "org init",
    "org add node",
    "org assign",
    "org unassign",
    "org score",
    "org learn",
    "org own",
    "org commit",
    "transform init",
    "transform map apply",
    "transform plan",
    "transform track",
    "transform attest",
    "plugin keygen",
    "plugin pack",
    "plugin init",
    "plugin registries-apply",
    "plugin install",
    "plugin off",
    "plugin on",
    "skills by-itself",
    "skills plugin",
    "plugin upgrade",
    "plugin remove",
    "plugin execute",
    "plugin registry init",
    "plugin registry publish",
    "identity init",
    "identity provider add",
    "identity mapping add",
    "scim token create",
    // A4 Forge owner-gated leaves (P0-54; P1-57 adds acknowledge). The CLI commands land with P1-65; A4 owner actions pass these paths themselves.
    "a4 acknowledge",
    "a4 approve",
    // Studio-only governed A4 writes (assemble scaffold/connect/import/build/resolve, erase): their gate names, so
    // agent mode refuses them as it refuses the CLI's (secsweep 2026-10-31).
    "a4 build",
    "a4 connect",
    "a4 erase",
    "a4 import",
    "a4 resolve",
    "a4 scaffold",
    "a4 complete",
    "a4 deny",
    "a4 deploy record",
    "a4 deploy verify",
    "a4 export",
    "a4 gate-policy",
    "a4 hold",
    "a4 new",
    "a4 members",
    "a4 release",
    "a4 reopen",
    "a4 request-changes",
    "a4 resume",
    "a4 retire",
    "a4 rollback",
    "a4 tune",
    // These ask for the owner in their own code as well.
    "acp sign-hosts",
    "audit binder create",
    "audit binder export-execute",
    "audit binder export-request",
    "audit binder validation build",
    "audit init",
    "audit map apply",
    "audit policy apply",
    "audit request approve",
    "audit request fulfill",
    "audit request reject",
    "audit scheduler disable",
    "audit scheduler enable",
    "audit scheduler run-now",
    "bench compare",
    "bench create",
    "bench import",
    "bench init",
    "bench publish execute",
    "bench publish request",
    "bench registries-apply",
    "bench registry init",
    "bench registry publish",
    "bench registry rotate-key",
    "benchmark export",
    "bootstrap",
    "canon init",
    "cgx build",
    "cgx init",
    "diagnostic bank init",
    "identity workload-trust publish",
    "incident oversight",
    "mechanic init",
    "mechanic plan execute",
    "mechanic plan request-approval",
    "mechanic profile apply",
    "mechanic targets apply",
    "mechanic targets init",
    "mechanic targets set",
    "mechanic tuning apply",
    "mechanic tuning init",
    "mechanic tuning set",
    "outcomes attest",
    "passport create",
    "passport export-latest",
    "passport init",
    "passport policy apply",
    "plugin registry rotate-key",
    "prompt init",
    "prompt pack build",
    "prompt policy apply",
    "prompt scheduler disable",
    "prompt scheduler enable",
    "prompt scheduler run-now",
    "release init",
    "release pack",
    "rules allow",
    "rules ask",
    "rules bring",
    "rules folders add",
    "rules folders remove",
    "rules never",
    "rules only",
    "rules remove",
    "rules update",
    "sandbox servers add",
    "sandbox servers off",
    "sandbox servers on",
    "sandbox servers remove",
    "sandbox sites add",
    "sandbox sites remove",
    "standard generate",
    "trust enable-notary",
    "trust init",
    "trust resign",
    "value contract apply",
    "value contract init",
    "value import",
    "value ingest",
    "value init",
    "value policy apply",
    "value report",
    "value scheduler disable",
    "value scheduler enable",
    "value scheduler run-now",
    "value snapshot",
    // These sign rules or settings that hold for every agent, or decide who and what AMC trusts.
    "api key create",
    "api key revoke",
    "assurance init",
    "assurance policy-apply",
    "assurance scheduler disable",
    "assurance scheduler enable",
    "assurance waiver revoke",
    "blobs key init",
    "blobs key rotate",
    "budgets sign",
    "casebook add",
    "casebook init",
    "cert revoke",
    "compliance init",
    "esign policy install",
    "esign policy remove",
    "evolve trust add",
    "evolve trust remove",
    "federate import",
    "federate init",
    "federate peer add",
    "fleet policy apply",
    "fleet tag",
    "fleet trust-add-edge",
    "fleet trust-init",
    "fleet trust-mode",
    "fleet trust-remove-edge",
    "forecast init",
    "forecast policy apply",
    "forecast scheduler disable",
    "forecast scheduler enable",
    "integrations add",
    "integrations init",
    "integrations remove",
    "mcp add",
    "mcp bring",
    "mcp login",
    "mcp off",
    "mcp on",
    "mcp remove",
    "mcp review",
    "mcp sign",
    "notary init",
    "notary sign",
    "ops circuit-breaker-init",
    "ops circuit-breaker-reset",
    "ops sign",
    "outcomes init",
    "policy action logic apply",
    "policy pack apply",
    "policy scope apply",
    "scim init",
    "skills sign",
    "sso configure",
    "studio lan disable",
    "studio lan enable",
    "tools sign",
    // Who may do what here, on a host, and from which device.
    "user init",
    "user add",
    "user revoke",
    "user role set",
    "host init",
    "host user add",
    "host user disable",
    "host membership grant",
    "host membership revoke",
    "host workspace create",
    "host workspace delete",
    "host workspace purge",
    "host migrate",
    "pair create",
    "connect hooks install",
    "connect hooks remove",
    "credentials bind-search",
    // What is signed, brought in or put into force.
    "native-extension sign",
    "native-extension install",
    "marketplace install",
    "marketplace uninstall",
    "pack install",
    "pack uninstall",
    "pack registry init",
    "enforce resources apply",
    "enforce resources rollback",
    "resource apply",
    "resource rollback",
    "enterprise activate",
    "domain pack activate",
    "transparency init"
];
const OWNER_ONLY = new Set(OWNER_ONLY_COMMAND_PATHS);

/** What a page or a program is told when agent mode refuses its request. */
export const AGENT_MODE_ANSWER = { status: 403, code: "AGENT_MODE", error: "AMC is running for agents. Open it in owner mode." } as const;
/** Whether an error, or its message, says that agent mode refused the work. */
export const isAgentModeRefusal = (error: unknown): boolean =>
  / is blocked in agent mode\. Switch to owner mode with: amc mode owner$/.test(error instanceof Error ? error.message : String(error));

/** For work that only the owner may do: agent mode refuses it, whatever the name. The name is for the message. */
export function assertOwnerMode(workspace: string, commandPath: string): void {
  if (getMode(workspace) === "agent") {
    throw new Error(`Command '${commandPath}' is blocked in agent mode. Switch to owner mode with: amc mode owner`);
  }
}

/** For any command before it starts: the list says whether it is the owner's. */
export function assertCommandAllowed(workspace: string, commandPath: string): void {
  if (OWNER_ONLY.has(commandPath)) assertOwnerMode(workspace, commandPath);
}
