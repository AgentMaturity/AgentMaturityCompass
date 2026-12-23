import { createInterface } from "node:readline/promises";
import { applyReview, checkOwnerMode, preview } from "../a4/reviewedChange.js";
import { getHookIntegrationStatus } from "./hookIntegration.js";
import { liveWatch, watchChange } from "./watchChange.js";
import { unlockVaultInteractive, vaultStatusNow } from "../vault/vaultCli.js";
import { verifiedStudio } from "../setup/openPrivately.js";

export async function runWatchCommand(workspace: string, opts: { provider: string; mode?: string; agent?: string;
  bridgeUrl?: string; ttl?: string; rpm?: string; dryRun: boolean; json: boolean }, removing: boolean): Promise<void> {
  if (opts.bridgeUrl !== undefined || (opts.ttl && opts.ttl !== "7d") || (opts.rpm && opts.rpm !== "120")) throw new Error("Use the running Studio and the seven-day pass with --workspace.");
  if (!await verifiedStudio(workspace)) throw new Error("Open AMC in this workspace first.");
  if (!vaultStatusNow(workspace).unlocked && !opts.dryRun) await unlockVaultInteractive(workspace);
  const provider = watchChange.shape.provider.parse(opts.provider);
  const status = getHookIntegrationStatus({ workspace, provider, readonly: true });
  const mode = opts.mode ?? status.mode ?? "observe";
  const change = watchChange.parse({ programDir: process.cwd(), provider, mode, agentId: opts.agent ?? status.agentId ?? "default",
    op: removing ? "remove" : !status.manifestValid ? "install" : mode === status.mode ? "renew" : "mode" });
  const owner = { workspace, actorId: "command", session: String(process.pid), kind: "watch" as const, check() {
    if (!opts.dryRun) checkOwnerMode(workspace);
  } };
  const view = await preview(owner, id => liveWatch(workspace, change, id));
  process.stdout.write(JSON.stringify(view, null, 2) + "\n");
  if (opts.dryRun) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Review these files in a terminal.");
  const prompt = createInterface({input: process.stdin, output: process.stdout});
  try {
    if ((await prompt.question("Make these changes? Type yes to continue. ")).trim() !== "yes") return;
  } finally { prompt.close(); }
  const answer = await applyReview(owner, { action: "apply", reviewId: String(view.reviewId), digest: String(view.digest) });
  process.stdout.write(JSON.stringify(answer, null, 2) + "\n");
}
