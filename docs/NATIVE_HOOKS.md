# Native command hooks (`.amc/hooks.json`)

AMC's native loop runs operator-configured command hooks from `<workspace>/.amc/hooks.json` on every platform. The file uses Claude Code's `hooks.json` shape so a team can carry one file across harnesses, but the authority model is AMC's (decision D55): a hook observes, or denies on the three deny-capable events, and a `PermissionRequest` hook may also ask for a person's decision. It can never allow a call, rewrite arguments, add context, or reach past the signed approval gate, a guard, folder trust or the organisation floor. Signed executable extensions keep their own Linux-confined hook path (see [NATIVE_EXTENSIONS.md](NATIVE_EXTENSIONS.md)); the two run in the same pipeline and either can deny.

## File shape

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "fs.write|fs.edit|bash", "hooks": [{ "type": "command", "command": ["node", ".amc/hooks/guard.js"], "timeout": 5 }] }
    ],
    "PostToolUse": [{ "matcher": "mcp_github_*", "hooks": [{ "type": "command", "command": "node .amc/hooks/audit.js" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": ["node", ".amc/hooks/no-secrets.js"] }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": ["node", ".amc/hooks/notify.js"] }] }]
  }
}
```

- Events, all of which this build fires. Deny-capable: `PreToolUse`, `UserPromptSubmit`, `PermissionRequest`. Observe only: `PostToolUse`, `Stop`, `SessionStart`, `SessionEnd`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, `Notification`. The table under "Where it runs" says when each one fires.
- `type` is `command` only. `command` is an argv array, or a string split on whitespace. Nothing is shell-interpreted; there are no HTTP hooks.
- For `PreToolUse`, `PostToolUse` and `PermissionRequest` the matcher is compared with the tool name. For the other events it is compared with: the source (`startup` or `resume`) for `SessionStart`, the reason (`shutdown`) for `SessionEnd`, the trigger (`automatic` or `overflow`) for `PreCompact` and `PostCompact`, the agent definition's name (empty for a child without one) for `SubagentStart` and `SubagentStop`, and `permission_prompt` for `Notification`. `UserPromptSubmit` and `Stop` ignore the matcher.
- Matchers are exact AMC tool names (`fs.write`, `bash`, `skill.load`, `mcp_<server>_<hash>`), `|`-separated lists, or a trailing `*` prefix glob. Regular expressions are refused at load, so there is no pattern-matching surface. A Claude name such as `Write` loads but matches nothing; `hooks inspect` lists the built-in tools each matcher reaches and warns when a deny-capable matcher reaches none. A matcher that names `fs.read`, `ls` or `grep` also reaches `folder_read`, which reads, lists and searches in a folder beside this one that an owner opened.
- `timeout` is in seconds, 1 to 60 (default 10). At most 32 handlers, 64 KiB per file.
- A handler can carry four optional notes: `why` (the reason it exists, 1 to 500 characters), `source` (where it came from, such as `AGENTS.md:14` or an incident, 1 to 200), `removeWhen` (when it can be removed, 1 to 200) and `reviewBy` (a `YYYY-MM-DD` day by which a person should look at it again). They change nothing a hook does. `hooks inspect` shows them, and `amc doctor` warns when a `reviewBy` date has passed in a file this machine trusts. Any other key is refused, except the word for a switch (see "Switch a hook off"). Adding or editing a note changes the file's bytes, so accept the new trust value with `amc native-extension hooks trust --sha256 <value>`. An AMC build from before these notes refuses a file that uses them, and its deny-capable hooks then refuse every call, so add notes only after every machine that reads the file runs a build that knows them.

## Trust: the file runs only after you accept its trust value on this machine

A hooks.json is workspace content that causes commands to run with your rights. A signature made with the workspace's own keyset would not do, because AMC adopts an unseen keyset on first use and a cloned repository could sign its own hooks. So the file runs only after `amc native-extension hooks trust --sha256 <value>` recorded its **trust value** in this machine's AMC home (`$AMC_HOME/state/high-water.json`, outside every workspace). Any byte change needs a new acceptance.

Until it is accepted, the file is not ignored: `PreToolUse` and `UserPromptSubmit` deny every call with the reason, `PostToolUse` and `Stop` record a `HOOKS_UNTRUSTED` report. A guard you configured must not switch itself off because someone edited the file, and it does not switch itself off because someone deleted or renamed the file either: while this machine holds an acceptance for the workspace and the file is missing, deny-capable events deny with `is missing but this machine trusts a hooks file` until you restore the file or retire the acceptance with `amc native-extension hooks untrust`.

The command must use one of two forms:

- An absolute path to an executable outside the workspace, with no arguments. Bare executables and wrapper commands such as `env`, `nice`, `timeout` and `sudo` are refused.
- An interpreter (`node`, `nodejs`, `python`, `pypy`, `ruby`, `perl`, `sh`, `bash`, `zsh`, `dash`, `ksh` or a versioned name) followed by one existing `.amc/hooks/` file. Use its exact workspace-relative spelling and forward slashes. The interpreter can use an absolute path outside the workspace or a bare name resolved on external `PATH`. Optional script arguments may contain letters, digits, underscores, dots and hyphens and must start with a letter, digit or underscore. Interpreter flags, assignments, and extra file paths are refused.

The trust value binds the hooks.json digest to the digest of every regular file under `.amc/hooks/`, including local imports. When the tree is empty the trust value is the hooks.json digest. Symlinks, hard links, special files and files over 4 MiB are refused. The tree may hold at most 256 files.

**Review before you accept.** `hooks inspect` shows the handlers, each bound file and its digest, and the trust value. Before each spawn, AMC checks the bound tree again. If a file changed, the refusal names it and gives the new value to review and accept. The acceptance record under `$AMC_HOME/state/hooks-trusted/` helps new processes name a changed file. The trust value determines acceptance. In a folder that AMC set up, `hooks trust` and `hooks untrust` first write the signed row `HOOKS_DECIDED`. At a terminal AMC asks for the key when the vault is closed. When it stays closed, nothing changes.

**On a page.** Open **Hooks** in the console, under **All tools**. Only an owner who signed in at this computer sees it. It says each hook as a sentence, such as "Before the AI writes a file, AMC runs guard.js. It may refuse.", and shows every bound file whole. After a change it shows the lines that are different.

- **New hook** makes one without a file by hand. See "Make a hook by a form".
- **Trust it** accepts exactly the version on the page. **Stop trusting it** takes the acceptance back; while the file is there, AMC then refuses every action of an AI in this folder. Both ask for your password and leave a signed row, `HOOKS_DECIDED`, with the fingerprint and the file names.
- **Try it** runs one accepted hook with a made-up action and shows its answer, its time and what it wrote to its error output. The program really runs, with your rights. The row `HOOK_TRIED` is written before it starts.
- A hook that listens to a name that no tool of AMC has says so on its card, in `/hooks` and after a try, with AMC's own name where Claude Code's stands. It does not count as one that works.
- A sign that nobody can see, or that turns the direction of a line, stands in a program as its number, such as `[U+202E]`. When the files change while the page is open, the page says so on top.
- Hooks that your organisation requires stand below with a lock. The page also says when nothing runs because nobody trusted the folder, or because your organisation switched the hooks of folders off.

**In a chat on the page.** When a hook stops a step, the step says "A hook stopped it" and shows the words of the hook. It also says when the hook is one of yours for all folders. When AMC cannot use a whole hooks file as it is now, the step says whether it is the one of this folder or yours for all folders. When a hook refuses a question, a card says so and leads to the page Hooks.

**In the terminal chat.** `/hooks` says whether the hooks of the folder run, each hook as a sentence, and when a change counts. It decides nothing. **Read again** on the page reads the folder anew. When Claude Code or Codex has hooks for this folder that nobody took over, the first lines of a chat say so, because they do not run in AMC.

**Make a hook by a form.** Press **New hook**. Two hooks are ready:

- **Put each changed file in order** runs a program of yours on every file that an AI wrote with `fs.write`, `fs.edit` or `apply_patch`. AMC offers `gofmt`, `ruff`, `shfmt`, `clang-format` and `prettier` when it finds them on this computer, outside the folder. Nothing in the folder can make one of these load code: an AI could write such a file, and it would then run with your rights. Prettier takes the plain settings of your project (`.prettierrc`, its JSON and YAML forms, `package.json`, and `.editorconfig`). AMC reads them once, checks them and hands them over itself. An addition (plugin) that they name stays out. When they are a program, or say something for one folder only (`src/**`), the hook leaves the file as it is and says why. ESLint is missing because its settings are a program, and Black because its settings can move the store that it loads as Python objects. A program that only your project has can run as a check instead: inside the fence, after each answer that changed files. You set it on the page **What an AI may do**, under **Checks after a change**.
- **Keep the AI away from certain files** refuses an action that names one of your files or folders, such as `.env`, `*.pem` or `letters/private`. A name without a slash counts in every folder, one with a slash from the folder of the chat on. Upper and lower case count as the same. The names may hold the letters A to Z, digits, spaces and `. _ - @ + *`. It counts for every tool that opens, lists, searches or changes files, also in a folder beside this one that an owner opened, and in the copy of the folder that a chat works in. For `bash`, `job_start`, the terminal tools, the files of a skill and the tools of connected servers the hook looks for the name in what they are called with. Work for another AI program (`acp_delegate`) is refused, because that program opens files by itself. The hook does not see what a command, a program or a search in a whole folder reaches without naming it. To close a file for searches too, name it under **Secret files** on the page **What an AI may do**. A hook that you made with an earlier AMC looks at the same tools; only work for another AI program is still allowed there until you make the hook again.

With **Pro** you can also make one of your own: the moment, the tools, the seconds, and a script for `sh`, Node.js or Python, or the whole path of a program outside the folder. AMC refuses a program that stands in the folder, and it warns that a program could take its settings from there.

Before you type your password, the page shows exactly what AMC will write. After it, AMC writes the script, then `.amc/hooks.json`, and accepts exactly that version. The row is `HOOKS_DECIDED` with `madeBy: "form"`, the fingerprints and the file names. When something changed since you looked, nothing is written. A hooks file that somebody changed by hand has to be looked at first. When the folder has hooks that run and the new one brings a script, the chats that are open refuse every action until they start again, because AMC compares all files under `.amc/hooks/` before each step.

**Take over hooks from Claude Code and Codex.** The button **Take over hooks** reads `~/.claude/settings.json`, `.claude/settings.json` and `.claude/settings.local.json` in the folder, and `hooks.json` of Codex in `~/.codex` and in the folder. It does not open `config.toml` of Codex. Each hook gets one of three words: it fits, it fits with a change, or it does not fit, with the reason. The hooks of your home folder stand under **Yours, in all folders**, because they count in every folder there. Those of the folder stand under **Only in this folder**. You tick the ones you want in one of the two groups, read the exact files, and type your password. Then AMC copies the script into `.amc/hooks/`, puts the line into a small `sh` file beside it, writes `.amc/hooks.json` and trusts exactly this version. For your own ones these files stand in AMC's own folder, beside your other hooks for all folders. A hook that AMC has a copy of already says so. The files of the other program stay as they are, and nothing runs while AMC looks. The signed row is `HOOKS_IMPORTED`.

- The line runs in the folder, as it does there, with `CLAUDE_PROJECT_DIR` set. Tools get their names in AMC: `Edit` becomes `fs.edit|apply_patch`, `Bash` becomes `bash|job_start`, and `mcp__github__.*` becomes `mcp_github_*`.
- Such a hook has `"speaks": "claude-code"` or `"speaks": "codex"` in the file. It then gets the names that it knows (`Bash`, `file_path`, `old_string`) beside those of AMC, and AMC's own name of the tool in `amc_tool_name`. A hook of Claude Code runs once for each file of a patch, as `Edit` or `Write`, and one refusal refuses the whole patch. A hook of Codex gets every change of a file as `apply_patch`, with the patch in `command`. An AMC build from before this word refuses the file, and with it every action in the folder.
- These do not fit: a hook that asks a web address or an AI or runs in the background, a pattern for tools such as `Edit.*`, a script that reads `transcript_path` or needs files beside it, a file with a key in it, and a line that AMC cannot read to the end.
- A hook that starts a program out of the folder does not fit either, such as `npx prettier` or anything in `node_modules`: an AI could change that program, and it would run with your rights. The ready hook for changed files does the same with a program that stands outside. For a hook that ran after a change or after an answer, the card also leads to **Checks after a change**, where the program of the project runs inside the fence. AMC sees what stands in the line and in the script. What a script starts in a roundabout way it cannot see, so read it before you say yes.
- AMC refuses an action when a hook ends with a mistake, and when it answers with `updatedInput` or `additionalContext`.
- A hook of your home folder comes into this folder only when it takes a file from it, or starts a program that stands in a project: an AI that works there could change that program. The same goes where your hooks for all folders do not run, for example in a regulated project. There a copy for all folders does not count, so you can take the hook over for this folder too.
- **Take it back** sets the copies aside in `.amc/hooks-aside/` and restores the hooks file from before, as long as nobody changed the hooks since. The signed row is `HOOKS_IMPORT_UNDONE`.

**Switch a hook off.** Each hook has a switch on the page, and **All hooks off for now** stands below them. In a terminal, `amc native-extension hooks off PreToolUse:1` switches one off and `hooks on PreToolUse:1` switches it on again. `hooks inspect` shows the event and the number; without a name both count for all hooks of the folder. Each way needs a person and leaves a signed row, `HOOKS_SWITCHED`, with the trust value before and after. AMC writes `"off": true` at the hook, or `"allOff": true` at the top of the file, and accepts the new version for you. The words stand in the file only while something is off.

- Only a file that this machine trusts can be switched. Somebody who writes the word by hand gets a file that nobody trusts, and AMC refuses calls until a person accepts it.
- A hook keeps its number, its text and its notes while it is off. It needs no program then, so you can also switch off one whose program is gone.
- When a change counts: in the next chat. A chat on the page takes it when it goes on after a rest of 15 minutes, a chat in the terminal with the next question. A hook on `UserPromptSubmit` is read anew for every question, so it counts at once.
- An AMC build from before the switch refuses a file with one of these words, and with it every action in the folder.
- A hook that your organisation requires cannot be switched off here.

For the comparison, AMC keeps a copy of the accepted texts in `$AMC_HOME/state/hooks-trusted/`, readable for your user only: up to 256 KiB for a file and 1 MiB in all. It leaves out files that usually hold keys and files with a key in them. The copy decides nothing. For a version that you accepted before AMC kept texts, the page names the changed files.

`hooks trust` and `hooks untrust` refuse an AI agent's process, and so does the page. Its routes are `GET /api/v1/hooks`, `POST /api/v1/hooks/decision`, `POST /api/v1/hooks/switch`, `POST /api/v1/hooks/try`, `GET /api/v1/hooks/form`, `POST /api/v1/hooks/form` (shows what a form makes and writes nothing), `POST /api/v1/hooks/add`, `GET /api/v1/hooks/import` and `POST /api/v1/hooks/import/undo`.

Each hook starts in a private temporary directory. For an interpreter, AMC verifies and copies the accepted bytes into that directory before starting the process. The input's `cwd` and `AMC_WORKSPACE` still identify the actual workspace. The child `PATH` contains only absolute directories outside the workspace. Hooks run with your rights. External executables and code a hook explicitly loads outside the copied tree are the operator's responsibility.
```text
amc native-extension hooks inspect            # path, sha256, trust state, handlers, bound files and the trust value; runs nothing; warns when a
                                              # PreToolUse, PostToolUse or PermissionRequest matcher reaches no built-in tool
amc native-extension hooks trust --sha256 …   # accept exactly that trust value on this machine
amc native-extension hooks untrust            # retire this machine's acceptance
amc native-extension hooks test PreToolUse --tool fs.write   # run the matching handlers with a synthetic input
amc native-extension hooks test --cases hooks-cases.json      # check a file of expected outcomes; exit 1 on a mismatch, 2 on an invalid file
```

**Testing your hooks with a cases file.** `hooks test --cases <file>` reads a JSON file (at most 1 MiB) and runs each case through the same decision path the loop uses: the first denial wins, an input over 32 KiB is denied for a handler without `acceptTruncatedInput`, and the bound files are rechecked before each spawn. No evidence rows are written.

```json
{ "schemaVersion": 1, "cases": [
  { "id": "no-secrets", "event": "PreToolUse", "tool": "fs.write", "toolInput": { "path": "secret.txt", "content": "" },
    "expect": { "decision": "deny", "reason": "no secrets here" } },
  { "id": "notes-ok", "event": "PreToolUse", "tool": "fs.write", "toolInput": { "path": "notes.txt", "content": "" },
    "expect": { "decision": "allow" } }
] }
```

Each case has a unique `id`, an `event`, and for tool events an optional `tool` (default `fs.write`) and `toolInput`; `UserPromptSubmit` takes `prompt`, and `PermissionRequest` takes `gated` (default true, a person is about to be asked). `expect.decision` is `deny` or `allow` for `PreToolUse` and `UserPromptSubmit`, `deny`, `allow` or `ask` for `PermissionRequest`, and `observed` for every other event. `expect.reason`, only with `deny`, is compared exactly with the hook's reason, without the `hooks.json sha256 … <Event> #n:` prefix. An `observed` case fails when a matching hook fails as the loop would report it (a non-zero exit, a failed start, or an answer AMC refuses), unless the case declares `expect.exitCode` (0 to 255), in which case every matching hook must exit with exactly that code; a declared exit code of 0 is not the whole rule, since a hook that exits 0 with an answer AMC refuses still fails with `HOOK_FAILED`. A hook that timed out or was cancelled always fails its case. A case passes only when at least one handler matched it: a case no hook reached fails as `not_reached`, so a typo in a tool name cannot pass. To see which tools a matcher reaches, use `hooks inspect`.

The command exits 0 when every case passed, 1 when a case failed or reached no hook, and 2 when the file is invalid (nothing runs). `--json` prints `{ ok, status, cases: [{ id, event, status, mismatches, actual }] }`; the mismatch codes are `DECISION_MISMATCH`, `REASON_MISMATCH`, `HOOK_FAILED`, `EXIT_CODE_MISMATCH`, `HOOK_TERMINATED`, `HOOK_NOT_REACHED` and `EVENT_NOT_EMITTED`. For an `observed` case, `actual` carries the decision as the loop would record it (`observed`, or `failed` when a hook failed), the exit code and, for a hook that was stopped, `terminatedBy`; the text output prints it as `exit=`. `allow` means no workspace hook denied: the loop's own guards and any organisation-floor hooks are not exercised. A `PermissionRequest` case with `gated` true, or one a hook answers `ask`, also runs your `Notification` handlers, as the loop does. Results depend on this machine's trust of the folder and the hooks file, and on the organisation floor.

## Your own hooks for all folders

On the page Hooks, a new hook counts "Only in this folder" or "In all my folders". The second kind stands in AMC's own
folder: `<AMC home>/hooks/.amc/hooks.json`, with its scripts in `<AMC home>/hooks/.amc/hooks/`. The shape, the limits and the trust
are the same as for a folder, and like every hook it can watch, refuse or ask for a person, and allows nothing.

- Order: the hooks of your organisation, then yours, then the ones of the folder. The first refusal counts.
- Each folder's page Hooks shows them under "Yours, in all folders", with a switch for that folder. The switch needs your password and leaves a signed row.
- `/hooks` in a terminal chat and `amc native-extension hooks inspect` name them too, one line for each, and say whether they run in this folder. With `--json` they stand under `yours`.
- When one of their files changes, AMC refuses every action of an AI in the folders where they are on, until you look again. A chat that is open while a script changes, or while you add a hook with a script of its own, refuses every action until it starts again.
- The signed row of each run has `everywhere: true`, and `amc session show` says "of yours for all folders".
- The program of such a hook has to stand where no AI works: outside the folder of the chat, outside every workspace of AMC (a folder that holds `.amc`), and outside every project (a folder that holds `.git`). This counts for the place where the program really stands, and for every link on the way there, at the place where the link itself stands.
- A script runs with a program such as `sh`, `node` or `python3`, which stands in the hook by its bare name. AMC looks the name up in the folders of its own `PATH`, passes over the copies that stand where an AI works, takes the first other one, and starts exactly the file that it looked at. The hook gets only the folders of `PATH` where no AI works, so its script finds no command by name that stands only in another one. When a script ends with code 127, which a shell gives for a command that it did not find, AMC says this as part of the reason. AMC does not look at the commands that a script starts itself: a link in one of these folders that leads into a project, as `npm link` makes, still leads there.
- When AMC finds no copy that it may take, or the one that it takes is no program that it can start on its own, such as the stand-in of some tool managers, the hook does not start. AMC then cannot use the file with your hooks at all, so it refuses every action of an AI in the folders where they are on. The page Hooks says which program it is and, when there is a copy, where it stands. One case is different: when the first copy in `PATH` would start, but stands where an AI works, the file stays in use, and only this one hook does not start.
- The home folder counts as a workspace as soon as its `.amc` holds anything but what AMC keeps there by itself (`control-checkpoints`, `control-checkpoints.shards` and `diagnostics`), and also when AMC cannot look into it. Then no program below the home folder serves, not even one of a tool manager. `/usr/local/bin` and `/opt/homebrew/bin` still serve.
- A folder with `.git` is no project for the programs of a tool manager. That holds for programs in `/opt/homebrew`, `/usr/local`, `~/go/bin`, `~/.local/bin`, `~/.cargo/bin`, `~/.nvm`, `~/.pyenv`, `~/.rbenv`, `~/.asdf`, `~/.local/pipx`, `~/.local/share/uv`, `~/.local/share/mise` and `~/.local/share/pipx`, when the folder with `.git` is that folder or lies around it. So Homebrew and nvm serve, and so do these folders in a home folder that you keep in Git.
- AMC asks this when you make the hook on the page, and again before each start, also for a hooks file that you wrote by hand. A hook that does not pass does not start, and AMC gives the reason: which program it is, where it stands, and what you can do. The page Hooks shows the reason on the card of the hook, and so does **Try it**. In a chat it depends on the moment:
  - Before an action (`PreToolUse`, `PermissionRequest`) AMC refuses the action, and the step shows the reason.
  - Before a question (`UserPromptSubmit`) AMC refuses the question. The terminal chat, `amc agent-loop run` and `amc ask` show the reason. For words that you type while the AI still works, with `amc ask --shape`, on the page, in an editor and through the SDK, AMC says only that a hook refused. On the page, the card leads to the page Hooks, which shows the reason.
  - At every other moment a hook only watches, so AMC refuses nothing. It writes the reason to its error output. The terminal chat and `amc agent-loop run` show that, an editor gets it as the error output of `amc acp`, and a chat on the page or through the SDK does not show it. The signed row of the run says `deny` and has no exit code.
- For the ready hook that puts changed files in order, AMC asks the same about its program, and about `node` for Prettier, when you make the hook. At each start its script looks again, with the command `readlink`: the program, `node` and every link on the way to them have to stand outside the folder of the chat. When one does not, or when the script cannot find out, it starts nothing, gives the reason and ends with code 2. You see this reason in the same places as that of a hook that only watches.
- They do not run where the organisation switched hooks off (`extensions.workspaceCommandHooks: false`), nor in a regulated project. **Try it** is refused there too.
- Where they are on, AMC starts no Claude Code, Codex or other outside helper, as with the hooks of a folder.

## What a hook receives and may answer

JSON on stdin, with Claude Code's field names: `hook_event_name`, `session_id` (null before a session exists), `cwd`, and per event:

- `PreToolUse`: `tool_name`, `tool_use_id`, `action_class`, `requested_mode`, `pre_approval` (true on the run before a person is asked, false on the run before the call runs), `tool_input` (the exact frozen arguments, so the guard decides on the bytes that run; not redacted), `tool_input_sha256`, `tool_input_bytes`. Arguments over 32 KiB are not sent: the call is denied unless the handler declares `"acceptTruncatedInput": true`, in which case it sees `tool_input: null` and `tool_input_truncated: true`.
- `PostToolUse`: `tool_name`, `tool_use_id`, `turn`, `step`, `tool_input` (as the call ran, up to 32 KiB; `null` with `tool_input_truncated: true` above that), `tool_response: { ok, output_sha256, output_bytes }`. The result text never crosses, and the input goes into no new record.
- `UserPromptSubmit`: `prompt` (the line exactly as you typed it, `/deploy prod` included; for a multi-part prompt in a shared session, every text part joined by newlines; capped at 32 KiB with the same truncation rule), `prompt_sha256`, `prompt_bytes`, and `skill` (the resolved skill or command name, or null), so a hook can deny a command by name. The rendered skill text and media parts are not sent; `--audio-input` and `--steer` text on `agent-loop run` are not submitted to this hook.
- `Stop`: `turn`.
- `PermissionRequest`: the same tool fields as `PreToolUse` (the frozen arguments that will run, after any automatic type correction AMC recorded for the call), and `would_ask` (true when a person is about to be asked anyway).
- `SessionStart`: `source`, `turn`. `SessionEnd`: `reason`.
- `PreCompact`: `trigger`, `turn`, `step`. `PostCompact`: the same and `removed_entries`.
- `SubagentStart`: `agent_id` (the delegate's label), `child_session_id`, `depth`, `continued` (false for the first run, true for a `delegate_continue` run), and `agent_definition: { name, scope, sha256 }` (scope is `home` or `project`), or null. `SubagentStop`: the same, `ok` and `reason`. The child's words never cross.
- `Notification`: `notification_type` (`permission_prompt`), `tool_name`, `tool_use_id`, `message`.

This widens the closed view executable-extension hooks get (metadata only) for `tool_input` and `prompt`. Both go to a local process you configured and accepted by digest.

The process environment is `PATH`, `HOME`, `AMC_HOOK_EVENT`, `AMC_WORKSPACE`, `AMC_STARTED_BY_AI=1` and, for a call about files, `AMC_HOOK_FILES`: no provider keys, no lease, no credentials. With the last one an `amc` command in the hook does not count as typed by a person ([VAULT.md](VAULT.md)).

For a call about files there is also `AMC_HOOK_FILES`: full paths, one on each line, because `sh` cannot read JSON.

- Before the call (`PreToolUse`, `PermissionRequest`): every file that the call names, at the place that the tool would open, also one that is not there yet and both ends of a move. It is set for `fs.write`, `fs.edit`, `apply_patch`, `fs.read`, `ls`, `glob` and `grep`. A search also names the files that it is limited to (`include` of `grep`, `pattern` of `glob`), and a file in the copy that a chat works in stands there twice: at its place, and with its name in the folder. For `folder_read` it is one path outside the folder, with `/./` where the opened folder ends, such as `/work/api/./src/index.ts`. When it cannot hold a name, because of a line break or because there are too many (100 KB), AMC refuses the call. When the variable is missing, the call names no file or names one that AMC cannot place, such as one outside the folder.
- A file that a person names with `@` in the terminal chat, or with `@`, `--file` or `--image` in `amc ask`, goes along with the question, so no tool reads it. AMC asks the `PreToolUse` hooks before that too, as for `fs.read`. A file that one of them refuses does not go along, and AMC says so.
- After the call (`PostToolUse`): only what `fs.write`, `fs.edit` or `apply_patch` wrote. AMC looks again right before each hook and hands on usual files inside the folder, no links and no files with a second name. The row counts the ones it left out (`filesLeftOut`). After a call that failed, a dry run or another tool it is empty.

A hook after a call may change these files, for example to format them. AMC then writes a signed row, `NATIVE_HOOK_CHANGED_FILES`. The paths and the fingerprints stand only in its encrypted part. Going back in the chat ([AGENT_LOOP_CONTINUITY.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/AGENT_LOOP_CONTINUITY.md)) takes such a file along, and leaves one alone that somebody else changed afterwards. The next change of the file by the AI is refused once, until it has read the file again.

Answers, on a deny-capable event:

| Hook says | AMC does |
|---|---|
| exit 2 | deny; the first stderr line is the reason |
| exit 0 with `{"decision":"deny","reason":…}`, `{"decision":"block"}` or `{"hookSpecificOutput":{"permissionDecision":"deny",…}}` | deny |
| `PermissionRequest` only: `{"hookSpecificOutput":{"decision":{"behavior":"deny","message":…}}}` | deny |
| several decisions in one answer (for example `decision` and `hookSpecificOutput.permissionDecision`) | the strictest wins: deny, then ask, then nothing |
| `allow` or `approve` (as `decision`, `permissionDecision` or `decision.behavior`) | nothing: an abstention, recorded as an ignored answer in the hook's evidence row (a hook grants nothing) |
| `ask` on `PermissionRequest` | a person is asked before the call runs, also for a call no question would cover |
| `ask` on `PreToolUse` or `UserPromptSubmit` | deny, as before: nobody is asked there, and a question a person could answer yes would let through a call AMC refused |
| `updatedInput`, `additionalContext`, `updatedPermissions`, `systemMessage`, `continue: false` | deny: the hook asked for authority AMC does not hand a hook |
| exit 0 with plain text or no output | nothing |
| exit 0 with output that starts like JSON (`{` or `[`) but is not one JSON object | deny: the answer could not be read |
| exit 0 with text, or an invalid byte, before a JSON answer (`checking...` then `{"decision":"deny"}`), or any invalid byte | deny: the answer could not be read as one JSON object |
| stdout over 64 KiB | deny: the answer could not be read in full (the capture keeps head and tail), so it is not read as an abstention |
| any other exit, a timeout, a spawn failure, a cancellation | deny (fail closed) |

On an observe event the same failures are reported as `HOOK_FAILED`, `HOOK_TIMEOUT` or `HOOK_SPAWN_FAILED` and never veto anything: those events report what happened (fail open, with a record). One exception holds for every row AMC writes, not only hook rows: if the session's evidence cannot be written, AMC refuses the session's later tool calls, because a call that leaves no record cannot be reviewed. On a deny-capable event every failure denies (fail closed), including an evidence row that could not be written.

A hook's refusal reason reaches the model inside AMC's untrusted-text fence, at most 1,024 characters, so the hook cannot write text that looks like AMC's own lines or the person's instructions.

## Where it runs

| Event | Fires |
|---|---|
| `PreToolUse` | with the guards, before a person is asked and again before the call runs |
| `PermissionRequest` | after every guard (the organisation floor included) let the call through, right before a person is asked. It also runs for a call no question covers, when a `PermissionRequest` handler's matcher matches that tool: a top-level call the approval gate would not ask about, a call made from inside a Code Mode program, and any call in a run with no approval gate at all (no `--approval-mode` or `--approve-tools`). Such a call gets the early look first, so its `PreToolUse` hooks run twice, the first time with `pre_approval: true`; calls the matcher does not match are not affected. A refusal skips the question and the call does not run. An `ask` puts the call to a person only where a person can answer it: a run with an approval gate and a terminal, or chat. In a run with no approval gate, or with no terminal (stdin not a terminal, CI), an `ask` is refused at once with a reason and never left waiting; use `deny` in hooks meant for unattended runs |
| `Notification` | right after `PermissionRequest`, when a person is about to be asked |
| `PostToolUse` | when a tool call settles |
| `UserPromptSubmit` | before a prompt is admitted |
| `Stop` | when a turn ends |
| `SessionStart` | when this process runs the session's first turn (`resume` for a session that already had turns) |
| `SessionEnd` | when the session is shut down or closed, before it is sealed (only after a `SessionStart`; not when a session is released for a later resume). A chat turn is its own run, so in chat `SessionStart` (`resume` after the first turn) and `SessionEnd` fire once per turn |
| `PreCompact`, `PostCompact` | around automatic compaction (`automatic`) and compaction after a context-window refusal (`overflow`); not around `amc session compact`, which a person runs offline |
| `SubagentStart`, `SubagentStop` | in the parent, around each in-process child run (the first and every `delegate_continue`); a delegated child's own session fires no `SessionStart` or `SessionEnd` |

In a folder this machine has not trusted, and when the organisation floor sets `extensions.workspaceCommandHooks` to false, no folder hook runs for any event, `UserPromptSubmit` and `amc native-extension hooks test` included (before this release the prompt check still read the file there).

Command hooks are composed inside `agentToolset`, so the CLI root, an in-process delegated child (`delegate`, `workflow`) and an ACP/SDK session all carry the same guard; a `PreToolUse` denial cannot be routed around through in-process delegation. A **foreign** delegate (`--delegate-provider claude-cli`) is Claude Code routed through AMC's gateway, and its tool calls never consult this file, so while a `.amc/hooks.json` is present in the workspace foreign delegation is refused up front. `PreToolUse` runs with the other guards before a person is asked and again before the call runs: a call a hook refuses before anyone is asked is refused there, with the hook's reason recorded and no approval asked or recorded; a call it lets through is asked about and, once approved, checked again before the tool effect, so an approval never reaches past a hook. The first run's input carries `pre_approval: true` (the second `false`); a hook that counts or rate-limits should ignore the pre-approval run. A hook therefore sees the arguments of calls a person may go on to refuse. If the first run allows and the second refuses, the call is recorded as approved by the person and then refused by the check, with the check's reason; `PostToolUse` and `Stop` run from the loop's existing `tool-end` and `turn-end` observations. `UserPromptSubmit` runs in `amc agent-loop run` (and so in every chat turn, which is a run child) before the turn is composed, and in shared sessions (ACP `session/prompt`, the SDK and Studio) before the prompt is queued; a denial is printed or returned as the prompt's refusal reason, and the turn never opens, so there is no session row for it.

Evidence: every hook run leaves one signed `audit` row (`auditType: NATIVE_COMMAND_HOOK_RUN`) in the session: the event, the handler (`<event> #<n>`) and the digest of its command line, the decision (`deny`, `abstain`, `ask`, or `not-run` with the reason the file did not run), the ignored answers, the exit code, how it ended and how long it took. No argument values, prompt text or hook output are stored there. `amc session show <id>` lists them in words, and `--json` returns them as `hookRuns`. A `UserPromptSubmit` run on `amc agent-loop run` happens before the session exists, so it leaves no row; on shared sessions it does. A `PreToolUse` denial is also the pipeline's guard denial (`guardLabel: native-extensions`, reason prefixed `hooks.json sha256 <digest> PreToolUse #<n>`), recorded exactly as every other guard denial. Handler failures during a turn are the same `metric` rows with `nativeExtensionHook` metadata that executable-extension hooks produce, with `extensionId: "hooks.json"` and the file digest as `manifestDigest` (`null`, never a placeholder, when the file could not be read).

## Examples

The AMC repository has working examples you can copy. They are in the repository, not in the npm package.

- `examples/native-hooks/secret-scan`: a `PreToolUse` hook that refuses a write holding a value in your own key shapes, such as a company key prefix, on top of the built-in write-content guard.
- `examples/native-hooks/no-eval`: a `PreToolUse` hook that refuses a write adding `eval(`, `new Function(` or an assignment to `document.cookie`.
- `examples/native-hooks/module-boundaries`: a `PreToolUse` hook that refuses a write to a file under one folder that adds an import from another, from a small table of forbidden pairs.
- `examples/native-hooks/after-edits`: a `tools.yaml` after-edit check that scans the changed files for the same three things and reports file and line. It runs after the turn's edits, so it reports and does not prevent.

Each hook example has its script, a `hooks.json` fragment, a cases file for `amc native-extension hooks test --cases`, and a README with the install steps and its limits. A hook sees the call's arguments (at most 32 KiB unless `acceptTruncatedInput` is set), not the resulting file, and it does not see writes made through the shell.

## Limits and intentional differences

- No `allow`, `updatedInput`, `additionalContext` or HTTP hooks: D55. `ask` only on `PermissionRequest`.
- `PreCompact` cannot stop compaction, and `SessionStart` cannot add context: both are observe only here.
- AMC does not read `~/.amc/hooks.json`. Your hooks for all folders stand in AMC's own folder, and they run only after you trusted them (see "Your own hooks for all folders").
- A `PostToolUse` handler sees the input of the call and the result digest, not the result's text; a hook that needs text reads the signed session with `amc` itself.
- Hooks in plugin bundles are not loaded (deferred: they would run publisher code unconfined).
