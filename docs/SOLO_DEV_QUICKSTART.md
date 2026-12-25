# Solo Developer Quickstart

[Install the source build](INSTALL.md#option-b-from-github-development) or follow [one recorded action](START_HERE.md#first-recorded-action) in the browser.
In an empty folder, type `amc chat --provider stub --tools none`.
Ask “Which train has no departure time?” and use made-up data.
The recorder repeats your text. Type `/exit`, then `amc session check`. It says what to do when it cannot confirm the key yet.
For a real answer, type `amc chat` and choose an AI. Check who receives your question before sending it.

## Try a task on your own

Open **Chat** and leave **Only this chat** selected. Check where your words will go. Use fictional data. Made-up answers repeat your input for free. A [connected AI](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) lets you check the quality of an answer.

1. **Give it a narrow job.** For example, ask it to list missing times in a fictional timetable. Tell it to flag gaps and leave the timetable unchanged.
2. **Test the boundary.** Try a second example that asks the agent to invent a time. Compare each reply with the input and your limits. A word match can miss a wrong answer.
3. **Keep the record.** Choose **Recorded** under the answer to open **Evidence**. Check what AMC recorded.

For a guided test, sign in on this computer as the local owner of a writable workspace. On **Home**, open **More** and choose **Try a guided example**. Pick a field and choose **Use this example** or **Write my own task**. When the record verifies, choose **Save evidence** and keep the check code separately. [Run the same task again](A4_FORGE.md#run-the-same-task-with-another-example) if the result met your requirements and the record verified.

This test uses no tools. You can do this on your own. For a real release from an Industry Pack, [invite the required reviewers](A4_FORGE.md#approvals-and-separation-of-duties). A practice project records self-approval and stops before release.

## Use an existing agent

With a [source build](INSTALL.md#option-b-from-github-development), open a terminal in your project folder. In a folder with files, type `amc menu` and choose **Watch Claude Code as it works** or **Watch Codex as it works** if offered. Review any proposed changes to the project before you enable recording. Check [which actions your setup captures](ADAPTER_COMPATIBILITY.md).

For a local model or another framework, [start with its example](agent-framework-compatibility.md#try-one-local-model). If you prefer to run a task through AMC directly, use `amc agent-loop guide` and follow the [native workflow](QUICKSTART.md#give-an-agent-a-job).

## Read the first score

Run `amc --no-menu` in the workspace to inspect the evidence baseline. Look for missing observations before changing the agent. A low score can reflect limited coverage. A high score cannot establish that a particular reply is safe. [Read how AMC treats evidence](EVIDENCE_TRUST.md) or [troubleshoot the first run](TROUBLESHOOTING.md#first-run-problems).
