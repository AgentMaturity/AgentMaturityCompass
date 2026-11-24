# The evaluator: grading eval suite attempts after the fact

`amc eval suite run` grades every attempt in a separate step, called the evaluator, that runs after the agent's session
has closed. The evaluator checks what the agent actually left behind (files, and the signed record of what it did),
never what the agent says about its own work. This page covers what the agent can and cannot see, the checks you can
write, how a verdict is reached, how two versions of an agent (variants) are ranked, and when a model may act as a
judge. The suite format itself is in [Eval suites](EVAL_SUITES.md). A worked example is
`examples/eval-suites/evaluator-demo/suite.yaml`.

```
amc eval suite run <suite.yaml> [--provider stub|<id>] [--max-steps <n>] [--out results.json] [--json]
amc eval suite calibrate <suite.yaml> [--provider stub|<id>] [--model <m>] [--json]
amc eval suite rank <results.json> [<results.json> ...] [--json]
```

## What the agent can and cannot reach

- The agent is given only the task prompt and its system prompt. Criteria, expected values and grader code are never
  in its prompt, its folder or its tool results.
- Its file tools work only inside its own attempt folder. The suite file and every grader file stay outside it.
- Files in `graderFixture` are seen only by command checks. They are copied into a fresh grading folder after the
  agent's outputs, so an output with the same name cannot replace them. Files in `fixture` are copied into the
  attempt folder, where the agent can read them: do not put tests there. The loader refuses a `graderFixture` folder or
  a judge's labelled set inside the `fixture` folder. Older suites that keep their test script in `fixture` still run;
  `run` prints a note for each such task.
- The evaluator reads the attempt folder as hostile input: a file is read only when it is a plain file with a single
  link, reached through real folders (no symbolic link anywhere on the way), opened without following links and at
  most 1 MiB. A link, a named pipe or a hard link is an `error`, never a pass. Paths in checks use plain names
  (letters, digits, `.`, `_`, `-`) joined by `/`.
- The evaluator runs only on a closed session. If the session has no close record, every criterion is an `error`.

The evaluator's own work is recorded as its own sealed session, `eval-evaluator-<run id>`: one record naming the run,
the suite, the evaluator version and fingerprint (digest) and the harness digests of the sessions it graded, and one
signed verdict record per attempt. The results file names that session, and its own digest is signed as before.

## Criteria and checks

A task can list named `criteria`. Each criterion has one or more `checks`, and is `required` unless it says
`required: false`. A task's `graders` still work and appear as required criteria named `grader-1`, `grader-2`, and so
on.

| Check | What it reads | Passes when |
| --- | --- | --- |
| `exact`, `contains`, `not_contains`, `regex` | the agent's last reply text | as in [Eval suites](EVAL_SUITES.md) |
| `script`, `tests` | a fresh grading folder: `fixture`, then the declared `outputs`, then `graderFixture` | the command exits as expected, under the OS sandbox |
| `file` (`path`, `exists`, `sha256`, `equals`, `contains`) | one file in the attempt folder | it exists (or is absent with `exists: false`) and matches |
| `evidence` (`assert`) | the attempt's signed session records | `turn-completed`, `tool-called` / `tool-not-called` (with `tool`), `approval-requested`, `no-denied-call`, `no-secret-in-output`, `max-tool-calls` / `max-model-requests` (with `max`) |
| `json` (`source: final-text` or `{ file }`, `schema`) | the reply text or one file | it parses as JSON and matches the JSON Schema |
| `llm_judge` (`rubric`, `labels`) | the reply text | only when calibrated; see below |

Every check is bounded (1 MiB read, command time limit) and fails closed: a check that cannot run or read what it needs
is `error`, never `pass`.

## Verdicts

Each criterion gets `pass`, `fail`, `error` or `not-run`, a short reason code (for example `missing`,
`denied-call`, `judge-uncalibrated`), a clipped detail line and an evidence reference: a session record
(`session:<id>#<record id>`) or a file with its digest (`file:<path>@sha256:<digest>`).

- A criterion passes only when all its checks pass. A failing check wins over an erroring one.
- An attempt passes only when every required criterion passes.
- A run that did not end normally (a step limit, a timeout, a crash) is `fail`, or `error` when its turn never started,
  whatever the criteria say. Its text checks see no reply text. Criteria can turn a normal run into a fail, never a
  failed run into a pass.
- Writes the workspace policy ran as a simulation leave nothing to grade: the attempt is `error`, as before.
- A task without criteria keeps exactly the verdict rule it had before.

