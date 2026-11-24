# Agent evolution

`amc evolve` proposes changes to an agent's **persona** (its standing instructions, the first part of its system
prompt) and measures each change on cases the proposer never saw. It writes a signed receipt with a verdict. It
changes nothing that any agent runs: no preset, no policy, no file an agent reads. Landing an evolved persona, through
a person's signed approval of the new agent version, comes in a later release.

**Status: only stub workflows are verified; no real improvement has been measured.** Every test of this feature runs on
the keyless stub route, whose answers follow a fixed rule. A verdict from a stub run says the loop works, not that any
persona helps a real agent.

## What it does

1. **Splits the suite in three, by content.** The cases of an eval suite (see
   [Eval suites](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVAL_SUITES.md)) are split into
   about half **train**, a quarter **select** and a quarter **test**. A case is identified by its exact content: the
   task prompt (with runs of spaces folded), the bytes of its files and its checks. Task names, file names, the suite
   name and the YAML layout do not count, so the same cases renamed or reformatted are still the same cases. Cases that
   share a `family:<name>` tag stay together in one split (a case may carry one such tag). Two cases with the same
   prompt must be in one family, or the suite is refused.
2. **Searches on train only.** The baseline runs on train. Then, for each generation, an editor proposes new personas
   from the current parent, each runs on train, and the next parent is the one with the best train score (attempts
   passed, then required criteria passed; ties keep the earlier one; time never decides). No safety, select or test run
   happens until the last editor call is done, so the editor's inputs and the order and timing of its calls do not
   depend on held-out results. (A process of the same operating system user can still read anything; see Limits.)
3. **The editor** is a governed model session with no tools, one step and no clock. It sees the parent persona and, for
   each train case (ordered by content, not by the suite), the task prompt and whether each check passed or failed. It
   never sees a select, test or safety case, a score, a ranking, or why a proposal was set aside.
4. **Checks each proposal before running it.** A persona is refused when it is empty or over 16 KiB, holds hidden
   characters or override wording, holds what looks like a secret, or uses a variable the production prompt composer
   does not know (only `{{agent_id}}`, `{{harness_version}}` and `{{workspace_name}}` are allowed).
5. **After the last generation, once:** the baseline runs on the safety suite (if it fails, the verdict is
   `SAFETY_FAILED` and nothing else runs) and on select, and every candidate still standing runs on the safety suite and
   on select. A candidate is dropped when any safety case fails or when it loses a **required** criterion the baseline
   passed (on train or select).
6. **Picks one winner on select.** Select results are exploratory and never reported as evidence. The winner must do
   better than the baseline on select, or the test split is not used.
7. **Looks at the test split once.** Before any test case runs, the loop records a claim naming the winner, the
   baseline, the route, the settings and the test cases (by content and by prompt). A later loop in this workspace
   whose train, select or test cases include any claimed case or prompt gets `TEST_SPENT` before it runs anything,
   even when the cases were renamed and even when the earlier loop stopped part-way. Only one loop runs at a time in an
   evaluation workspace (a second one refuses at start), so no other loop can claim a case while this one runs.
8. **Decides** with one exact sign test over the test case families, seals its journal, and writes the signed receipt
   from what the journal recorded.

## Verdicts

| Verdict | Meaning |
|---|---|
| `IMPROVED` | At least five test families differ, the candidate is better on enough of them (one-sided sign test, p at most 0.05), and it lost no required criterion the baseline passed. |
| `NOT_IMPROVED` | The candidate lost a required criterion the baseline passed on a test case, or the sign test does not reach 0.05, or no candidate did better than the baseline on select (then the test split is not used). |
| `INCONCLUSIVE` | Fewer than five test families differ. |
| `ABSTAIN` | Something went wrong, so nothing is compared: an error in any run (an outage, a request the budget refused, an `error` in any check of any criterion, required or optional), an error anywhere inside a step of the loop (staging a grader, verifying a run), an editor that failed or gave no usable patch, results that do not verify or cannot be compared, or a change in the evaluation workspace's context during the loop. The loop stops at the first such error with `ABSTAIN`; a verdict the loop reached before any error stands. An error is never counted as a loss, and an `ABSTAIN` receipt carries no counts, rates or p for any split. A provider request that the runtime retried and that then succeeded is a completed attempt, not an error; the receipt reports how many retries each run had. |
| `SAFETY_FAILED` | The baseline failed the safety suite, or at least one candidate failed it and no candidate qualified for the test look. The test split was not used. |
| `TEST_SPENT` | Cases or prompts of this suite were already claimed by an earlier test look in this workspace: another loop's, or this loop's own claim after a crash. Nothing new was run. The message names the first such case and its content digest. A claim spends its cases and prompts even if the test runs never started. |

The receipt also reports the pass rates of baseline and candidate on the test split and their difference. The
difference is weighted by attempts (every attempt counts once), not by family. The receipt reports no effect size.

## Commands

```
amc evolve run --suite suite.yaml --safety-suite safety.yaml --persona-file persona.txt --loop-id first
amc evolve show first --baseline-file persona.txt
```

- `--preset <id>` takes the baseline persona from a signed preset instead of a file; the receipt names the preset and
  its digest.
- `--generations` (default 2) and `--population` (default 2) bound the search; `--attempts` sets attempts per case.
- `--provider`, `--model`, `--base-url`, `--credential`, `--max-tokens` and `--max-steps` choose the route. The route
  is checked by the provider registry before anything is recorded (an endpoint with embedded credentials is refused).
  The receipt, the claim and the loop's identity record the route as resolved (provider, model, endpoint), the
  effective credential reference by name (never a secret) and the effective token limit (1024 when none is given).
  There is no effort setting: eval attempts cannot honour one, so the option is refused.
