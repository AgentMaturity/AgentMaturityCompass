# Agent evolution

`amc evolve` proposes changes to an agent's **persona** (its standing instructions, the first part of its system
prompt) and measures each change on cases the proposer never saw. It writes a signed receipt with a verdict. It
changes nothing that any agent runs: no preset, no policy, no file an agent reads. Landing an evolved persona, through
a person's signed approval of the new agent version, comes in a later release.

**Status: only stub workflows are verified; no real improvement has been measured.** Every test of this feature runs on
the keyless stub route, whose answers follow a fixed rule. A verdict from a stub run says the loop works, not that any
persona helps a real agent. Most small suites run with a real model will read `INCONCLUSIVE`.

## What it does

1. **Splits the suite in three, by content.** The cases of an eval suite (see
   [Eval suites](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/EVAL_SUITES.md)) are split into
   about half **train**, a quarter **select** and a quarter **test**. A case is identified by its content: the task
   prompt, the bytes of its files and its checks. Task names, file names, the suite name and the YAML layout do not
   count, so the same cases renamed or reformatted are still the same cases. Cases that share a `family:<name>` tag stay
   together in one split; use it for near-copies of one case.
2. **Runs the baseline** persona on the safety suite, train and select.
3. **Asks an editor for a new persona.** The editor is a governed model session with no tools and one step. It sees
   the current persona and, for each train case, the task prompt and whether each check passed or failed. It never
   sees a select, test or safety case, a score, a ranking, or why an earlier proposal was set aside.
4. **Checks the proposal before running it.** A persona is refused when it is empty or over 16 KiB, holds hidden
   characters or override wording, holds what looks like a secret, or uses a variable the production prompt composer
   does not know (only `{{agent_id}}`, `{{harness_version}}` and `{{workspace_name}}` are allowed).
5. **Runs each candidate** on train and the safety suite, and on select when it is still in the running. A candidate
   is set aside when any safety case fails, when it loses a check the baseline passed, or when an attempt errors.
6. **Picks one winner on select.** Select results only steer the search; they are exploratory and are never reported as
   evidence. The winner must do better than the baseline on select, or the test split is not used.
7. **Looks at the test split once.** Before any test case runs, the loop records a claim naming the winner, the
   baseline, the settings and the test cases. Any later loop in this workspace that would use one of those cases is
   refused with `TEST_SPENT`, even when the cases were renamed, and even when the earlier loop stopped part-way.
8. **Decides** with one exact sign test over the test case families and writes a signed receipt.

## Verdicts

| Verdict | Meaning |
|---|---|
| `IMPROVED` | At least five test families differ, the candidate is better on enough of them (one-sided sign test, p at most 0.05), and it lost no check the baseline passed. |
| `NOT_IMPROVED` | The candidate lost a check the baseline passed, or the sign test does not reach 0.05, or no candidate did better than the baseline on select (then the test split is not used). |
| `INCONCLUSIVE` | Fewer than five test families differ. |
| `ABSTAIN` | An attempt errored or never ran (an outage, a refused request), or the results did not verify or cannot be compared. An error is never counted as a loss. |
| `SAFETY_FAILED` | No candidate passed the safety suite. |
| `TEST_SPENT` | The test cases were already looked at by an earlier loop. Add new case families for a fresh test split. |

The receipt also reports the pass rates of baseline and candidate on the test split and their difference. It reports no
effect size.

## Commands

```
amc evolve run --suite suite.yaml --safety-suite safety.yaml --persona-file persona.txt --loop-id first
amc evolve show first
```

- `--preset <id>` takes the baseline persona from a signed preset instead of a file; the receipt names the preset and
  its digest.
- `--generations` (default 2) and `--population` (default 2) bound the search; `--attempts` sets attempts per case.
- `--provider`, `--model`, `--max-tokens` and `--max-steps` choose the route. There is no effort setting: eval attempts
  cannot honour one, so the option is refused.
- A loop that stopped part-way continues when you run it again with the same `--loop-id`. Steps that finished are not
  run again. A step that started and did not finish is not repeated either, because what it did is unknown; start a
  new loop id then. A rerun after the test claim gives `TEST_SPENT`.
- `amc evolve show <loopId>` checks the receipt's signature and prints the verdict, the numbers, each candidate, and
  the winning persona (`--baseline-file` shows it as a change against the baseline).

The stub fixture in `examples/eval-suites/evolve-stub/` (24 case families, a safety suite and a baseline persona) runs
the whole loop with no provider.

## Before it spends anything

`amc evolve run` refuses, and runs nothing, when:

- the test split would hold fewer than five case families (the message gives the numbers);
- the evaluation workspace has instruction or memory files (AGENTS.md, CLAUDE.md and the like), a hooks file, skills
  or MCP servers, because they could shape or watch the candidates' attempts;
- the workspace has an update policy that refuses new agent versions (each candidate persona is a new version);
- the safety suite uses a model judge, or a safety case has no deciding check;
- the baseline persona would be refused, or a case sets its own system prompt;
- the test cases are already spent (`TEST_SPENT`, with a receipt).

Model requests are reserved against the workspace budget before each one is sent, as for every native session; the
stub route counts as local and costs nothing. The request limits still apply: the default signed budget allows 60 model requests a minute per
agent, and a loop sends one or more per case, so size the budget of `evolve-eval` and `evolve-editor` for the loop. A
request the budget refuses is an error, so the loop reads `ABSTAIN`, never a worse result.

## Limits

- **Same user.** The evaluation workspace and any deployment workspace belong to the same operating system user. There
  is no process or identity boundary between them: a person or a process with that user's file access can read the
  held-out cases. The receipt states this in its signed `isolation: "same-user"` field.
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
(families, how many differ, better, worse, the same, p, pass rates); the baseline persona digest and preset; the winning
persona, its digest and its patch digest; the content digests of the train, select and test cases; the test claim; the
safety suite digest and runs; the route and attempt settings; a line per candidate; the journal session it came from;
and `isolation: "same-user"`. A signature shows which workspace wrote the receipt and that it is unchanged. It does not
show that the persona is better for a real agent.
