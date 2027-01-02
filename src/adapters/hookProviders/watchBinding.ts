import { lstatSync, realpathSync, readFileSync } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { z } from "zod";
import { sha256Hex } from "../../utils/hash.js";
import { verifySignedFileWithAuditor } from "../../org/orgSigner.js";
import { restore, snapshot, assertManagedPathSafe } from "./installFiles.js";

export const watchBinding = z.strictObject({
  programDir: z.string(), programId: z.string(), workspace: z.string(), workspaceId: z.string(),
  backupId: z.string().uuid(), backupSha256: z.string().regex(/^[a-f0-9]{64}$/), ignoreSha256: z.string().length(64)
});
export type WatchBinding = z.infer<typeof watchBinding>;
export interface WatchReview {
  binding: WatchBinding;
  beforeWrite: (config: Buffer, ignore: Buffer) => void;
  rotate: boolean;
  beforeMember?: (path: string) => void;
}
export function folderIdentity(path: string): string {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) || realpathSync(path) !== path) throw new Error("Check the program folder.");
  return [stat.dev, stat.ino, stat.mode, stat.uid].join("/");
}

export function checkBinding(workspace: string, binding: WatchBinding, forwarding = false): void {
  if (binding.workspace !== workspace || binding.workspaceId !== folderIdentity(workspace) ||
      binding.programId !== folderIdentity(binding.programDir)) throw new Error("The folder changed. Review it again.");
  if (forwarding) {
    const rel = relative(binding.programDir, realpathSync(process.cwd()));
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw new Error("Open the program in the folder AMC watches.");
  }
}

export function signedBinding(workspace: string, provider: string): WatchBinding | null {
  const path = join(workspace, ".amc", "hooks", provider + ".json");
  assertManagedPathSafe(workspace, path);
  assertManagedPathSafe(workspace, path + ".sig");
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const bytes = readFileSync(path);
  const raw = JSON.parse(bytes.toString()) as { binding?: unknown };
  if (!raw.binding) return null;
  if (!verifySignedFileWithAuditor(workspace, path, bytes).valid) throw new Error("Check the signed installation.");
  const binding = watchBinding.parse(raw.binding);
  checkBinding(workspace, binding);
  return binding;
}

export function boundConfig(workspace: string, provider: string, name: string): string {
  let root = workspace;
  try { root = signedBinding(workspace, provider)?.programDir ?? workspace; } catch { /* The manifest check reports the failure. */ }
  const path = join(root, name);
  assertManagedPathSafe(root, path);
  return path;
}

export function verifyInstalledFile(path: string, digest: string): void {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o022)
    || sha256Hex(readFileSync(path)) !== digest) throw new Error("The settings changed. Review them again.");
}

// Track each completed replacement separately. Another program may edit its file while AMC is signing.
export function hookPublication(review?: WatchReview) {
  const owned = new Map<string,string>();
  function identity(path: string) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.()) throw new Error("Check the changed file.");
    return [stat.dev,stat.ino,stat.ctimeMs,stat.mode,sha256Hex(readFileSync(path))].join("/");
  }
  return {
    write(path: string, operation: () => void) {
      review?.beforeMember?.(path);
      operation();
      if (review) owned.set(path,identity(path));
    },
    undo(path: string, before: ReturnType<typeof snapshot>) {
      if (review) {
        if (!owned.has(path)) return;
        try {
          const root = path.startsWith(review.binding.workspace + "/.amc/") || path === join(review.binding.workspace,".gitignore")
            ? review.binding.workspace : review.binding.programDir;
          checkBinding(review.binding.workspace,review.binding);
          assertManagedPathSafe(root,path);
          if (owned.get(path) !== identity(path)) return;
        } catch { return; }
      }
      restore(path,before);
    }
  };
}
