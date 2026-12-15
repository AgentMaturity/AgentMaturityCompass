# Start with AMC

## First recorded action

### Try one task without writing code

Use a fictional example first. You can check what AMC records before connecting an AI account.

1. **Open your workspace.** If you have a trusted local build of [AMC Preview for Apple Silicon](DESKTOP_PACKAGES.md#try-a-local-apple-silicon-preview), open **AMC Preview.app** and choose **Set Up My Workspace**. This is a development build. If your team already runs Studio, sign in there and choose **Build an agent**.
2. **Set up sign-in.** When **Protect your workspace** appears, scan the code with your authenticator app, enter the six digits and choose **Continue**. Save the recovery codes somewhere private. Confirm you saved them and choose **Open my workspace**.
3. **Pick a job.** Choose **Health** and **Digital Health Record**. The fictional handover lists a consent reference for record A and leaves it out for record B. Choose **Use this example**. Read the job and limits, then select **Save and choose a model**.
4. **Try it.** Choose **Sample reply** and **Review this run**. Check the text and destination, then choose **Run sample**. The sample echoes your input so you can check the recording. For a real answer on a Mac with the bundled model, choose **Built into this Mac app**, review the text and select **Run on this Mac**.
5. **Check the result.** A useful model reply flags the missing reference on B and leaves any decision about consent to a person. If the reply invents a reference or makes a decision, stop. Choose **Save evidence**, keep the **Run check code** separately and choose **Download offline checker**. A valid signature helps detect edits. You still need to check the answer.

**Using your own AI**

[Connect an eligible ChatGPT account or use an API key](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) from local Studio. Check the provider, model and text before sending anything. A run can use plan allowance or cost money. For a Claude subscription, use the separate copy-and-compare option in Claude. AMC treats pasted replies as self-reported. For a recorded Claude run, use an Anthropic API key.

**Before real work**

A trial runs once without tools. It does not deploy an agent. Industry Packs are experimental starting points. Discuss the rules, data, approvals and stop conditions with the people responsible for your work. Use [A4 Forge](A4_FORGE.md) to define the job, assemble a version, test it and review a release.

### Keep going in Studio

- **Try a second example.** Check a real model reply against the input. If the record verifies, any text checks pass and the answer meets your requirements, select **Meets my check**. Open **Save this task for another day**. Review who can see it, then choose **Save task for next time**. Find it under **Build an agent → Saved tasks**. [Use fresh input](A4_FORGE.md#run-the-same-task-with-another-example).
- **Check the limits.** [Try changing a permission](A4_FORGE.md#check-a-change-in-permission), then check whether the model stopped when you expected it to. [Ask another person to review the reply](A4_FORGE.md#ask-someone-to-check-one-reply) before relying on it.
- **Prepare a release.** Each Industry Pack requires separate reviewers for real work. If you work alone and Studio offers **Just me, as practice**, you can approve your own initial work for learning. AMC records that choice. You still need two other people to finish the second stage and continue. [See who can approve each step](A4_FORGE.md#approvals-and-separation-of-duties).

### Use a terminal

Run a local demonstration, then check its signed record. This uses the stand-in model and an echo tool. No provider account or paid request is needed. It checks recording and replay. It does not establish model quality or a maturity level.

**From the current source checkout**, use Node 22 and pnpm. Run `pnpm install --frozen-lockfile`, `pnpm run build` and `npm pack --ignore-scripts --offline` to create the development archive. This package is for testing. Set `AMC_ARCHIVE` to its absolute path and `AMC_INSTALL` to an empty private installation directory outside the workspace. Use a fresh workspace directory for the commands below. Set `AMC_VAULT_PASSPHRASE` through your private shell or CI secret store before starting.

Review the firewall step before running it. It signs the default policy for this new workspace. Save the monitor fingerprint outside the workspace before the first turn. Both verifiers must report success.

<!-- first-run:begin -->
```sh
npm install --prefix "$AMC_INSTALL" --no-audit --no-fund --omit=dev "$AMC_ARCHIVE"
export PATH="$AMC_INSTALL/node_modules/.bin:$PATH"
amc init --minimal
amc firewall enable
pin=$(node -p 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(".amc/keys/monitor_ed25519.pub")).digest("hex")')
amc agent-loop run "Check recording" --provider stub --tools echo --max-steps 2 --max-tokens 512 --json > "$AMC_INSTALL/run.json"
session=$(node -p 'require(process.argv[1]).sessionId' "$AMC_INSTALL/run.json")
amc session verify --json --expect-monitor "$pin"
amc agent-loop verify "$session" --json --expect-monitor "$pin"
```
<!-- first-run:end -->

**To open Studio**, run `amc up` in this workspace and keep Studio running. On a new local installation, enter the private setup code printed in your terminal on the sign-in page. If no code appears, follow the [account instructions](CONSOLE.md#accounts). On Home, choose **Try a sample task** or **Run a task**. Review the sample prompt, confirm that the local stand-in and no tools are selected, then press **Run task**.

### Install options

These steps describe a development build. The command below installs the **public GitHub branch** for macOS or Linux. It may open an earlier project form. If the pack has no **Use this example** button, the guided trial is missing from that build. Check the installed commit. The version number alone (1.2.0) cannot distinguish these builds. The published 1.1.1 release has no A4 Forge.

Review the script and [installation options](INSTALL.md#option-b-from-github-development) first.

```sh
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

## More ways to use AMC

| What you want to do | Where to start |
|---|---|
| Explore scoring in your browser | [Playground](https://agentmaturity.co/playground.html) uses sample data. A sample cannot validate your agent. |
| Run a task in a terminal | `amc agent-loop guide` explains your [model options](QUICKSTART.md#run-a-native-task) without contacting a provider. [Learn how to resume a chat](NATIVE_AGENT_WORKFLOW.md#interactive-chat-details). |
| Watch an existing agent | Choose a [framework example](agent-framework-compatibility.md#try-one-local-model) or a [local command](adapters/generic-cli.md). Confirm [which actions AMC can observe](ADAPTER_COMPATIBILITY.md). |
| Check a score | Run `amc --no-menu` in your workspace. A report can have a valid signature and still lack [enough evidence](EVIDENCE_TRUST.md). |
| Compare two versions | Try the [local comparison](DETERMINISTIC_IMPROVEMENT_DEMO.md) with synthetic data. |
| Prepare for an audit | Read [what the audit binder contains](AUDIT_BINDER.md) and [how the control mappings work](COMPLIANCE_MAPS.md). Your reviewers decide which rules apply. |
