# Organisation floor (managed policy)

An organisation floor is a short signed file an administrator installs on a machine. It sets limits that every AMC
workspace on that machine must stay inside. A workspace can make its own rules stricter, but it cannot make them
looser than the floor.

Why it exists: a workspace signs its own settings with its own keys. Anyone who can make a new folder, run
`amc init` and sign a permissive `tools.yaml` could otherwise give an agent any tool, model or shell. The floor lives
outside every workspace, in a system folder only root can change, so a person or an agent working as an ordinary
user cannot remove or loosen it.

## Where it lives

| Platform | Folder |
|---|---|
| macOS | `/Library/Application Support/AMC/managed/` |
| Linux | `/etc/amc/managed/` |
| Windows | none in this version (see "Limits") |

The folder is fixed: no AMC setting, flag or AMC environment variable moves it. (Whoever controls how AMC itself is
started can still change what runs; see "Limits".) It holds two files:

- `managed-roots.json`, the key pin: which organisation keys may sign the policy, and how many must.
- `managed-policy.json`, the signed policy.

AMC uses the folder only when the folder, both files and every folder above it are owned by root and not writable by
group or others, when neither file nor the folder is a symbolic link, and when the person running AMC cannot write
them by another route (such as a macOS access-control entry). These are the same checks `sudo` makes on its own files.

## File format

The key pin:

```json
{ "type": "amc.managed-roots", "version": 1, "roots": ["<64-hex key id>"], "threshold": 1 }
```

A key id is the SHA-256 of the key's public PEM text, as `amc managed sign` prints it. `threshold` is how many of the
listed keys must have signed the policy.

The signed policy (the values are an example):

```json
{
  "policy": {
    "type": "amc.managed-policy", "version": 1, "policyId": "acme-eng", "sequence": 7,
    "issuedAt": "2026-12-01T00:00:00Z", "expiresAt": "2027-03-01T00:00:00Z",
    "floor": {
      "tools":       { "deny": ["web_fetch"], "allowOnly": ["fs.read", "fs.edit", "bash", "mcp:crm/lookup"], "shellEgress": false },
      "execute":     { "denyClasses": ["DEPLOY", "FINANCIAL"] },
      "approvals":   { "requiredClasses": ["WRITE_HIGH", "NETWORK_EXTERNAL"] },
      "models":      { "allow": [{ "provider": "anthropic", "origins": ["https://api.anthropic.com"], "models": ["claude-*"] }] },
      "shell":       { "allowUnconfined": false },
      "extensions":  { "workspaceCommandHooks": false, "workspaceMcpServers": false, "mcpSampling": false },
      "signing":     { "required": true },
      "folderTrust": { "requirePersonConsent": true }
    }
  },
  "signatures": [{ "keyId": "<64 hex>", "publicKeyPem": "<SPKI PEM>", "signature": "<base64>" }]
}
```

Every section of `floor` is optional. An absent section sets no limit except for MCP sampling, which requires the
floor to set `extensions.mcpSampling: true`. `expiresAt` is optional too. Each signature covers a fixed tag and the
SHA-256 of the policy in canonical JSON. Organisation keys are Ed25519.

What each setting does:

