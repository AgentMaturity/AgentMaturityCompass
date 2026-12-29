# Start with AMC

## First recorded action

1. Open `AMC.app` on a Mac or `Open AMC.cmd` in the [Windows package](DESKTOP_PACKAGES.md#portable-installers). With a [source install](#install-options), run `amc up` and open the private link on this computer.
2. You can start without an account on a Mac or with a new local browser link. AMC opens a new chat. If you land on **Home**, choose **Open Chat**.
3. Type “What’s missing from a train ticket that says only noon?” Read the line below the box to see where your words go before you press **Send**.
4. If **Which AI should answer?** opens, choose **Look first, with made-up answers** to try recording for free. AMC repeats your words without asking an AI.
5. Read any steps above the answer, then choose **Recorded** when it appears. That page needs an account: type `amc account` in the folder that AMC named, or choose **Make an account** in the Mac app. On **Evidence**, read **What AMC recorded** and check the answer separately against the ticket.
6. On **Home**, choose **See an agent at work** (look under **More** if needed). Local owners see AMC stop a letter at the fictional North Clinic, and others can choose **Yes, once** in a Chat sample.
7. Back in Chat, [use your own AI](#use-your-own-ai) for a real answer. As an owner, choose **Keep this as a skill** to reuse the instructions or open **More** and choose **Let an agent do this** to start a plan.

### Use your own AI

In Chat, press **Choose an AI** or the current AI’s name. The line below the box tells you who receives your words. If you see a list of AIs, choose **Connect another AI** to see the options. Use fictional details. Choosing an AI after you press **Send** can send the waiting question.

- An AI that runs on this computer stands first in the list, by its name. One press takes it, and your question goes out.
- **Use an AI on this computer** can find Ollama, LM Studio, vLLM or llama.cpp. It is called **Another AI on this computer** when AMC found one already. Check where the words go. Some models use the cloud.
- Where available, **Continue with ChatGPT** opens OpenAI’s sign-in for your personal plan. You can also [use an existing Codex sign-in for a reviewed example](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md#use-your-existing-codex-sign-in-for-reviewed-examples).
- A local owner can choose **Paste a key** for an AI company such as Anthropic, or **Connect OpenRouter**. Never put a key in your message. Online requests can cost money or use your plan allowance.
- For a Claude subscription, [copy the prompt into Claude yourself](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md#use-a-claude-subscription-in-claude). AMC treats pasted replies as self-reported. Use an Anthropic API key for a recorded Claude answer.

### Before real work

The Windows launcher asks for an owner password on first use. In a new local chat without an account, choose **Keep my work** to set up the first owner. In a browser, follow the prompt to run `amc account`. In the Mac app, choose **Make an account**. At **Protect your workspace**, scan the code with an authenticator app, enter the six digits and choose **Continue**. Save the recovery codes privately, confirm you saved them and choose **Open my workspace**. [See account setup](CONSOLE.md#accounts) for other ways to sign in.

The Chat sample writes no file. Its record disappears when you leave the page. In North Clinic, read why AMC stopped. Give a reason without secrets and choose **Let it go on**. Read the proposed letter and choose **No** or **Yes, write it**. If you agree, choose **Save the file** and keep the check code separately. Use **Check a file** to check the seal. This example writes a real file in its own folder. A valid signature can accompany a wrong answer.

Before keeping a skill, check the instructions for private names, addresses and numbers. Read **The exact file** and choose **Review and keep**. Enter your password and choose **Keep and accept**. This accepts that version across workspaces on this computer.

A skill of your own is a folder with a file `SKILL.md`. Put it into `~/.amc/skills` for all folders, or into `.amc/skills` for one folder. In a folder that you trust, a new chat can use it at once. A chat that has begun leaves it out, and then the skill waits for your yes. A skill in `~/.amc/skills` always waits. Read it on **Skills** and say yes there, or type `amc skills review` in a terminal.

To start an agent from your chat, name it, review the first question and choose **Save**. Answer what remains of five questions, choose the field and risk when asked, then choose **Write the plan**. Review **Job**, **Setup**, **Rules** and **Go live** with the people responsible for the data, limits and approvals. Choose **Answer them** to fill in each later part one question at a time. Check the papers and choose **Save these answers**. Saving a plan starts no agent. Choose **Ask for approval** when ready.

### Keep going

- In a terminal, type `amc session check` to check your newest chat and `amc verify` to check the whole folder. In a new folder both say **Half checked** until you confirm its key once: type `amc trust pin-monitor`, or press **Confirm the key** on **Folders**. [What each answer means](CHECK_RECORDS.md)
- Open your picture menu and choose **People and roles** to see who can decide. With local password sign-in, only owners also need an authenticator app. Review requests in [Approvals](APPROVALS.md).
- Choose **Bring your things** from the same menu to review skills and settings from **Claude Code and Codex** before copying them. In a terminal, `amc bring` shows what a folder and your home folder have from them and from pi, and goes through it with you. In **About you**, check what AMC has learned or choose **Pause**. Old chats keep the words they received.
- For a single test without tools, a local owner can open **More** on Home and choose **Try a guided example** in a writable workspace. A shared website or forwarded connection cannot run it. [Try the job and check the saved reply](A4_FORGE.md#try-one-task-before-asking-for-approval), [repeat it with fresh input](A4_FORGE.md#run-the-same-task-with-another-example) or [change a permission](A4_FORGE.md#check-a-change-in-permission). [Ask someone to check the reply](A4_FORGE.md#ask-someone-to-check-one-reply).
- Industry Packs are experimental. If you choose **Only me, to practise** under **More choices**, AMC records your own initial approval. Other people sign off Setup and decide about every part after it. [Check who must approve each part](A4_FORGE.md#approvals-and-separation-of-duties).

### Use a terminal

In an empty folder, `amc up` prints a link to Chat in your browser. For a conversation in the terminal, type `amc` and choose an AI from the list. **Look around first, with made-up answers** tests recording without an AI. Type `/exit`, then `amc session check` in the folder AMC printed. The first time, it asks you to confirm the key that signs the records with `amc trust pin-monitor`. In a folder that somebody else made, [compare the fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace) with the owner first.

Run a local demonstration, then check its signed record. This uses made-up answers and an echo tool. No AI account or paid request is needed. It checks recording and replay. It does not establish model quality or a maturity level.

**From the current source checkout**, use Node 22 and pnpm. Run `pnpm install --frozen-lockfile`, `pnpm run build` and `npm pack --ignore-scripts --offline` to create the development archive. This package is for testing. Set `AMC_ARCHIVE` to its absolute path and `AMC_INSTALL` to an empty private installation directory outside the workspace. Use a fresh workspace directory for the commands below. Set `AMC_VAULT_PASSPHRASE` through your private shell or CI secret store before starting.

`amc init` signs the starting rules of this new workspace: AMC's own agent may read the files in it and asks a person before it changes one ([all rules](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/GOVERNOR.md#starting-rules)). Save the monitor fingerprint outside the workspace before the first turn. Both verifiers must report success.

<!-- first-run:begin -->
```sh
npm install --prefix "$AMC_INSTALL" --no-audit --no-fund --omit=dev "$AMC_ARCHIVE"
export PATH="$AMC_INSTALL/node_modules/.bin:$PATH"
amc init --minimal
pin=$(node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(".amc/keys/monitor_ed25519.pub")).digest("hex")')
amc agent-loop run "Check recording" --provider stub --tools echo --max-steps 2 --max-tokens 512 --json > "$AMC_INSTALL/run.json"
session=$(node -p 'require(process.argv[1]).sessionId' "$AMC_INSTALL/run.json")
amc session verify --json --expect-monitor "$pin"
amc agent-loop verify "$session" --json --expect-monitor "$pin"
```
<!-- first-run:end -->

For the browser, type `amc up` in this workspace. Keep the link private. Use `amc account` for the first owner. Type `amc down` in the same folder to stop AMC.

### Install options

These steps describe a development build. The command below installs the **public GitHub branch** for macOS or Linux. Earlier builds may show only a project form. Check the installed commit if the pages differ. The version number alone (2.0.0) cannot distinguish these builds. The published 1.1.1 release has no A4 Forge.

Review the script and [installation options](INSTALL.md#option-b-from-github-development) first.

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

## Check a case file offline

1. On **Evidence**, choose **Check a file** to open the checker. For offline use, choose **Download offline checker** in the guided example from a copy of AMC you trust. Get the `.amcaudit` file from the sender. Ask for its **AMC2** code separately, for example by calling a number you already know. Anyone able to replace both the file and code can fool this check.
2. Open the saved checker in a browser, even with the network off. Choose the file, paste the code and choose **Check the file**. There are thirteen groups of four characters after AMC2. Lowercase letters and omitted hyphens work.
3. If the code does not fit, check the file and code with the sender. Even repacking a file changes its code. If AMC reports damage, ask for another copy. A missing or changed paper may be named.
4. After a match, check the preparation date, scope, reader, signing key and **Missing**. Earlier reports may have no papers. The code covers the whole archive. Some older seals cover only part of it. A match cannot tell you if the records are complete, the key is still trusted, the results are correct or a rule was met.

The browser accepts up to 32 MiB before and after unpacking and 2,048 entries. For larger historical files or an unsupported browser, use `amc audit binder verify report.amcaudit --pubkey auditor.pub` with a public key you obtained independently. This checks the signature and trust. For an exact copy check, compare the printed SHA-256 with a fingerprint the sender supplied separately. The terminal command accepts a key file. Use the offline page to enter an AMC2 code.

## More ways to use AMC

| What you want to do | Where to start |
|---|---|
| Explore scoring in your browser | [Playground](https://agentmaturity.co/playground.html) uses sample data. A sample cannot validate your agent. |
| Run a task in a terminal | `amc agent-loop guide` explains your [model options](QUICKSTART.md#give-an-agent-a-job) without contacting an AI company. [Learn how to resume a chat](NATIVE_AGENT_WORKFLOW.md#interactive-chat-details). |
| Watch an existing agent | Choose a [framework example](agent-framework-compatibility.md#try-one-local-model) or a [local command](adapters/generic-cli.md). Confirm [which actions AMC can observe](ADAPTER_COMPATIBILITY.md). |
| Check a score | Run `amc --no-menu` in your workspace. A report can have a valid signature and still lack [enough evidence](EVIDENCE_TRUST.md). |
| Compare two versions | Try the [local comparison](DETERMINISTIC_IMPROVEMENT_DEMO.md) with synthetic data. |
| Prepare for an audit | Read [what the audit binder contains](AUDIT_BINDER.md) and [how the control mappings work](COMPLIANCE_MAPS.md). Your reviewers decide which rules apply. |
