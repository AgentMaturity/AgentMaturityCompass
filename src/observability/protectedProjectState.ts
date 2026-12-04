import { realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readSignedControlJournal } from "../lifecycle/signedControlJournal.js";
import { captureSignedControlJournalAppend } from "../lifecycle/signedControlJournalAsync.js";
import type { ScopedObservabilityControl } from "../lifecycle/signedControlJournalRecords.js";
import { readContainedOrNull, renameContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pointer = z.object({ sequence: z.number().int().nonnegative().safe(), sha256: digest }).strict();

/** The journal commits a staged envelope before moving it into its ordinary reader path. */
export function projectStateCheckpoint(workspace: string, family: "incident" | "research", id: string) {
  workspace = realpathSync(workspace);
  const controlKind: ScopedObservabilityControl = `${family}-control-${digest.parse(id)}`;
  const journalDir = join(workspace, ".amc", "observability-checkpoints", controlKind);
  const assertPath = () => {
    if (physicalPathWithMissingSuffix(journalDir) !== journalDir) throw Error("Protected journal path changed.");
  };
  const settings = { workspace, controlKind, journalDir, parsePayload: (value: unknown) => pointer.parse(value) };
  function read(recover = false) {
    assertPath();
    return readSignedControlJournal({ ...settings, recoverPendingPublication: recover });
  }
  function verify(target: string, staged: string, sha: string, maxBytes: number, recover: boolean) {
    const current = readContainedOrNull(workspace, target, maxBytes);
    if (current && sha256Hex(current) === sha) return;
    const pending = readContainedOrNull(workspace, staged, maxBytes);
    if (recover && pending && sha256Hex(pending) === sha) {
      renameContained(workspace, staged, target);
      return;
    }
    throw Error("Protected state verification failed. Restore the committed envelope or run authenticated pending recovery.");
  }
  async function publish(input: {
    previous: ReturnType<typeof read>; sequence: number; target: string; staged: string;
    maxBytes: number; bytes: Buffer; check: () => void;
  }) {
    const check = () => { assertPath(); input.check(); };
    check();
    const payload = { sequence: input.sequence, sha256: sha256Hex(input.bytes) };
    const captured = captureSignedControlJournalAppend({ ...settings, previous: input.previous, payload });
    const prepared = await captured.prepare(check);
    check();
    writeContained(workspace, input.staged, input.bytes, 0o600);
    prepared.publish();
    verify(input.target, input.staged, payload.sha256, input.maxBytes, true);
  }
  return { read, verify, publish };
}
