import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, renameSync, unlinkSync, writeFileSync, type BigIntStats } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { pinnedWorkspaceRoot, refuseBeforeWrite } from "../../tools/builtin/fsWritePrimitives.js";
import { physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";

const aclScript = Buffer.from(`
$ErrorActionPreference = 'Stop'
$target = $env:AMC_TOOLHUB_ACL_TARGET
$temp = $env:AMC_TOOLHUB_ACL_TEMP
$section = [System.Security.AccessControl.AccessControlSections]::Access
$descriptor = [IO.File]::GetAccessControl($target, $section).GetSecurityDescriptorSddlForm($section)
if (!$descriptor.StartsWith('D:')) { exit 1 }
function AccessRules($sddl) {
  # Creating the file can clear the auto-inherited flag without changing the ACEs or protection.
  $sddl -creplace '^(D:(?:P|AR)*)AI(?=\\(|$)', '$1'
}
if ($temp) {
  $security = New-Object System.Security.AccessControl.FileSecurity
  $security.SetSecurityDescriptorSddlForm($descriptor, $section)
  $rights = [System.Security.AccessControl.FileSystemRights]::Write -bor
    [System.Security.AccessControl.FileSystemRights]::ReadPermissions
  $stream = $null
  try {
    $stream = [IO.FileStream]::new($temp, [IO.FileMode]::CreateNew, $rights, [IO.FileShare]::None,
      4096, [IO.FileOptions]::None, $security)
    $staged = $stream.GetAccessControl().GetSecurityDescriptorSddlForm($section)
    if ((AccessRules $staged) -cne (AccessRules $descriptor)) {
      throw 'Staged DACL did not match'
    }
    [Console]::OpenStandardInput().CopyTo($stream)
    $stream.Flush($true)
    $stream.Dispose()
  } catch {
    if ($null -ne $stream) {
      $stream.Dispose()
      [IO.File]::Delete($temp)
    }
    throw
  }
}
[Console]::Write($descriptor)
`, "utf16le").toString("base64");

function windowsDacl(target: string, staging?: { path: string; data: Buffer }): string {
  const powershell = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", aclScript], {
    env: { ...process.env, AMC_TOOLHUB_ACL_TARGET: target, AMC_TOOLHUB_ACL_TEMP: staging?.path ?? "" },
    input: staging?.data, encoding: "utf8", windowsHide: true, timeout: 15_000, maxBuffer: 256 * 1024
  });
  const descriptor = result.stdout?.trim();
  if (result.status !== 0 || !descriptor?.startsWith("D:")) {
    throw Object.assign(new Error(staging ? "Could not stage the replacement with the destination DACL." :
      "Could not recheck the destination DACL."), { code: "ERR_AMC_DACL" });
  }
  return descriptor;
}

const sameInode = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const sameSnapshot = (a: BigIntStats, b: BigIntStats) =>
  b.isFile() && sameInode(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;

export function writeWindowsToolhubFile(
  root: ReturnType<typeof pinnedWorkspaceRoot>, path: string, target: string, data: Buffer
): void {
  const directory = dirname(target);
  const temporary = join(directory, `.amc-tmp-${randomUUID()}`);
  const stale = () => Object.assign(new Error("The file, its DACL, or its directory changed before publication."), { code: "ESTALE" });
  const checkLocation = (parent?: BigIntStats) => {
    const current = pinnedWorkspaceRoot(root.path);
    const named = lstatSync(directory, { bigint: true });
    if (current.path !== root.path || current.dev !== root.dev || current.ino !== root.ino ||
        !named.isDirectory() || (parent && !sameInode(parent, named)) ||
        physicalPathWithMissingSuffix(path) !== target || realpathSync.native(directory) !== directory) throw stale();
    return named;
  };
  let staged: BigIntStats | undefined;
  let renameIssued = false;
  try {
    const parent = checkLocation();
    const existing = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    let dacl: string | undefined;
    if (existing) {
      if (!existing.isFile()) throw Object.assign(new Error("The destination is not a regular file."), { code: "ERR_AMC_NON_REGULAR_FILE" });
      const fd = openSync(target, "r+");
      try { if (!sameSnapshot(existing, fstatSync(fd, { bigint: true }))) throw stale(); }
      finally { closeSync(fd); }
      dacl = windowsDacl(target, { path: temporary, data });
      staged = lstatSync(temporary, { bigint: true });
    } else {
      const fd = openSync(temporary, "wx");
      try {
        staged = fstatSync(fd, { bigint: true });
        writeFileSync(fd, data);
        fsyncSync(fd);
      } finally { closeSync(fd); }
    }
    if (existing && windowsDacl(target) !== dacl) throw stale();
    checkLocation(parent);
    const named = lstatSync(temporary, { bigint: true });
    if (!named.isFile() || named.nlink !== 1n || named.size !== BigInt(data.length) || !sameInode(staged, named)) throw stale();
    if (existing) {
      if (!sameSnapshot(existing, lstatSync(target, { bigint: true }))) throw stale();
      renameIssued = true;
      renameSync(temporary, target);
      staged = undefined;
    } else {
      linkSync(temporary, target);
    }
  } catch (error) {
    if (renameIssued) throw error;
    throw Object.assign(refuseBeforeWrite(error instanceof Error ? error.message : String(error)), {
      code: (error as NodeJS.ErrnoException | null)?.code
    });
  } finally {
    if (staged) {
      try {
        if (sameInode(staged, lstatSync(temporary, { bigint: true }))) unlinkSync(temporary);
      } catch { /* Keep the original outcome. */ }
    }
  }
}
