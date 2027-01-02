import { execFile } from "node:child_process";
import { amcCliScriptPath } from "../adapters/hookConfig.js";
import { workspaceScope } from "../keys/highWater.js";
import { quietly } from "../net/companyNetwork.js";
import { vaultExists } from "../vault/vault.js";
import { folderIsThere, folderState } from "../workspaces/knownFolders.js";
import { folderList, knownFolders, mayDecide, type FolderList } from "./folderTrust.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "./localOwner.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";
import { portsIfDefaultBusy } from "./studioLifecycle.js";

export const NOT_STARTED = "Nothing was started.";
const starting = new Set<string>();
const LONGEST = 120_000;

/**
 * What the AMC of another folder gets from this one: the person's own place on this computer and the way to the network.
 * Never a password, a key of an AI company, a port or a setting of this folder.
 */
const PASSED_ON = /^(?:HOME|USER|LOGNAME|SHELL|PATH|PATHEXT|TMPDIR|TMP|TEMP|TZ|LANG|LC_[A-Z]+|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|(?:HTTPS?|NO|ALL)_PROXY|NODE_USE_ENV_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|AMC_HOME|AMC_VAULT_REMEMBER|AMC_VAULT_REMEMBER_FILE)$/i;

/** `amc up` in the folder, with nobody at a terminal: it opens the vault with the password that this computer remembers, or it stops. */
function up(folder: string, ports: Awaited<ReturnType<typeof portsIfDefaultBusy>>): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name))), ...ports };
  // What it prints stays unread: it belongs to the other folder.
  return new Promise(done => {
    execFile(process.execPath, [...quietly(env), amcCliScriptPath("observe"), "up", "--no-baseline"], { cwd: folder, env, timeout: LONGEST, maxBuffer: 1024 * 1024 }, error => done(error === null)).stdin?.end();
  });
}

/** Starts AMC in another folder of the list. Its own rules, people and records count there, and a person signs in there. */
export async function startFolder(workspace: string, { id, password }: { readonly id: string; readonly password: string }, owner: LocalOwner, current: () => boolean): Promise<FolderList | null> {
  const ready = (): string => {
    mayDecide(workspace);
    if (process.env.AMC_STUDIO_DESKTOP === "1") throw new StepRefusal(409, "FOLDER_APP", `In the app, choose File, then Open Folder. ${NOT_STARTED}`);
    const folder = knownFolders(workspace).folders.find(one => one.id === id);
    if (folder === undefined || folder.here || !folderIsThere(folder.path) || workspaceScope(folder.path) !== id) throw changedMeanwhile("FOLDER_MOVED");
    if (!vaultExists(folder.path)) throw new StepRefusal(409, "FOLDER_NOT_SET_UP", `AMC is not set up in this folder yet. Go there in a terminal and type amc. ${NOT_STARTED}`);
    return folder.path;
  };
  ready(); // what stands in the way costs no try
  if (starting.has(id)) throw new StepRefusal(409, "FOLDER_STARTING", "AMC is already starting there. Wait a moment.");
  starting.add(id);
  try {
    await owner.confirm(password, { about: "a folder to start", nothing: NOT_STARTED });
    if (!current()) return null;
    const path = ready();
    if ((await folderState(path)).state === "stopped") {
      const ports = await portsIfDefaultBusy();
      if (!current()) return null;
      ready();
      await writeStudioAuditEventAsync({ workspace, auditType: "FOLDER_AMC_STARTED", severity: "MEDIUM", payload: { by: "page", user: owner.userId, username: owner.username, folder: id } });
      if (!current()) return null;
      const started = await up(ready(), ports), now = await folderState(path);
      if (!started || now.state !== "running") throw new StepRefusal(409, "FOLDER_NOT_STARTED",
        `AMC did not start there. It may need the vault password of that folder, and this page does not ask for it. ${now.command === null ? "Go to that folder in a terminal and type amc." : "Type the line under its name in a terminal."}`);
    }
    const list = await folderList(workspace);
    return current() ? list : null;
  } finally { starting.delete(id); }
}
