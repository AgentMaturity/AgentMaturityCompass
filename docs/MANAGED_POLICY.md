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

Every section of `floor` is optional. An absent section sets no limit, with two exceptions: MCP sampling requires the
floor to set `extensions.mcpSampling: true`, and in a regulated project an AI gets the lines a person wrote about
themselves only when the floor sets `person.aboutYou: true`. `expiresAt` is optional too. Each signature covers a fixed
tag and the SHA-256 of the policy in canonical JSON. Organisation keys are Ed25519.

What each setting does:

| Setting | Effect |
|---|---|
| `message.text`, `message.contact` | One line of your organisation, and whom to ask (up to 500 and 200 characters). See "What people see" below. |
| `tools.deny` | These tools never run. |
| `tools.allowOnly` | Only these tools run. A tool that is not built into AMC runs only when it is named here in full. |
| `tools.shellEgress: false` | The native shell is refused while this workspace's signed `bash` entry grants any network host, and the unconfined-shell opt-in is refused (an unconfined shell has the network). |
| `execute.denyClasses` | No tool in these action classes runs for real. |
| `approvals.requiredClasses` | A tool in these classes runs only after a person approves it. An execution ticket does not count, and `--approval-exception` cannot be used. |
| `models.allow` | A model request that AMC sends itself, or forwards through the gateway's routes, goes out only to a listed provider, at a listed address, for a model that matches a listed pattern. The gateway's forward proxy does not open a model provider's host while it is set (see the list of what is bound, below). |
| `models.nonModelPaths` | Optional, with `models.allow`. Path prefixes (such as `/v1/models`) that the gateway forwards without the model check, for endpoints that are not model calls. The header check still applies. Default: none, so every request that is not a listed model call is refused. |
| `models.proxyTraffic` | Optional, with `models.allow`. `refuse-provider-hosts` (the default) makes the gateway's forward proxy refuse known model-provider hosts and the hosts of the origins in `models.allow`; `refuse-all` makes it refuse every host. |
| `thinking.highest` | `low`, `medium`, `high` or `xhigh`. No AI on this machine is asked to think harder than this. The lower one of this and the workspace's own value counts ([The highest level that an owner allows](NATIVE_PROVIDERS.md#the-highest-level-that-an-owner-allows)). It cannot limit an AI whose level AMC cannot set. An older AMC that does not know this setting refuses the whole floor. |
| `shell.allowUnconfined: false` | `--unsafe-unconfined-shell` (and Studio's matching setting) is refused; the shell is not offered. |
| `extensions.workspaceCommandHooks: false` | The folder's command hooks (`.amc/hooks.json`) do not run at all; the session says so once, on the terminal and in its evidence. |
| `extensions.workspaceMcpServers: false` | No MCP server is started or connected, whether the folder, the person's home settings or a `--mcp-config` names it, local (stdio) or remote; a session that asks for one is refused with the reason, so none of its tools exist. |
| `extensions.onlyMcpServers` | Only these MCP servers start or are called. See "Only these tool servers" below. An older AMC that does not know this setting refuses the whole floor, so update AMC everywhere before you use it. |
| `extensions.mcpSampling` | With a floor installed, only `true` permits MCP servers to request model calls. An absent key, `false`, or a refused floor disables sampling while other allowed MCP operations stay available. The per-server signature and human approval requirements still apply. |
| `extensions.unreviewedSkills: false` | Only signed skills load (a skill signed by a key this machine's trust list admits). Reviewed skills and the skills in AMC's own folders that otherwise load unreviewed stay listed but do not load. An older AMC that does not know this setting refuses the whole floor. See NATIVE_SKILLS.md. |
| `person.aboutYou` | What a person told AMC about themselves ([About you](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/ABOUT_YOU.md)). `false` keeps it from every AI on this machine. `true` also lets a regulated project use it, where it is off otherwise. Absent, an ordinary project uses it and a regulated project does not. A person can still read and delete their lines. An older AMC that does not know this setting refuses the whole floor. |
| `person.settings` | Fixes personal settings for everybody on this machine, by name: `{"chat.effort": "low"}` ([list of settings](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/SETTINGS_LIST.md)). Nobody can change a fixed setting on the page, in the terminal or for one chat. A name or a value that this AMC does not know has no effect. An older AMC that does not know this section refuses the whole floor. |
| `person.startSettings` | What the same settings begin with for everybody on this machine who has an account or works in a terminal: `{"chat.effort": "high", "limit.month-usd": 50}`. A person can change each one, and **Put back** goes to your value again. A new chat records the value it began with, so a later change of this file changes no chat that is open. `person.settings` wins over it. A start value never makes AMC less careful than AMC is by itself: a switch that sends words to a company, a larger number of steps or a longer sign-in does not count. AMC leaves such a value out, and also one that it does not know. `amc doctor` names them. An older AMC that does not know this section refuses the whole floor, so update AMC everywhere before you use it. |
| `person.textForEveryAi` | One text for every AI on this machine, up to 8,000 characters in as many lines as you like. See "A text for every AI" below. An older AMC that does not know this setting refuses the whole floor, so update AMC everywhere before you use it. |
| `signing.required: true` | A native session cannot start with `AMC_NO_SIGN=1`. |
| `folderTrust.requirePersonConsent: true` | Keys made on this machine no longer trust a folder by themselves. A person must trust it with `amc trust workspace` or `--trust-workspace`. `AMC_TRUST_WORKSPACE=1` does not count, and neither does a process that carries an AI-agent marker or a workspace in agent mode. |
| `tools.shellEgressHosts` | The native shell may reach only these network hosts. A host the workspace's signed `bash` entry grants is kept only when this list names it in exactly the same spelling; the rest are dropped, and with none left the shell has no network. The unconfined-shell opt-in is refused while this list is set. |
| `residency.rules` | Residency rules every egress check adds to the workspace's own (see "Residency" below). |
| `firewall.mode` | The runtime firewall runs at least in this mode (`observe`, then `warn`, then `block`, from least to most strict). The stricter of this and the workspace's own mode wins, and a workspace that turned its firewall off has it on. A workspace with no firewall policy has every bridge request blocked until it signs one (a tool call is already blocked without one). |
| `sessions.startAuthentication` | Only `full`: every SQLite session start on this machine authenticates the whole existing history, instead of only the rows after this machine's verified mark ([SESSION_RESUME.md](SESSION_RESUME.md), "Session start authentication"). A workspace cannot lower it. Removing the field from the floor is like removing any other v1 field: only a newly signed policy that root installs can do it, and AMC does not compare it with the policy it replaces. |
| `issuance.requireHeadAnchor`, `issuance.requireSealCheck` | Every issuer on this machine (audit packet, binder, session proof and anchor, bundle export, certificates, reports labelled verified) requires the check `--require-head-anchor` or `--require-seal-check` makes on the verify commands, and refuses or labels its artefact not verified, naming the check, when it cannot be made. A workspace can add these in its signed `.amc/amc.config.yaml` (`issuance:`), never remove them ([EVIDENCE_TRUST.md](EVIDENCE_TRUST.md), "What issuers verify"). |
| `requiredHooks` | Hooks that run in every native session (see "Required hooks" below). |
| `actionPolicy` | Honest-workspace only. Raises every Action Policy rule's run-integrity and trust-tier floors, and adds or raises its maturity and assurance gates. |
| `approvalQuorum` | Honest-workspace only. A new approval request in a listed class needs at least `minApprovals` people, from distinct users for the classes in `requireDistinctUsersFor`, and stays open at most `maxTtlMinutes`. |
| `retention.minimumDays` | Honest-workspace only. Records of each class (`logs`, `payloads`, `receipts`, `evidence_events`) are kept at least this many days before pruning or log rotation. |

The settings added in the second version, as an example:

```json
"floor": {
  "tools":          { "shellEgressHosts": ["registry.npmjs.org", "pypi.org"] },
  "residency":      { "rules": [{ "ruleId": "eu-personal-data", "controlId": "org-res-1",
                      "appliesTo": { "dataClasses": ["personal"], "jurisdictions": ["EU"] },
                      "allowedJurisdictions": ["EU"], "acceptsTransferBasis": false }] },
  "firewall":       { "mode": "block" },
  "requiredHooks":  { "PreToolUse": [{ "matcher": "bash|web_fetch", "command": "/usr/local/libexec/acme-amc-guard", "timeout": 10 }] },
  "actionPolicy":   { "requireRunIntegrityAtLeast": 0.8, "requireTrustTierAtLeast": "OBSERVED" },
  "approvalQuorum": { "minApprovals": { "DEPLOY": 2 }, "requireDistinctUsersFor": ["DEPLOY"], "maxTtlMinutes": 30 },
  "retention":      { "minimumDays": { "logs": 183, "receipts": 2190 } }
}
```

### Honest-workspace only

Some settings raise a value the workspace signs with its own key: `actionPolicy`, `approvalQuorum` and `retention`.
They are labelled **honest-workspace only** here, in the schema and in `amc managed show`. The stricter of the
organisation's value and the workspace's value wins at every decision, so a workspace that has not been tampered with
cannot go below the floor by editing and re-signing a file. But the decision still reads the workspace's own signed
files and records: someone who holds the workspace key, or can delete those files, can get around these settings in
ways the floor cannot see. Treat them as a guard for honest teams, not as protection against a person or agent who
controls the workspace. The other settings rest only on the root-owned floor and AMC's own code.

Notes on each:

- `actionPolicy`: merged into the policy every plane checks (native agent, ToolHub, governor reports). When the floor
  is what makes a decision stricter, the decision's first reason starts `managed-floor:` and names the setting. When the
  floor adds or raises maturity or assurance gates, every gate of that rule must pass (the rule's own evidence logic,
  which can let one gate stand in for another, is set aside). A rule with `executeOnApproval` still lets a person's
  approval stand in for this missing evidence, as it does for the workspace's own floors. A refused floor denies every
  decision.
- `approvalQuorum`: applied when an approval request is created, after A4's own floors; the TTL cap is applied last.
  The signed request records the raised count and time limit, but a later "approvals missing" message does not say
  the floor raised them. A4 gate requests and data-subject erasure approvals have their own rules and are not covered.
  A refused floor stops new approval requests.
- `retention.minimumDays`: joins the regime minimums from the compiled plan. Signing an ops policy that prunes sooner,
  the retention run, log rotation and the A4 memory policy are refused, naming the organisation floor; data-subject
  erasure keeps such records (a retention conflict). A refused floor refuses them all.

### Residency

`residency.rules` have the same shape as rules in the workspace's destination registry
(`.amc/residency/destinations.yaml`). Rules are conjunctive, so adding the floor's rules can only add refusals. A
floor rule's id appears as `managed-floor:<ruleId>` in a block, so the refusal names the organisation floor.

Where each destination is and which data classes and jurisdictions a session handles are still the workspace's own
signed declarations; the floor cannot check them. With a compiled plan, the workspace's declared data classes and
jurisdictions choose which floor rules apply, so this part of residency also rests on the workspace's honesty. With no registry, the floor's rules apply to every destination and
every destination is unregistered, so every model request and other checked egress is blocked, and a new session is
refused because its storage destination is not declared. A workspace on such a machine needs a signed destination
registry that declares its destinations and storage. A refused floor blocks every checked egress.

### Required hooks

`requiredHooks` lists commands for the three events that can refuse: `PreToolUse`, `UserPromptSubmit` and
`PermissionRequest`. They follow AMC's command-hook rules: a hook sees the same JSON a folder hook sees, can deny, and
can never allow or change a call. They run in every native session, in sub-agents too, before the folder's own hooks,
whatever folder trust or `extensions.workspaceCommandHooks` say; a workspace cannot turn them off.

Each command is one absolute program path, with no arguments. Before every run AMC checks the path exactly as written:
every folder on it must be a real folder (no symbolic links, so `/tmp`, `/var` and `/etc` on macOS do not qualify)
owned by root and not writable by group, others or the person running AMC, and the program must be a plain file (not a
link) with the same owner and mode rules. AMC then runs that same path. Between the check and the start only root can
change anything on that path. If
the check fails for any listed program, every prompt, and every tool call or permission question one of the
organisation's hooks matches, is denied (not only the events that program is listed for). If the program fails or
times out, the event is denied. The decision and the evidence row name the
organisation floor. A refused floor denies every one of these events.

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
not by the server's command or address. `extensions.onlyMcpServers` pins the servers by their address or command (see "Only
these tool servers"); a strict floor sets `extensions.workspaceMcpServers: false`.

Model patterns are matched exactly, with capital letters counted: `*` stands for a run of letters, digits and
`. _ : @ -` only (never `/`, `%`, `?`, `#` or a line break). A pattern with any other character refuses the floor.
The address is the request's own origin (scheme, host and port), worked out from the route AMC is about to use.

### Only these tool servers

`extensions.onlyMcpServers` names each MCP server by what it is, not by the name that a person gave it:

```json
"extensions": { "onlyMcpServers": [
  { "url": "https://tools.example.org/mcp" },
  { "command": "/usr/local/libexec/example-crm-mcp", "args": ["--read-only"], "env": ["CRM_TOKEN"] }
] }
```

- `url` has to be the same address, with its path and its query. The scheme and the host may have capital letters.
- `command` and `args` have to be the same words in the same order. `env` lists the names of the values that the server may get.
  AMC refuses a server that would get another one, because a value can change what a program does.
- Give the full path of a program in a folder that only root can change. AMC compares the words, not the content of the file. A
  short name such as `npx` is looked up in the `PATH` of the person, and a package that it fetches can be another one tomorrow.
- An empty list allows no server. `workspaceMcpServers: false` wins over the list.
- AMC checks each server before it starts or calls it, and again before it starts a stopped one anew. A refusal names the setting. A server that already runs in an open
  chat goes on until the chat ends.
- The list counts for the MCP servers that AMC itself uses. It does not reach what Claude Code, Codex or another program starts by itself.
- It says which servers may run. Which of their tools an AI may use stays with `tools` and the signed list of the workspace.

### What people see

With a floor installed, everybody who can open Settings, also without an account, finds "Rules of your organisation"
there, under "What an AI may do": one plain sentence for each setting of the floor, and with Pro the name of the setting, the
dates and the keys that signed. A personal setting that the floor fixed has a link to it. Without a floor the part does not
appear. When AMC cannot use the floor, the part says so and names `amc managed show`.

`message` puts a line of your organisation there, on Home and on the sign-in page:

```json
"message": { "text": "Example Company looks after this computer.", "contact": "help@example.org" }
```

- Everybody who reaches the sign-in page can read it, also without an account. Put nothing secret in it.
- It is shown as text. An address in it is not a link. Control characters, line breaks and marks that hide text or turn the
  direction of writing refuse the floor, and `amc managed sign` refuses to sign them.
- It comes from the signed floor only. When AMC cannot use the floor, no line is shown.
- An older AMC does not know `message` and refuses the whole floor, so no AI works there. Update AMC on every computer first.

### A text for every AI

`person.textForEveryAi` is what every AI on this machine should know about your organisation and its work:

```json
"person": { "textForEveryAi": "You work for Example Company.\nWrite in British English.\nNever name a customer in a commit message." }
```

- An AI of AMC gets it before the files of a folder and before what a person wrote about themselves: in a chat on the page or
  in the terminal, in a task that goes on after a person left, in a schedule, with `amc agent-loop run`, and as a helper.
  Nobody can pause it, leave it out or change it, and it goes along in a regulated project too.
- It is a text, not a rule. An AI can miss what it says. What must not happen belongs in `tools`, `execute` or `approvals`.
  The text never allows an action.
- Everybody with an account reads it word for word on "What this folder tells the AI", in `amc instructions`, and in "What was
  this AI told?" under each answer. It goes to the AI company that answers, and its words count toward the cost of every chat.
  Put nothing secret in it: `amc managed sign` refuses a text in which something looks like a key.
- A changed text counts from the next step of an AI on, in open chats too. The text of a floor that AMC cannot use goes to no AI.
- It does not reach: tests of AMC with a fixed text (evals, trials, the AI that grades), a request that AMC makes by itself such
  as the short form of a long chat, and other programs such as Claude Code or Codex.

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

## Writing a draft on a page

The page "Rules for an organisation" makes the unsigned policy file without writing JSON. With Pro switched on, an owner
opens it with **Settings**, **What an AI may do**, **Write a draft**, or finds it with Find.

1. The draft begins with the rules that are on this computer, with the next number, or empty. **Go on with a file** takes
   `policy.json` or a signed `managed-policy.json` instead. It does not check the signature.
2. Tick the rules, name AIs, tools, tool servers and programs, choose fixed settings and start values, and write the text
   for every AI. For each kind of action you can also say how many people have to say yes and whether each has to be another
   person. More parts say how long a question waits, what a person signs with the password, what an agent needs before it
   acts on its own, and how long records stay. Without its tick or number a rule is not in the file.
3. **Look at the draft** shows each rule in one sentence, what is new, changed or gone beside the rules on this computer,
   and what would change here: tools, tool servers, sites and AIs that stop, settings that get another value, a program
   that has to run but cannot, and kinds of action that need more yeses than now or more people than this workspace has.
4. **Save the draft as a file** gives you `policy.json` with your downloads.

A draft changes nothing. The page never signs, and AMC never writes into the folder of the administrator: the administrator
signs `policy.json` with `amc managed sign` and installs the result in the folder of the section before this one.

The two rules for the gateway, `models.proxyTraffic` and `models.nonModelPaths`, stand under "Only these AIs". Taking away
that tick takes them away too.

The page has no field for `residency.rules`, `actionPolicy.minEffectiveQuestionLevels` and
`actionPolicy.requireAssurancePacks`. When a file has them, the page names them and keeps them as they are. A tool server whose
command has a blank inside one word also needs the file. What the page says about this computer covers what AMC can see
there: another computer can have other tools, AIs and folders. It does not read which AIs run on this computer.

An older AMC refuses the whole file when it finds a field that it does not know, and then no AI works on that computer.
Update AMC on every computer before you install a policy with a new field.

The address of each AI is the one that this workspace uses. Where another workspace has an address of its own, name that
one in the file too. AMC asks OpenAI in two ways, as `openai` and `openai-responses`, and Google as `gemini` and
`gemini-audio`. A tick on the page writes both names. In a file that you write by hand, name both.

Everybody on a computer can read its rules. So the page offers no saved tool server that may have a key in its address or
command, warns about one that you type, and `amc managed sign` refuses a server with a key of a known shape.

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
server, and sends no model request from the native agent, the gateway or the bound commands listed below. The residency
check blocks every checked egress, the runtime firewall blocks, and no approval request, retention run or log rotation
goes ahead. These
still work, so a person can see what is wrong and keep their records: `amc managed show`, `amc managed verify`,
`amc session show`, `amc agent-loop verify`, `amc verify` and export.

The floor is read again at every decision, so a floor installed, changed or removed while a session is open applies
from the next tool call or model request. Two things are decided when a session starts: which shell it has (a floor
that forbids the unconfined shell also stops an already-offered unconfined shell at its next call) and which command
hooks and MCP servers it composed (a floor that turns them off applies to the next session), and which of the
organisation's required hooks it runs (the list is read when the session's tools are put together; whether each
program is still root's is checked before every run).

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
- what a person told AMC about themselves: `person.aboutYou` is read before each message of a chat, and with a refused
  floor no AI gets it;
- foreign sub-agents (`claude -p`, `codex exec` as a delegate): not started while a floor is installed, because their
  own tools are outside it;
- with `extensions` set to false: the folder's command hooks and every MCP server; and in any case a call the floor
  denies never reaches a hook, so no hook sees its arguments;
- commands that call a model themselves: the faithfulness judge, the steer race, model listing, and everything built on
  the evaluation API client (the hallucination judge, the red-team attacker);
- the gateway's HTTP forwarding. While `models.allow` is set:
  - only a provider's model-call endpoints are forwarded, as POST, read on the path after the upstream's own base
    path: chat, completions, embeddings and responses for OpenAI-style providers, messages for Anthropic, the
    generate, count and embed calls on a named model for Gemini and Vertex, invoke and converse on a named model for
    Bedrock, and an Azure deployment's chat, completions and embeddings. A provider label AMC does not know gets the
    OpenAI and Anthropic style endpoints only. Any other request, such as a batch, a file, an assistant, a thread, a
    run, Bedrock's asynchronous invoke or the old engines path, is refused with "this endpoint is not covered by the
    organisation's model list", unless its path is under `models.nonModelPaths`;
  - the model checked is the one the upstream will use: where the request address names it (Gemini and Vertex
    `models/<id>`, Bedrock `model/<id>/`, Azure `deployments/<id>`) that one, else the body's `model`. An address and
    body that name different models, or an address that names two, is refused;
  - the address is accepted only in plain form, checked first, on the bytes as written: each path segment holds only
    letters, digits and `. _ ~ @ : -`, with no `%` escape, `;`, `,`, `=` or other punctuation, no empty segment, no
    trailing slash, no `.` or `..` segment, no segment ending in a dot, and at most 1024 characters. A colon may sit
    only in the last segment (Gemini's `model:verb`) or, for Bedrock, in the model segment (`...-v1:0`), where the
    escaped form `%3A` the AWS SDK sends is also accepted and read as the colon. The address
    the gateway sends is the same one it checked. A query parameter whose name contains `model`, `deployment`,
    `engine` or `alias` is refused (Azure's `api-version` passes);
  - a path is exempt under `models.nonModelPaths` only when it is not a model-call endpoint shape for any provider, in
    any letter case, and lies under a listed prefix on whole segments;
  - the body must be JSON with each key once and must name a model. It may not carry any other top-level key whose
    name contains `model` (such as OpenRouter's `models` fallback list or `modelId`), nor `preset`, `route`,
    `provider`, `extra_body`, `engine` or `deployment` in any letter case, nor any key that is not plain ASCII. The one exception is Bedrock's `additionalModelRequestFields`
    and `additionalModelResponseFieldPaths` (inference settings for the model the address already names); a key inside
    such an object is still read, and `model` there is refused;
  - the model may not be a router or an alias that picks the model itself: `auto`, `openrouter/auto`, anything with
    `@preset`, or a value with a comma, a bar or a space (a fallback list that a `*` pattern would otherwise match);
  - only listed request headers are forwarded: the common ones (content type, length, accept, user agent, tracing),
    the official SDKs' own `x-stainless-...` telemetry headers by exact name, Node's fetch `sec-fetch-mode`, each provider's own (for example `anthropic-version`, `openai-organization`,
    OpenRouter's `http-referer` and `x-title`), and the credential and AMC headers the gateway removes or replaces
    itself. Hop-by-hop headers (`connection`, `keep-alive`, `te`, `transfer-encoding` and the like) are dropped. Any
    other header is refused by name; a routing gateway's configuration header (`x-portkey-*`, `x-litellm-*`,
    `helicone-*`) is refused as one, and so is any header whose name contains `model` or `deployment`.
  An Azure deployment name is the name the operator gave it, not necessarily the model behind it, so list such
  patterns with care;
- the gateway's forward proxy, plain requests and CONNECT tunnels: while `models.allow` is set it refuses known
  model-provider hosts (OpenAI, Anthropic, OpenRouter, Google's Gemini and Vertex hosts, Azure OpenAI and AI Services,
  Bedrock, xAI, Mistral, Groq, DeepSeek, Together, Fireworks, Cohere and Perplexity) and the hosts of the origins in
  `models.allow`, before any lookup, with an audit row. With `models.proxyTraffic: refuse-all` it refuses every host,
  and a floor that cannot be used refuses every proxied host;
- the native shell's network hosts, residency, the runtime firewall mode and required hooks;
- full session start authentication at every start;
- honest-workspace only: Action Policy floors, approval quorum and time limit, and retention minimums.

Not bound in this version:

- the gateway's forward proxy, beyond the host check above: it sees only the host of an encrypted connection, so a
  model provider reached through a host AMC does not know (a fronting proxy, a raw IP address, a provider not in the
  list) is not refused unless `models.proxyTraffic` is `refuse-all`;
- a provider that takes its model from a place the gateway's per-provider list does not name, on an endpoint that list
  covers. The list follows each provider's published API as AMC knows it; it was not checked against the live services;
- the bridge router, and the demo run
  (which talks to the local gateway, where it meets the gateway check);
- without an `extensions` section: the folder's command hooks and MCP servers. Both are code the workspace chooses and
  both run outside the floor (a hook as an ordinary process with the network; an MCP server as its own process from the
  moment it is mounted). Set `extensions` to false for a strict floor;
- the kernel tool service, which no host composes;
- a foreign harness's own tools outside AMC's hooks;
- an SDK program that supplies its own approval answerer: AMC records which answerer approved, but cannot tell a
  person from a program there;
- budgets: their limits are read in three places (status, native admission and experiments), an agent with no budget
  of its own would need a made-up one, and each refusal says its own words, so there is no single place to apply a
  floor and name it. Not built;
- an organisation evidence-logic expression: AMC evaluates one expression per rule, and combining two would need a new
  evaluator. Not built (a floor that adds gates already requires every gate to pass);
- when the floor drops a shell host, the shell's own "not allowed" message still tells the person to add the host to
  `tools.yaml`; it does not say the organisation floor removed it. `amc managed show` lists the floor's hosts;
- a runtime firewall decision lists only the rules that matched (its record format requires that); a tool call the
  firewall blocks says the floor's mode is in force, but the bridge's own block does not.

## Evidence

Each effective-policy receipt a native session writes records the floor it claimed: `managedFloor` with the policy
id, sequence, the SHA-256 of the signed file and the signer key ids (or `null` with no floor). With no floor a receipt
differs from one written before this feature in two ways only: `managedFloor: null` and the `managed-floor` guard label.
(The `agent-rules` label after it belongs to the rules of one agent, see `GOVERNOR.md`.)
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
- **Honest-workspace only** settings hold only while the workspace's own signed files and records are honest (see
  above).
- **Required hooks** are only as strong as the programs they run, and run with the person's rights.
- The floor shows what AMC was told to enforce. It does not make any agent safe or correct.

See also: [Enterprise rollout](ENTERPRISE.md), [Harness record](HARNESS_RECORD.md) (each session names the floor's rules it ran under), and in the repository `docs/WORKSPACE_TRUST.md` and `docs/TRUST_LIST.md`.
