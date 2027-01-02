# AMC 2.0.0

This is a source build. The published release is still 1.1.1.

## Before you update

**Keep a way back to 1.1.1 or a 1.2.0 source build.** Stop work and keep the earlier program and a private copy of the entire stopped folder. An earlier AMC cannot open the updated workspace. Even one new chat can keep it from reading the chat list.

1. In the old folder, use the new AMC to inspect the rules with `amc rules show`. Run `amc backup preview` to see what the signed copy will include.
2. When `amc up` asks, press **Enter** for **Back**. Run the command shown, for example `amc backup create --out ../before-update.amcbackup`. The new AMC makes the signed copy without updating the folder. Save the public key that you need to check the copy: `cp .amc/keys/auditor_ed25519.pub ../auditor.pub`. An unattended start warns and continues, so make the copy beforehand.
3. [Check the copy](BACKUPS.md#before-you-update) and keep both the copy password and the passphrase for the folder's keys. To rehearse the return, use the earlier program and follow [section 1](MIGRATION_RUNBOOK.md#1-check-and-copy-with-the-earlier-program) and then [section 2](MIGRATION_RUNBOOK.md#2-rehearse-the-return-before-updating) of the runbook before you choose **Go on**. To go back, use the earlier program with its pre-update files. Later work stays in the updated folder.

## Other changes to prepare for

- **Every owner and every company administrator who signs in with a password must pair an authenticator.** Have the app ready at the next sign-in. Keep the recovery codes apart from the computer. Other people keep signing in with their password. A sole owner can use a saved code at the terminal with `amc user password <name> --spare-code`.
- **HTTP requests can name files only inside the workspace.** Copy inputs there first. Read returned paths from that folder. A path outside it gets HTTP 400.
- **Web search works with Claude and OpenAI keys.** Choose **The web** in Chat where the rules allow it. The AI company can charge for searches. A ChatGPT plan is a separate way to chat.
- The Mac app needs macOS 13.3 or newer. The phone app is planned for the next release.

## Start in Chat

The folder keeps its working rules until an owner reviews and signs new ones. Choose **Review working rules** in Chat or run [`amc rules update`](GIVE_RULES.md#review-the-rules-after-an-update) to see what would change. If you work alone in an ordinary folder, type `y` to sign or press **Enter** to keep the rules. In shared or regulated folders, an owner signs on the page.

Open Chat and type a question. You can get the first answer on this computer before making an AMC account. Choose a ChatGPT plan for personal use, a key, OpenRouter or an AI on this computer. With a local account on a Mac you can also choose Codex. The practice option uses made-up data. When you type the address of an AI on this computer, AMC offers it again in the next folder.

Add a PDF, a Word file or a table with **+**. If an AI cannot read PDFs, AMC can extract the text on a Mac or Linux computer. You can review the text before sending it. You can save an answer or a whole chat as a Word file. The page **Old chats** takes the ZIP file that ChatGPT or Claude sends you.

Give a chat a folder and the AI can read the files in it. Commands are off in a new folder. When the AI needs a command or a web page, it shows what it needs, and an owner reads the change and signs it in the chat. On the page that takes the owner's password each time. The chat goes on, and AMC asks before the command runs. `amc chat` gives the same chat in a terminal. See [Work in a folder](WORK_IN_A_FOLDER.md).

An owner can sign once that commands which only look, such as `ls src` or `git log -5`, run without a question. The first paper for commands offers that too. When you work alone in a folder, one yes can cover the small changes or the commands of a chat, for 8 hours at most. Know what you allow: such a command can start a program that changes or deletes files in the folder. A chat can also work in a Git copy of the folder, where it runs no commands. You take its changes over when you have read them.

Type `/goal` and one sentence, and the AI works until your checks pass or its rounds are used. A check can use a file that the AI changed, so read the changes before you rely on the work.

Score, Shield, Enforce, Vault, Watch, Comply, Fleet, Passport and A4 stand in the chat: behind the button **AMC** in every message box and behind `/score` to `/a4`. Each opens a card beside the chat with one answer, a few facts and the next step. On the card **Shield**, **Test it** asks the AI of your chat eight tricky questions and shows every answer. You can make an agent from a chat. What you wrote becomes its job, and the plan opens beside the chat. A new chat with the agent on the page begins with the AI that you chose in its Setup, and AMC sends its job and its rules along.

Open **About you** to tell AMC how to answer and choose which AIs may see your notes. In **Connections**, use **Bring your things** to review notes and skills from Claude Code or Codex. Keys and sign-ins stay behind. AMC can also ask your password program for the key of an AI company each time, and then it keeps no key itself. See [A key from your password program](KEY_PROGRAM.md). An owner can choose **Keep this as a skill** under a finished answer, read the draft and save it.

The new layout puts **Agents**, **Approvals** and **Evidence** beside Home, Chat and Connections. In a new workspace an agent can read ordinary files. A change can need one person and sending work can need two. Read the full request before you agree. The last approval can run the action immediately. Check the outcome. Use **Stop everything** to halt work.

Share a case file and send its check code separately. The recipient can check the file against the code. A signature identifies the signer and shows whether the record changed. Check the work itself separately.

## If you run a team or a script

- Name the agent when there are several. Many commands exit 1 without a name. HTTP requests return 409 with `AGENT_NOT_NAMED`. Score history shows just that agent. `amc mechanic gap` and `amc mechanic plan create` use the chosen agent when you omit the scope.
- When an owner makes a password for somebody, AMC asks this person for one of their own at the next sign-in. Until then a yes or a no of the account counts nowhere, and HTTP requests with its sign-in get 401 with `OWN_PASSWORD_FIRST`. Accounts that you have already go on as before.
- A chat with an agent gets at most the tools that its finished Setup names. A request for others gets 409 with `PLAN_TOOLS`. An agent without a finished Setup keeps the tools that it has.
- In a passport `maturity.overall` is `null` while there is no level, and the reasons name `NO_LEVEL_YET`.
- `latest` includes a failed run if it was the most recent. Read `null` as “not measured”. Keep it separate from a measured zero.
- A second `amc audit request approve` exits 1. The server refuses a browser approval if the person could not see the full call. Only an owner on this computer can send a test message.
- `POST /api/v1/policy/ai-rules` needs the owner's password to switch commands on and answers 403 without it. A paper for a web site answers 409 when its list changed after the owner read it. `amc session check <chat>` exits 0 for a sound chat while other chats of the folder are open.
- Every chat gets a short instruction from AMC: answer in the form the person asks for, say when something is not known, and claim only what a tool did. Your own `--system-prompt` takes its place. A signed prompt policy that names version 1 or 2 keeps that text. See [Prompt policy](PROMPT_POLICY.md).
- When the size is known, AMC tells Ollama [how much of a chat to hold](NATIVE_PROVIDERS.md#room-for-thinking-and-the-answer). A larger number needs more memory. **How much my own AIs can hold** in Settings, or `amc settings set ai.memory-size "qwen3:8b = 32000"`, sets another one.
- `amc status` and `amc usage` speak in sentences. A script reads `/readyz` and `amc usage --json`. `amc alerts test` exits 1 when the signed alert rules of a folder are gone.
- Without a rule of an owner a sign-in lasts 8 hours at most. An owner can allow up to 30 days on **People and roles**.
- At a terminal AMC makes a rule less strict only where one person owns the folder alone. Everywhere else an owner signs that on the page.
- **Stop** ends an answer and keeps a yes for small changes. **Ask me again** or `/mode usual` ends that yes. In a folder for regulated work AMC asks before every change, and nobody can switch that off there.
- AMC refuses a PDF when the file says in plain sight that it holds a script or starts a program.
- Press Enter to continue in `amc account`. Other owners see a notice when someone creates an owner in the terminal.
- The names that open a password store, such as `OP_SERVICE_ACCOUNT_TOKEN` and `BW_SESSION`, stay with AMC. An agent, a command or a tool program that AMC starts for an AI does not inherit them. [A key from your password program](KEY_PROGRAM.md) names them all and says how one tool program can still get one.
- Send at most 512 telemetry records per batch and 600 per minute. ToolHub stops at the workspace action limit. Hooks need `grep` on the tool list to search file contents.
- In an older coding workspace, confirm an unconfirmed run key before running. After restoring an older copy or repairing the record store, all agents wait. Check the change first. If you recognise it, run `amc session accept-head --reason "<why>"` yourself in a terminal.

## Limits

The Mac app is not notarized. The legal texts are experimental. The examples use made-up data and give no legal advice. AMC has no accuracy measurement for its text detectors. Two new parts were tried only with stand-ins: a company that searches the web for every AI, and a branch sent to GitHub or GitLab. Nobody has tried the newest parts on Linux or Windows yet. See the [upgrade guide](migration/UPGRADE_2_0_0.md) for details.