| Setting | Effect |
|---|---|
| `tools.deny` | These tools never run. |
| `tools.allowOnly` | Only these tools run. A tool that is not built into AMC runs only when it is named here in full. |
| `tools.shellEgress: false` | The native shell is refused while this workspace's signed `bash` entry grants any network host, and the unconfined-shell opt-in is refused (an unconfined shell has the network). |
| `execute.denyClasses` | No tool in these action classes runs for real. |
| `approvals.requiredClasses` | A tool in these classes runs only after a person approves it. An execution ticket does not count, and `--approval-exception` cannot be used. |
| `models.allow` | A model request goes out only to a listed provider, at a listed address, for a model that matches a listed pattern. |
| `shell.allowUnconfined: false` | `--unsafe-unconfined-shell` (and Studio's matching setting) is refused; the shell is not offered. |
| `extensions.workspaceCommandHooks: false` | The folder's command hooks (`.amc/hooks.json`) do not run at all; the session says so once, on the terminal and in its evidence. |
| `extensions.workspaceMcpServers: false` | No MCP server is started or connected, whether the folder, the person's home settings or a `--mcp-config` names it, local (stdio) or remote; a session that asks for one is refused with the reason, so none of its tools exist. |
| `extensions.mcpSampling` | With a floor installed, only `true` permits MCP servers to request model calls. An absent key, `false`, or a refused floor disables sampling while other allowed MCP operations stay available. The per-server signature and human approval requirements still apply. |
| `extensions.unreviewedSkills: false` | Only signed skills load (a skill signed by a key this machine's trust list admits). Reviewed skills and the skills in AMC's own folders that otherwise load unreviewed stay listed but do not load. An older AMC that does not know this setting refuses the whole floor. See NATIVE_SKILLS.md. |
| `signing.required: true` | A native session cannot start with `AMC_NO_SIGN=1`. |
| `folderTrust.requirePersonConsent: true` | Keys made on this machine no longer trust a folder by themselves. A person must trust it with `amc trust workspace` or `--trust-workspace`. `AMC_TRUST_WORKSPACE=1` does not count, and neither does a process that carries an AI-agent marker or a workspace in agent mode. |

How tools are named. A built-in tool is named by its built-in name (`fs.read`, `bash`, `web_fetch`). Its class is the
one built into AMC, never the class a workspace's `tools.yaml` gives it. An MCP tool is named `mcp:<server id>/<tool
name>`, with the tool's own name as the server lists it (on the native agent AMC resolves its internal
`mcp_<id>_<hash>` label back to these two). Any other tool declared in `tools.yaml` (ToolHub and hook control use
these, for example `process.spawn`) is named `toolhub:<name>`. Code Mode's `run_code` is one of these: a floor with a
`tools` section that should keep Code Mode lists `toolhub:run_code` in `allowOnly`, for example
`"allowOnly": ["fs.read", "fs.edit", "toolhub:run_code"]` (each call the program makes is still checked on its own).

While the floor has a `tools` or `execute` section, a tool that is not built in runs only when `tools.allowOnly` names
it in full. Naming it is the organisation's grant: class rules do not look inside a tool that is not built in, because
only its declared class is known, except that a declared class the floor denies still denies. While the floor lists any
approval class, every call to a tool that is not built in needs a person's approval, whatever class it declares.

The MCP server id is a label the workspace chooses on every plane, so `allowOnly` for an MCP tool is a grant by label,
not by the server's command or address. Pinning a server by its command or URL is planned for a later version; a strict
floor sets `extensions.workspaceMcpServers: false`.

Model patterns are matched exactly, with capital letters counted: `*` stands for a run of letters, digits and
`. _ : @ -` only (never `/`, `%`, `?`, `#` or a line break). A pattern with any other character refuses the floor.
The address is the request's own origin (scheme, host and port), worked out from the route AMC is about to use.

## Installing it (a person or MDM)

AMC never runs `sudo` and has no install command. An administrator, or a device-management tool such as Jamf, Kandji,
Intune, Ansible, Puppet or a base image, installs the two files.

On macOS:

```sh
sudo install -d -o root -g wheel -m 0755 "/Library/Application Support/AMC/managed"
sudo install -o root -g wheel -m 0644 managed-roots.json "/Library/Application Support/AMC/managed/managed-roots.json"
sudo install -o root -g wheel -m 0644 managed-policy.json "/Library/Application Support/AMC/managed/managed-policy.json"
```

On Linux:

```sh
sudo install -d -o root -g root -m 0755 /etc/amc/managed
sudo install -o root -g root -m 0644 managed-roots.json /etc/amc/managed/managed-roots.json
sudo install -o root -g root -m 0644 managed-policy.json /etc/amc/managed/managed-policy.json
```

In a container image, copy both files in as root and run AMC as a user that is not root. In CI, put them in the
runner image, or install them in a privileged step before the job runs as an ordinary user.

To remove the floor, an administrator deletes both files (or the folder).

## Writing and checking a policy

The administrator keeps the policy in the organisation's own repository and signs it on their own machine:

```sh
amc managed sign policy.json --key org-key.pem --out managed-policy.json
amc managed verify managed-policy.json --roots managed-roots.json
```

`amc managed verify` checks the signatures, the threshold and the dates before the file is installed. Without a pin
file, `--root <key id>` (repeatable) and `--threshold <n>` give the keys directly.

On any machine, `amc managed show` prints the floor in force, when it was issued and expires, the file's SHA-256 and
signers, and for each setting the organisation's value, this workspace's own value and whether the floor is stricter.
`amc managed show --json` prints the same as JSON.

## Changing keys (rotation)

There is no separate rotation chain: whoever can write the root-owned folder is the authority.

1. Sign the policy with the old key and the new key:
   `amc managed sign policy.json --key new.pem --out both.json --add-to old-signed.json`.
2. Install a pin that lists both keys, then the policy signed by both.
3. Later, install a pin that lists only the new key.

`sequence` is recorded in the evidence for people to read. AMC does not refuse a lower number; only root can put an
older file back.

## When the floor cannot be used

| What AMC finds | Result |
|---|---|
| No folder | No floor: everything behaves as it did before this feature. |
| A root-owned folder with neither file | No floor. Removing both files needs root, so this is an administrator's uninstall. |
| A folder on the way cannot be searched (a permission error) | Refused. A hidden folder never reads as "no floor". |
| The folder or a file is not root's, is writable by group, others or this user, or is a symbolic link | Refused, naming the path. |
| A pin but no policy, or a policy but no pin | Refused. |
| A signature that does not verify, or fewer pinned signatures than the threshold | Refused, naming the key ids. |
| `expiresAt` has passed | Refused until a fresh policy arrives. Leave `expiresAt` out if stopping work on expiry is not wanted. |
| `issuedAt` more than five minutes ahead of this machine's clock | Refused as not yet valid. |
| An unknown field, or a newer policy version than this AMC knows | Refused: update AMC. |
| Malformed JSON, a repeated key or `__proto__` | Refused. |

While the floor is refused, AMC starts no native session, runs no governed tool call, starts no command hook or MCP
server, and sends no model request from the native agent or the bound commands listed below. These
still work, so a person can see what is wrong and keep their records: `amc managed show`, `amc managed verify`,
`amc session show`, `amc agent-loop verify`, `amc verify` and export.

The floor is read again at every decision, so a floor installed, changed or removed while a session is open applies
from the next tool call or model request. Two things are decided when a session starts: which shell it has (a floor
that forbids the unconfined shell also stops an already-offered unconfined shell at its next call) and which command
hooks and MCP servers it composed (a floor that turns them off applies to the next session).

## What the floor covers

Bound:

- the native agent on every surface (CLI, Studio, ACP, SDK), including in-process sub-agents: every tool call goes
  through the `managed-floor` check, placed right after the compiled-policy check;
- ToolHub intents and hook control for Claude Code, Codex, Gemini CLI and pi (the same check in the shared governed-call
  decision), including the approval classes;
- native model requests: before the signed request header, again at dispatch, and on every fallback route (a fallback
  the floor does not list is passed over for the next one);
- MCP sampling requires `extensions.mcpSampling: true` when a floor is installed. `extensions.workspaceMcpServers: false`
  disables all MCP. A permitted sampling call still follows `models.allow` on the session's pinned model route.
- session start (refused floor, `signing.required`), the unconfined-shell opt-in, folder consent and
  `--approval-exception`;
- foreign sub-agents (`claude -p`, `codex exec` as a delegate): not started while a floor is installed, because their
  own tools are outside it;
- with `extensions` set to false: the folder's command hooks and every MCP server; and in any case a call the floor
  denies never reaches a hook, so no hook sees its arguments;
- commands that call a model themselves: the faithfulness judge, the steer race, model listing, and everything built on
  the evaluation API client (the hallucination judge, the red-team attacker).

Not bound in this version:

- gateway model routing for foreign agents (leases), the bridge router, and the demo run (which talks to the local
  gateway);
- without an `extensions` section: the folder's command hooks and MCP servers. Both are code the workspace chooses and
  both run outside the floor (a hook as an ordinary process with the network; an MCP server as its own process from the
  moment it is mounted). Set `extensions` to false for a strict floor;
- the kernel tool service, which no host composes;
- a foreign harness's own tools outside AMC's hooks;
- an SDK program that supplies its own approval answerer: AMC records which answerer approved, but cannot tell a
  person from a program there;
- budgets, approval quorums and time limits, run-integrity, trust-tier and evidence floors, retention, residency,
  required hooks and firewall mode. These read values the workspace signs with its own key, so a floor over them
  would only hold for an honest workspace. They are planned for a later version and will be labelled that way.

## Evidence

Each effective-policy receipt a native session writes records the floor it claimed: `managedFloor` with the policy
id, sequence, the SHA-256 of the signed file and the signer key ids (or `null` with no floor). With no floor a receipt
differs from one written before this feature in two ways only: `managedFloor: null` and the `managed-floor` guard label.
A floor that changes during a session writes a new receipt. A session also writes one `MANAGED_FLOOR` row when its
composition is recorded, so a session that makes no tool call still names its floor. `amc agent-loop verify` prints one line, `managed floor`, listing the floors the
session's receipts name, or "no managed floor recorded". Receipts written before this feature read as none.

A refused tool call carries the reason, starting `managed-floor:` and naming the setting and policy, for example
`managed-floor: tools.deny names web_fetch (acme-eng #7)`. A refused model request is signed into the session and
`amc session show` says which model and why.

The receipt shows which floor the run claimed, not proof that it was enforced. The row is as trustworthy as the
workspace key that signed it. An auditor can check offline that the claimed policy was signed by the organisation:
hash the policy file they hold and compare it with the recorded SHA-256, then run `amc managed verify` on it.

## Limits

- **An agent running as root** (common in containers) can change or remove the floor. Run AMC as an ordinary user.
- **Linux user namespaces**: a process that can make a user namespace in which it appears as root may be able to
  present a different file tree to AMC. Lock namespaces down where that matters.
- **An older AMC**, for example one started with `npx`, does not know the floor and ignores it. Its receipts have no
  `managedFloor`, which an auditor can see. Control the installed binary through MDM.
- **Windows**: no organisation folder in this version.
- **Whoever controls how AMC starts**: a same-user process that sets `NODE_OPTIONS`, a Node loader or import flag, CA
  certificate or proxy variables, or runs a patched or older AMC binary, is outside the floor. The floor binds an
  unmodified AMC started normally. MDM should control the installed binary and the environment it runs with.
- **Same-user programs posing as a person**: folder consent under `requirePersonConsent` is only as strong as AMC's
  agent detection (environment markers and agent mode). A program that hides those markers passes as a person.
- The floor shows what AMC was told to enforce. It does not make any agent safe or correct.

See also: [Enterprise rollout](ENTERPRISE.md), [Harness record](HARNESS_RECORD.md) (each session names the floor's rules it ran under), and in the repository `docs/WORKSPACE_TRUST.md` and `docs/TRUST_LIST.md`.
