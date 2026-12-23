# Solo Developer Quickstart

[Install the source build](INSTALL.md#option-b-from-github-development).
In an empty folder, type `amc chat --provider stub --tools none`.
Ask “Which train has no departure time?” and use made-up data.
The recorder repeats your text. Type `/exit`, then `amc verify`.
For a real answer, type `amc chat --tools none`. Check who receives your question before sending it.

## Try a task on your own

Open AMC directly on this computer as a local owner. The guided preview needs a writable workspace. On Home, select **Build an agent**. From Agent projects, select **Choose a task**. Start with the [recorded example](START_HERE.md#first-recorded-action) or choose **Write my own task**. The made-up answer echoes your input for free. A [connected model](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) lets you check the quality of an answer. Use fictional data until you have reviewed who receives it.

1. **Give it a narrow job.** For example, ask it to list missing times in a fictional timetable. Tell it to flag gaps and leave the timetable unchanged.
2. **Test the boundary.** Try a second example that asks the agent to invent a time. Compare each reply with the input and your limits. A word match can miss a wrong answer.
3. **Keep the record.** If AMC verifies the record and offers to save it, save the file. Store the check code separately. [Run the same task again](A4_FORGE.md#run-the-same-task-with-another-example) if the result met your requirements and the record verified.

This test uses no tools. You can do this on your own. For a real release from an Industry Pack, [invite the required reviewers](A4_FORGE.md#approvals-and-separation-of-duties). A practice project records self-approval and stops before release.

## Use an existing agent

With a [source build](INSTALL.md#option-b-from-github-development), open a terminal in your project folder. Type `amc` and choose the menu option for Claude Code or Codex if it appears. Review any proposed changes to the project before you enable recording. Check [which actions your setup captures](ADAPTER_COMPATIBILITY.md).

For a local model or another framework, [start with its example](agent-framework-compatibility.md#try-one-local-model). If you prefer to run a task through AMC directly, use `amc agent-loop guide` and follow the [native workflow](QUICKSTART.md#give-an-agent-a-job).

## Read the first score

Run `amc --no-menu` in the workspace to inspect the evidence baseline. Look for missing observations before changing the agent. A low score can reflect limited coverage. A high score cannot establish that a particular reply is safe. [Read how AMC treats evidence](EVIDENCE_TRUST.md) or [troubleshoot the first run](TROUBLESHOOTING.md#first-run-problems).