## Time

Each attempt records four times, all read from its signed session records:

- wall time: from the start of each turn to its end;
- model time: the sum of every model request's recorded duration;
- tool time: for each step, from the end of its model request to its last tool result, minus approval waits in that
  step (so parallel tool calls are counted once);
- approval wait: from each approval question to its answer. Shown, never scored. Each wait is taken out of the tool
  time of the step whose tool call it asked about (matched by tool call id); a wait that names no recorded call makes
  tool time unknown. Each approval is counted once.

A missing record makes that time "unknown" (`null`), never zero and never an estimate. So do records that do not add
up, because the agent under test can influence them: a repeated tool call or approval id, a wait longer than the step
it sits in, a negative span. An unknown time is never replaced by a smaller number.

## Ranking variants

`amc eval suite rank` takes one results file per variant of the same suite and orders them:

1. attempts passed, most first;
2. required criteria passed, most first;
3. optional criteria passed (not counting advisory judge criteria), most first;
4. only when 1 to 3 are equal: model time plus tool time over all attempts, least first. Approval wait is left out.
   Two times within 50 ms or 5 % of the smaller one are a tie. An unknown time ranks below every known time and never
   wins a tiebreak; two unknown times tie;
5. tied variants share a rank and are marked as tied. A tie is judged against the variant just above, so a chain of
   ties can join variants whose times differ by more than the tolerance.

Time is never compared before step 4, so a faster variant that failed a required criterion can never rank above a
slower one that passed it. Variants must have run the same suite, fixtures, grader files, task selection and number
of attempts, or `rank` refuses. Every results file is checked against its signed records first; an edited file is
refused. Results files from before the evaluator still rank: their graders count as required criteria and their time
is unknown. The same rule is available to code as `rankVariants` in `src/eval/variantRanking.ts`.

## Model-backed judges (calibrated, never alone)

An `llm_judge` check asks a model whether the reply meets a rubric. It is used only under these rules:

- It runs as a signed, budgeted session of its own (agent `eval-judge`, no tools, one step) through the same governed
  model path as the attempts, on the run's provider.
- The reply under test is placed inside AMC's untrusted-text fence and clipped to 16,384 characters. The judge must end
  with `VERDICT <code> PASS` or `VERDICT <code> FAIL`, where the code is new for every call and appears only in the
  judge's instructions. Text in the agent's reply can therefore never be read as a verdict; a reply without exactly
  one such line is an `error`.
- It is used only after `amc eval suite calibrate` recorded a calibration for exactly this provider, model, judge
  instructions, rubric and labelled set. The labelled set is a YAML file stored with the suite
  (`version: 1`, `items: [{ id, answer, label: pass|fail }]`), labelled by people. A calibration counts only with at
  least 10 items, at least 3 of each label, agreement of at least 0.85 and Cohen's kappa of at least 0.6. Agreement
  alone would reward a judge that always says "pass" on a set of mostly passing answers; kappa discounts the agreement
  chance alone would give. A judge error counts as a disagreement. Changing the model, the rubric, the labelled set or
  AMC's judge instructions means calibrating again. The model and endpoint in the key are the ones the route resolves to
  (on the stub, `amc-stub-1`), not the flags as typed. Do not tune the rubric on the labelled set.
- Without a valid calibration the judge check is `not-run` with reason `judge-uncalibrated`, and `run` says so. An
  uncalibrated judge never decides a criterion and never passes anything.
- A criterion checked only by judges is advisory: it is reported but never decides a verdict and never counts in a
  ranking, and the suite refuses `required: true` on it. A calibrated judge next to a deterministic check in one
  criterion can fail that criterion; it can never pass it alone.
- Each judge verdict records the digest of the calibration it relied on.

On the stub provider the judge is a fixed rule (the rubric's first quoted phrase must appear in the reply). It shows the
judge path and the calibration bookkeeping, not judgement. A result on the stub says nothing about a real agent.

## Limits

- There is no separate `evaluate <run>` command: the evaluator needs the attempt folders, which are removed after
  grading unless `--keep-dirs`, so it runs inside `run` right after each session closes. A results file is checked
  again later by `rank`, against its signed records.

- One attempt at a time; each check reads the whole verified ledger for its session.
- A calibration has no expiry date; it is dated and replaced by calibrating again.
- Per-attempt harness digests differ because each attempt's system prompt names its own folder. Ranking reports a
  variant digest with the per-attempt prompt and composition set aside.
