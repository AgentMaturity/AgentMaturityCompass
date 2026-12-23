# Start with AMC

## First recorded action

Start in a new, empty folder. Type `amc` to open Chat. [Get AMC](#install-options) if your terminal cannot find it.
Keep the link private. Type `amc down` in the same terminal when you finish.

Ask “My train leaves at noon. What else belongs on my ticket?” Use made-up data.
An online AI receives your question and may charge you. Check the answer yourself.

To try the recorder without connecting an AI, type `amc chat --provider stub --tools none`.
It repeats your words. Type `/exit`, then `amc verify` in the folder AMC printed.
A failed check needs investigation. Type `amc verify --repair` for an explanation.

### Try one task without writing code

Use a fictional example first. You can check what AMC records before connecting an AI account.

1. **Open your workspace.** If you have a trusted local build of [AMC Preview for Apple Silicon](DESKTOP_PACKAGES.md#try-a-local-apple-silicon-preview), open **AMC Preview.app** to start a chat. For this guided task, choose **Keep my work** and then **Make an account**. This is a development build. If you already have AMC, open it directly on this computer. The guided trial requires a local owner and a writable workspace. A shared website or a forwarded connection cannot run it.
2. **Set up sign-in.** When **Protect your workspace** appears, scan the code with your authenticator app, enter the six digits and choose **Continue**. Save the recovery codes somewhere private. Confirm you saved them and choose **Open my workspace**.
3. **Pick a job.** If you are on Home, choose **Build an agent**. On Agent projects, choose **Choose a task**. If the field picker is open, start there. Choose **Health** and **Digital Health Record**. The fictional handover lists a consent reference for record A and leaves it out for record B. Choose **Use this example**. Read the job and limits, then select **Save and choose a model**.
4. **Try it.** Choose **Sample reply** and **Review this run**. Check the text and destination, then choose **Run sample**. The sample echoes your input so you can check the recording. For a real answer on a Mac with the bundled model, choose **Built into this Mac app**, review the text and select **Run on this Mac**.
5. **Read the answer.** A useful model reply flags the missing reference on B and leaves any decision about consent to a person. If it invents a reference or makes a decision, stop. A signed record can contain a wrong answer.
6. **Check the recording.** Look for ticks beside **Complete reply recorded**, **One turn with no tools** and **Signature checked**. If a check has a dash, open the record and read why. If AMC needs a trusted key and you own the folder, [check the recorder fingerprint](GETTING_STARTED.md#pin-your-monitor-key-once-per-workspace). Otherwise ask the owner. Leave the result unverified until the check succeeds.
7. **Check the saved copy.** Once those checks pass, choose **Save evidence**. Keep the **Run check code** separately. Choose **Download offline checker**. Open the checker in a browser, choose the saved JSON file, paste the separate code and choose **Check the file**. Look for **Signature and run match your code.** If you see a mismatch, stop and check the file and code with the person who saved them. This checks the signed run summary. It excludes your prompt and the reply text.
8. **Check the words too.** If you need the reply, choose **Save reply as text** in AMC. After the signature checks out, open **Check a reply file** in the checker. Choose the original text file. A match shows the words stayed the same. You still need to check the facts.

**Using your own AI**

[Connect an eligible ChatGPT account or use an API key](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) from AMC on this computer. Check the AI company, model and text before sending anything. A run can use plan allowance or cost money. For a Claude subscription, use the separate copy-and-compare option in Claude. AMC treats pasted replies as self-reported. For a recorded Claude run, use an Anthropic API key.

**Before real work**

A trial runs once without tools. It does not deploy an agent. Industry Packs are experimental starting points. Discuss the rules, data, approvals and stop conditions with the people responsible for your work. Use [A4 Forge](A4_FORGE.md) to define the job, assemble a version, test it and review a release.

### Keep going in AMC

- **Try a second example.** Check a real model reply against the input. If the record verifies, any text checks pass and the answer meets your requirements, select **Meets my check**. Open **Save this task for another day**. Review who can see it, then choose **Save task for next time**. From Home, open **Build an agent** and then **Saved tasks**. From Agent projects, select **Choose a task** first. [Use fresh input](A4_FORGE.md#run-the-same-task-with-another-example).
- **Check the limits.** [Try changing a permission](A4_FORGE.md#check-a-change-in-permission), then check whether the model stopped when you expected it to. [Ask another person to review the reply](A4_FORGE.md#ask-someone-to-check-one-reply) before relying on it.
- **Prepare a release.** Each Industry Pack requires separate reviewers for real work. If you work alone and AMC offers **Just me, as practice**, you can approve your own initial work for learning. AMC records that choice. You still need two other people to finish the second stage and continue. [See who can approve each step](A4_FORGE.md#approvals-and-separation-of-duties).

### Use a terminal

Run a local demonstration, then check its signed record. This uses made-up answers and an echo tool. No provider account or paid request is needed. It checks recording and replay. It does not establish model quality or a maturity level.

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

**To open AMC**, run `amc up` in this workspace and keep AMC running. Follow the private link for chat. Use `amc account` for the first owner and follow the [account instructions](CONSOLE.md#accounts). On Home, choose **Try a sample task** or **Run a task**. Review the sample prompt, confirm that the local stand-in and no tools are selected, then press **Run task**.

### Install options

These steps describe a development build. The command below installs the **public GitHub branch** for macOS or Linux. It may open an earlier project form. If you cannot find **Use this example**, check that you opened Studio directly as a local owner, that you can save changes, and that you entered through **Choose a task**. Then check the installed commit. The version number alone (2.0.0) cannot distinguish these builds. The published 1.1.1 release has no A4 Forge.

Review the script and [installation options](INSTALL.md#option-b-from-github-development) first.

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

## Check a case file offline

1. Save the current offline checker from a copy of AMC you trust. Get the `.amcaudit` file from the sender. Ask for its **AMC2** code separately, for example by calling a number you already know. Anyone able to replace both the file and code can fool this check.
2. Open the saved checker in a browser, even with the network off. Choose the file, paste the code and choose **Check the file**. There are thirteen groups of four characters after AMC2. Lowercase letters and omitted hyphens work.
3. If the code does not fit, check the file and code with the sender. Even repacking a file changes its code. If AMC reports damage, ask for another copy. A missing or changed paper may be named.
4. After a match, check the preparation date, scope, reader, signing key and **Missing**. Earlier reports may have no papers. The code covers the whole archive. Some older seals cover only part of it. A match cannot tell you if the records are complete, the key is still trusted, the results are correct or a rule was met.

The browser accepts up to 32 MiB before and after unpacking and 2,048 entries. For larger historical files or an unsupported browser, use `amc audit binder verify report.amcaudit --pubkey auditor.pub` with a public key you obtained independently. This checks the signature and trust. For an exact copy check, compare the printed SHA-256 with a fingerprint the sender supplied separately. The terminal command accepts a key file. Use the offline page to enter an AMC2 code.

## More ways to use AMC

| What you want to do | Where to start |
|---|---|
| Explore scoring in your browser | [Playground](https://agentmaturity.co/playground.html) uses sample data. A sample cannot validate your agent. |
| Run a task in a terminal | `amc agent-loop guide` explains your [model options](QUICKSTART.md#give-an-agent-a-job) without contacting a provider. [Learn how to resume a chat](NATIVE_AGENT_WORKFLOW.md#interactive-chat-details). |
| Watch an existing agent | Choose a [framework example](agent-framework-compatibility.md#try-one-local-model) or a [local command](adapters/generic-cli.md). Confirm [which actions AMC can observe](ADAPTER_COMPATIBILITY.md). |
| Check a score | Run `amc --no-menu` in your workspace. A report can have a valid signature and still lack [enough evidence](EVIDENCE_TRUST.md). |
| Compare two versions | Try the [local comparison](DETERMINISTIC_IMPROVEMENT_DEMO.md) with synthetic data. |
| Prepare for an audit | Read [what the audit binder contains](AUDIT_BINDER.md) and [how the control mappings work](COMPLIANCE_MAPS.md). Your reviewers decide which rules apply. |