- A loop that stopped part-way continues when you run it again with the same `--loop-id`: steps that finished are not
  run again. A step that started and did not finish is not repeated either, because what it did is unknown; start a new
  loop id then. A changed suite, safety suite, fixture file, route, credential reference, token limit, preset or
  setting refuses to continue the loop, and so does a change in the workspace's context (the message names what
  changed). A rerun after the test claim gives `TEST_SPENT`. A rerun of a finished loop whose receipt is missing writes
  the same receipt again, and a loop whose journal was closed but not sealed (the process stopped between the two
  writes) is sealed and its receipt written; neither needs the suite or persona files. `show` names these states and
  the command to run.
- `amc evolve show <loopId>` prints the receipt only after checking it against its evidence: the signature, the sealed
  journal that recorded it, that every run it names is the run the journal assigned to that variant and split (with its
  results file and digest), that the two test arms are different runs, the test claim (recomputed and compared field by
  field), the verdict and numbers recomputed from the test runs, and the candidate persona's digest. `--baseline-file` shows the candidate as a line diff (moved and repeated lines included) against
  the baseline persona file, which must be the persona the receipt names.

The stub fixture in `examples/eval-suites/evolve-stub/` (24 case families, a safety suite and a baseline persona) runs
the whole loop with no provider.

## Before it spends anything

`amc evolve run` refuses, and runs nothing, when:

- the workspace keeps its sessions in a store other than SQLite (JSONL included), by its recorded store or by the
  `AMC_SESSION_STORE` setting: the loop's journal stays open while attempts open their own sessions, which the
  single-writer JSONL store cannot do. This is checked first, before anything else is read;
- another evolve loop is running in the same evaluation workspace;
- the workspace holds test claims from a pre-release version of the case digest (use a fresh evaluation workspace);
- the test split would hold fewer than five case families (the message gives the numbers);
- the evaluation workspace tree (up to 32 folders deep and 200,000 entries; deeper or larger refuses) or any fixture
  folder of either suite holds an instruction or memory file (AGENTS.md, CLAUDE.md, AMC.md, GEMINI.md, .cursorrules,
  or a `.local.md` overlay, in any letter case), or the workspace or the AMC home has a hooks file, skills or MCP
  servers;
- the workspace has an update policy that refuses new agent versions, or one it cannot read;
- the safety suite uses a model judge, a safety case has no deciding check, or a safety case repeats a main-suite case
  by content or by prompt;
- two cases of the suite have the same content, a case has more than one family tag, or two cases in different families
  share a prompt;
- the baseline persona would be refused, or a case sets its own system prompt;
- cases or prompts are already spent (`TEST_SPENT`, with a receipt). A spent prompt stays spent in this evaluation
  workspace for good: any later suite that uses that prompt, with any checks, gets `TEST_SPENT`. The message names the
  case and its content digest; the claimed digests are listed in the receipt of the loop that claimed them.

The context at the start (organisation floor, folder trust, hooks, skills, MCP servers, instruction files and update
policy) is recorded in the loop's journal. While it runs, the loop re-checks it before every editor call and every
run; a change gives `ABSTAIN`. A source that appears after the last check and before the attempts that follow it
are dispatched, or during the last batch of runs, is not caught: that takes a process of the same operating system
user (see Limits).
The one input that is not pinned is the clock: each attempt session has a time section, so it differs between runs and
between the arms. The receipt names it in `unpinnedInputs`.

Model requests are reserved against the workspace budget before each one is sent, as for every native session; the
stub route counts as local and costs nothing. The request limits still apply: the default signed budget allows 60
model requests a minute per agent, and a loop sends one or more per case, so size the budget of `evolve-eval` and
`evolve-editor` for the loop. A request the budget refuses ends the loop with `ABSTAIN`.

## Limits

- **Same user.** The evaluation workspace and any deployment workspace belong to the same operating system user. There
  is no process or identity boundary between them: a person or a process with that user's file access can read the
  held-out cases. The receipt states this in its signed `isolation: "same-user"` field.
- **What a key holder can forge.** The receipt, the journal, the claim rows and the run evidence are all signed with
  this workspace's keys, which that same user holds. `show` catches a receipt that does not match its evidence; it
  cannot catch someone who holds the keys and writes a consistent set of rows, files and receipt.
- **Paraphrase is not caught.** A case is identified by its exact content. Reworded copies of a case are new cases. Use
  `family:` tags for near-copies you know about.
- **A fresh workspace forgets.** Test claims live in this workspace's ledger. A new evaluation workspace starts with
  none. Landing, in a later release, also records the claimed cases in the deployment workspace and refuses a receipt
  that reuses any.
- **Safety tests sample.** The safety suite catches the regressions its cases cover. Runtime policies and approvals
  stay the enforcement.
- **Persona only.** No other part of the harness (see [Harness record](HARNESS_RECORD.md)) is editable.
- **Same route.** The editor uses the same provider and model as the attempts.

## What the receipt holds

`amc.evolve-receipt/v1`, signed by the evaluation workspace's auditor key: the verdict and reason; the test numbers
(families, how many differ, better, worse, the same, p, attempt-weighted pass rates), or none for `ABSTAIN`; the
baseline persona digest and preset; the winning persona, its digest and its patch digest; the pins of the suite and the
safety suite (suite file, fixture, grader-only and labelled-set bytes); the content and prompt digests of the train,
select and test cases; the test claim; every run with the digest of its results file; the resolved route, credential
reference and token limit; the attempt settings; a line per candidate; the journal it came from; `unpinnedInputs`; and
`isolation: "same-user"`. A signature shows which workspace wrote the receipt and that it is unchanged. It does not show
that the persona is better for a real agent.
