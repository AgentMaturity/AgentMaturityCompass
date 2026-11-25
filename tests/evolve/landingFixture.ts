/**
 * HP-37 part B test fixture: a deployment workspace (governance fixture, signed block update policy, an owner and two
 * reviewer accounts) and the real commander registrations of the commands a person runs to land an evolved persona.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { expect, vi } from "vitest";
import { registerApprovalCliCommands } from "../../src/approvals/approvalCliCommands.js";
import { getApprovalInboxItem } from "../../src/approvals/approvalInbox.js";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { registerEvolveCommands } from "../../src/cli-evolve-commands.js";
import { registerUpdatePolicyCommands } from "../../src/cli-update-policy-commands.js";
import { installNativeUpdatePolicy } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { readNativeUpdateReview } from "../../src/lifecycle/updatePolicyEvidence.js";
import { savePresets } from "../../src/presets/agentPresets.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { governanceFixture, loginAs } from "../governor/governanceFixture.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";

export const DIR = resolve("examples/eval-suites/evolve-stub");
export const BASE = { id: "prod", description: "Production persona", providerId: "stub", model: "amc-stub-1", persona: readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim() };
const policy = (enforcement: string) => Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", channel: "stable", versionPin: null, approvalRequired: true, windows: null, autoRollbackOn: [], enforcement }));
export const BLOCK = policy("block");
export const NOTIFY = policy("notify");

export interface Ran { failed: boolean; out: string; err: string; lines: string[] }

/** Runs one `amc` command in process, capturing what it prints. */
export async function amc(...args: string[]): Promise<Ran> {
  const out: string[] = [], err: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.join(" ")); });
  const error = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.join(" ")); });
  const fail = vi.fn();
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerEvolveCommands(program);
  registerApprovalCliCommands(program);
  registerUpdatePolicyCommands(program.command("lifecycle"), () => undefined);
  registerAgentCommands(program, { log: (line) => out.push(line), error: (line) => err.push(line), fail });
  let thrown = false;
  try { await program.parseAsync(args, { from: "user" }); }
  catch (caught) { thrown = true; err.push(caught instanceof Error ? caught.message : String(caught)); }
  finally { log.mockRestore(); error.mockRestore(); }
  const failed = thrown || process.exitCode === 1 || fail.mock.calls.length > 0;
  process.exitCode = undefined;
  return { failed, out: out.join("\n"), err: err.join("\n"), lines: out };
}

export type Deployment = Awaited<ReturnType<typeof deployment>>;

/**
 * A deployment workspace. `keyFile`: the evaluator key to pin (null: none). `grant`: the preset whose version the quorum
 * grants first, so production runs it (false: no grant).
 */
export async function deployment(opts: { keyFile: string | null; approveSuite?: boolean; block?: boolean; presets?: ReadonlyArray<typeof BASE>; grant?: string | false }) {
  for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
  const fixture = governanceFixture();
  const ws = fixture.workspace;
  const owner = loginAs(ws, "dep-owner", ["OWNER"]);
  const reviewers = [loginAs(ws, "rev-owner", ["OWNER"]), loginAs(ws, "rev-auditor", ["AUDITOR"])];
  savePresets(ws, opts.presets ?? [BASE]);
  trustFolderForTest(ws);
  if (opts.block !== false) await installNativeUpdatePolicy({ workspace: ws, sessionTokenFile: owner.tokenFile, bytes: BLOCK });
  process.chdir(ws);
  const d = { ws, owner, reviewers, ledger: fixture.ledger };
  if (opts.keyFile !== null) expect((await amc("evolve", "trust", "add", "--evaluator-key", opts.keyFile, "--session-token-file", owner.tokenFile)).failed).toBe(false);
  if (opts.approveSuite !== false) expect((await amc("evolve", "trust", "add", "--safety-suite", join(DIR, "safety.yaml"), "--session-token-file", owner.tokenFile)).failed).toBe(false);
  if (opts.grant !== false && opts.block !== false) await grant(d, opts.grant ?? "prod");
  return d;
}

export const start = (d: { ws: string }, preset: string, ...extra: string[]) => amc("agent-loop", "run", "hello", "--preset", preset, "--credentials-home", join(d.ws, "..", "credentials"), "--json", ...extra);
export const observed = (d: { ws: string }) => readNativeUpdateReview(d.ws, "default")!;

/** The owner requests approval of the last observed version; returns the request and the review its digest covers. */
export async function request(d: Deployment): Promise<{ id: string; digest: string; ran: Ran; review: { harnessDiff?: string[]; contentDigest?: string; contentSchema?: string } }> {
  const ran = await amc("lifecycle", "update-status", "--agent", "default", "--request", observed(d).sessionId, "--session-token-file", d.owner.tokenFile, "--json");
  expect(ran.failed, ran.err).toBe(false);
  const parsed = JSON.parse(ran.out) as { approval: { approvalRequestId: string; requestBindingDigest: string } };
  const id = parsed.approval.approvalRequestId;
  const intent = getApprovalInboxItem({ workspace: d.ws, agentId: "default", approvalRequestId: id }).request.authorizationIntent as { review: Record<string, never> };
  return { id, digest: parsed.approval.requestBindingDigest, ran, review: intent.review };
}

export async function approve(d: Deployment, id: string, digest: string): Promise<void> {
  for (const [index, reviewer] of d.reviewers.entries()) {
    const decided = await amc("approvals", "approve", "--agent", "default", "--mode", "execute", "--reason", "reviewed the shown persona", "--username", reviewer.username,
      "--user-id", reviewer.userId, "--roles", index === 0 ? "OWNER" : "AUDITOR", "--session-token-file", reviewer.tokenFile, "--expect-request-digest", digest, id);
    expect(decided.failed, decided.err).toBe(false);
  }
}

/** The quorum grants the version the preset runs: refused start, request, two approvals, then it runs. */
export async function grant(d: Deployment, preset: string): Promise<void> {
  expect((await start(d, preset)).failed).toBe(true);
  const raised = await request(d);
  await approve(d, raised.id, raised.digest);
  expect((await start(d, preset)).failed, `the granted ${preset} version runs`).toBe(false);
}

/** The last update decision of the latest native session. */
export function lastDecision(d: { ws: string }): { decision: string; versionDigest: string } {
  const row = readNativeSessionEvents(d.ws, observed(d).sessionId).map((event) => JSON.parse(event.meta_json) as Record<string, unknown>)
    .filter((meta) => meta.auditType === "AGENT_UPDATE_POLICY_DECISION").at(-1)!;
  return { decision: String(row.decision), versionDigest: String(row.versionDigest) };
}
