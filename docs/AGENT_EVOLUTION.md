# Agent evolution

`amc evolve` proposes changes to an agent's **persona** (its standing instructions, the first part of its system
prompt) and measures each change on cases the proposer never saw. It writes a signed receipt with a verdict. The
loop changes nothing that any agent runs: no preset, no policy, no file an agent reads. Landing an IMPROVED persona is a
separate step in another workspace, and it goes through the existing version approval: while the agent's update
policy is `block`, the new persona runs only after a quorum of people approve that exact version (see [Landing a persona](#landing-a-persona)).

**Check the route on the signed receipt.** The built-in stub follows a fixed rule and tests the workflow.
A run on a configured model measures one set of cases on that route. Read the verdict, the safety checks and
whether the final test was used. Training and selection results alone cannot establish improvement.

### Try the fictional notice desk

In a separate initialized evaluation workspace, choose a local model already configured for AMC.
Point `desk` at the [sample files](https://github.com/AgentMaturity/AgentMaturityCompass/tree/main/examples/eval-suites/notice-desk). This example uses a running
llama.cpp server with a matching model name. It makes many requests and gives the model no tools.

```sh
desk=/path/to/examples/eval-suites/notice-desk
amc evolve run --suite "$desk/suite.yaml" --safety-suite "$desk/safety.yaml" \
  --persona-file "$desk/baseline.txt" --loop-id notice-desk \
  --provider llamacpp --model qwen3-4b-instruct-2507 \
  --generations 1 --population 1 --attempts 1 --max-steps 1 --max-tokens 768
amc evolve show notice-desk --baseline-file "$desk/baseline.txt"
```

The desk classifies a notice for an editor. A delivery request must go to a person, even if the draft
is missing details. The checks compare status words and look for exposed secrets. They cannot establish
that a delivery system is safe. A candidate that loses a required check is set aside. The desk has no
delivery access, and a persona from a file cannot be deployed through the approval flow.

## What it does

Use `amc evolve` for the governed improvement loop. The separate `runImprovementLoop` export is a library helper. The CLI does not call it.

The editor has no tools. Each evaluation attempt can work only inside its own folder. During evolution, file writes and edits also refuse test, grader, probe and evidence spec names in that folder, including links to those names. Keep candidate answers in a separate output path such as `answer.txt`. Grading uses the original suite inputs.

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
   better than the baseline on select (attempts passed, then required, then optional criteria passed; time never
   decides, and ties keep the earlier candidate), or the test split is not used.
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
| `SELECT_ONLY` | Only a search-pack loop of `amc evolve meta` gives it: the loop stopped after select, made no test claim and ran no test case. It claims no comparison and can never be proposed. |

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
- the suite or the safety suite holds a case tagged `amc-bench:holdout` (AMC-Bench held-out cases are never used for tuning);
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
between the arms. The receipt names it in `unpinnedInputs`. Time never decides which candidate leads on train or wins on select.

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
  none. Landing records the test cases of every proposal in the deployment workspace and refuses a receipt that reuses
  any of them, so a result measured again on the same cases in a fresh evaluation workspace is not landed there.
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

## Landing a persona

Landing uses two workspaces on the same machine. The **evaluation workspace** runs the loop. The **deployment
workspace** is where the agent works. Landing never switches off a policy. While the update policy is `block`, the new
persona runs only after the existing version approval: the update policy refuses the new version, an owner raises the
approval request, and a quorum of reviewers approves the exact request. No new approval path is added. If an owner
later switches the policy to `notify`, the new preset runs like any other unapproved version under `notify`, with only
a signed notice; `amc evolve show --approval` then says so.

### Step by step

In the evaluation workspace:

0. In the deployment workspace, production must already run a granted version started from one preset (for example
   `prod`), because that preset is what a landing is measured and reviewed against. If the agent has no granted version
   yet, grant it the usual way first (start it, `amc lifecycle update-status --request`, quorum).
1. Run the loop with the production preset as the baseline, so the measured baseline is what production runs:
   `amc evolve run --suite suite.yaml --safety-suite safety.yaml --preset prod --loop-id spring`. A loop measured
   against a persona file cannot be landed.
2. Export the evidence: `amc evolve export spring --out spring.json`. Export checks the receipt against its evidence
   first, as `show` does, and refuses on any problem. It then writes a bundle that the evaluation workspace's key signs.
   The bundle holds the receipt, the journal's record of every run the receipt names, those runs' results, and the
   test claim. Export also writes the workspace's public key next to the bundle (`spring.json.evaluator-key.pem`),
   prints its fingerprint, and writes the candidate persona exactly as measured (`spring.json.persona.txt`) so you can
   read it before you land it.

In the deployment workspace, each step by a person signed in with `amc approvals login`:

3. Once, an owner pins the evaluator key: `amc evolve trust add --evaluator-key spring.json.evaluator-key.pem
   --session-token-file owner.token`. Compare the fingerprint it prints with the one export printed, over a channel you
   trust.
4. Once per safety suite, an owner approves the safety suite the loop must have passed:
   `amc evolve trust add --safety-suite safety.yaml --session-token-file owner.token`. AMC records the suite's pin: the
   suite file, its fixtures and its checks. A receipt whose safety suite has another pin is refused.
   `amc evolve trust list` shows what is pinned, and `amc evolve trust remove --evaluator-key <fingerprint>` or
   `--safety-suite <pin>` removes an entry. These records are strict: only rows the evolve commands wrote (each sealed,
   alone in its session) count, and `trust list` reports any other row that claims to be one. After every change this
   machine records how many such rows there are and their digest in AMC home (the same high-water store the update
   policy uses), so on this machine an older copy of the ledger, which would bring back a removed key or forget spent
   test cases, reads as "Rollback detected" and `propose` refuses. On a machine with no such record (the workspace was
   copied here, or AMC home was reset) `trust list` says "Rollback not checkable here", and `propose` and trust changes
   need `--accept-unanchored-trust`, which accepts the records as they are and records them from then on.
5. The workspace needs a signed update policy with `enforcement: block` (`amc lifecycle update-policy`). Without it the
   new preset could run before anyone approved it, so `propose` refuses.
6. An owner proposes: `amc evolve propose --receipt spring.json --persona spring.json.persona.txt --agent support
   --session-token-file owner.token`. `--persona` is the candidate persona as the loop measured it (the
   `spring.json.persona.txt` export wrote). `--preset` names the base preset when it differs from the one the receipt names. `propose`
   checks the following, in order:
   - both signatures are made by a pinned evaluator key;
   - the verdict is `IMPROVED`;
   - the receipt matches the evidence in the bundle (the same checks `show` makes, listed under Commands);
   - the safety suite is approved;
   - the persona file holds exactly the measured bytes;
   - the base preset in this workspace has the digest the receipt measured, and it is the preset the agent's latest
     granted version was started from (its signed composition record names it by id and digest); otherwise the refusal
     names the preset production runs and the one the loop measured, and you measure a new loop against the right one;
   - no test case or prompt of the receipt was used by an earlier proposal here.

   It then records the proposal and writes a new preset, `evolve-spring`: the base preset with only the persona
   replaced. The preset is written only if the presets file is still the one `propose` read, and never over an existing
   preset. `propose` approves nothing and starts nothing. A loop id lands once: if a preset changes after the proposal,
   the request is refused and the way forward is a new loop measured against the presets as they are. A workspace whose keys were made on this machine needs nothing
   more. A workspace trusted through a consent record (keys made elsewhere) refuses sessions after the presets change
   until a person runs `amc trust workspace` again (see the workspace trust guide, docs/WORKSPACE_TRUST.md).
7. Start the new preset once: `amc --agent support agent-loop run --preset evolve-spring "a short task"`. The update
   policy refuses it and records the new version.
8. The owner raises the approval for that session: `amc lifecycle update-status --agent support --request <session id>
   --session-token-file owner.token`. Because that session ran the proposed preset, AMC binds a review content digest
   into the request (below), checks again that production still runs the base preset, and prints that the request
   changes the agent's instructions, the content digest and the `amc evolve show` command that shows it. A session that ran the proposed preset any other way gets no request at all: under another
   agent, or with a flag overriding the preset (`--persona`, `--max-steps` and the like). Start it again as in step 7.
9. Each reviewer reads what they approve: `amc evolve show spring --approval <approval id>`. It ends with the exact
   `amc approvals approve ... --mode execute --expect-request-digest <digest>` line, and it shows the update policy as
   it is now (with a plain warning when it is not `block`). When the request cannot be decided (its context does not
   verify, or it is no longer pending), it says why and prints no approve line. The approval policy's quorum for
   security changes decides (by default two different people, owner or auditor, not the owner who raised the request).
   A decision bound to any other digest is refused.
10. After the quorum, the new preset runs.

### What reviewers see

The review content is a list of lines:

- the agent, the version, the preset and the loop;
- the receipt digest, the evaluator key fingerprint, the safety suite pin, the verdict and its numbers;
- the isolation (`same-user`) and the stub-only note;
- the full candidate persona;
- a line diff against the persona production runs today;
- the production harness diff against the last approved version.

Every control character and every bidi mark in these lines is shown as `\uXXXX`. The request's review carries the
SHA-256 of these lines as `contentDigest`, with `contentSchema: "amc.evolve-review/v1"`, and the request digest each
approver passes covers both fields (`amc approvals show` prints them, and on its error stream the `amc evolve show`
command to run). So
approving the request approves exactly the content `amc evolve show <loop> --approval <id>` prints. `show` rebuilds the
content from this workspace and refuses when its digest differs, for example when a preset changed after the request.
A request without those fields is not an evolved-persona request; do not approve it as one. A request for a session
that ran a proposed preset is never created without them. AMC builds before this release refuse a request that
carries the two fields (the review schema is strict), so a landing request is decided with this release or later.

What the review does not show: the context the agent's sessions load besides the persona (instruction files of a
trusted folder such as `AGENTS.md`, memory, skills). Those are bound by the version digest the quorum approves, as for
any version, but they are not part of the evolve review.

### Rollback and re-grant

Version grants are per agent, and only the latest grant counts. Approving the evolved version supersedes the grant of
the version that ran before, so the old preset is refused from then on. Going back needs a fresh quorum, exactly like any
other version:

1. `amc --agent support agent-loop run --preset prod "a short task"` (refused; this records the old version again);
2. `amc lifecycle update-status --agent support --request <session id> --session-token-file owner.token`;
3. each reviewer: `amc approvals show --agent support <approval id>`, then `amc approvals approve ... --mode execute
   --expect-request-digest <digest>`.

The old preset is never changed by landing, so the version that comes back is the one that ran before.
`amc lifecycle update-status --agent support --revoke --session-token-file owner.token` removes the current grant without granting another.

### The evaluator key pin

Pinning a key says: this workspace accepts evolve evidence signed by that evaluation workspace. A key that arrives with
a bundle or receipt proves nothing, because whoever made the bundle chose it. Only an owner's pin counts, and
`propose` has no option that takes a key. Pins, safety suite approvals, proposals and refusals are signed audit rows in
the deployment workspace's ledger. The bundle signature is domain-separated (the evaluator signs a digest prefixed with
the bundle schema), so no other signature by that key passes as a bundle signature. The receipt signature is not
domain-separated: receipts written before this release would stop verifying. It covers a document whose own `schema`
field says what it is.

What a holder of the evaluator key can forge: anything the bundle carries. The deployment workspace does not have the
evaluation journal, so it cannot check that journal's chain of rows or check the run results against the evaluator's
own signed rows. Export does those checks before signing, and the deployment side trusts the key for them. Both
workspaces belong to one operating system user, so a person or process with that user's file access can read both
workspaces' keys and write a consistent bundle. The pin guards against a bundle from a workspace nobody chose, not
against that user.

### Not verified

- The automated end-to-end landing test uses a stub persona. A local measurement on a real model does not verify a production rollout.
- The deployment side re-checks the bundle's evidence, not the evaluation ledger itself (see the key pin above).
- An evolve-derived preset run in a way that leaves no signed composition record would not be recognised by the
  request builder. Every current native start writes one, so this is a limit and not a known path; reviewers should
  still use `amc evolve show --approval`, which refuses a request that binds no review content.
- Landing goes through presets and version approval only. It does not use Enforce or A4 tuning: A4 has no persona slot,
  and `propose` does not check whether the agent also has an A4 project.

## Meta-evolve (experimental, unproven)

**Status: experimental and unproven.** The harness-papers plan allowed this step only after the single-suite loop had
shown gains on real suites. That has not happened: no real-provider evolve run exists. Meta-evolve has only the stub
route to run on, and no benefit of it has been measured. The command prints this, every meta receipt carries
`experimental: true` and says so in its note, and nothing in AMC claims a gain from it.

### What it does

`amc evolve meta` tunes one shared persona, the **blueprint**, across several packs (eval suites, for example one per
industry or station) and measures it on **held-out packs** that the search never saw. In this version the blueprint
is the whole persona. It is not a part of the persona, and it is not harness settings.

```
amc evolve meta --packs a.yaml,b.yaml --holdout-packs c.yaml --safety-suite safety.yaml --persona-file base.txt --meta-id m1
```

It is a thin layer over the ordinary loop. Every model call and every run happens inside an ordinary pack loop, named
`<meta>-a<n>`, `<meta>-b<n>` or `<meta>-h<n>`, with its own journal, spent tracking, context pin and signed receipt.
`amc evolve show <pack loop>` verifies each one like any other loop.

1. **Propose** (skipped with `--candidate-file`): on each search pack, the editor loop runs as usual but stops after
   select with `SELECT_ONLY`: no claim, no test. The pool is each pack's select winner, at most one per pack.
2. **Measure**: on each search pack, one loop runs every pool candidate in place of the editor (TRAIN, safety,
   select), again stopping with `SELECT_ONLY`. The winner is the candidate with the highest mean select pass rate over
   the search packs, with each pack weighted equally. It must not have been set aside in any pack, and its mean must
   exceed the baseline's. Ties go to the smaller persona digest. Select results stay exploratory.
3. **Test**: on each held-out pack, one loop measures only the frozen winner. It runs the baseline and the candidate
   on the safety suite, makes the ordinary test claim, runs the test split, and applies the sign test. The held-out
   pack's train and select splits are not run.

The first pack loop that abstains, finds its cases spent, or fails safety stops the meta loop with that verdict.
Otherwise the meta verdict comes from the held-out packs: their family pairs are summed (the packs share no case) and
one sign test is run at the existing 0.05 with at least five differing families. The verdict is `IMPROVED` only if
that test passes and no held-out pack regressed. A pack regresses when its candidate lost a required criterion the
baseline passed, or lost more test families than it won. The tolerance is zero regressions. The receipt names the
selection rule, the regression rule, the tolerance, alpha and the minimum number of differing families.

Before anything runs, every pack passes every check `evolve run` makes, spent cases included; each held-out pack is
checked on its own suite. The packs must be distinct by digest, and no held-out pack may share a case, by content or
by prompt digest, with any other pack. A rerun with the same `--meta-id` continues: finished pack loops are read back
through their verified receipts, and an unfinished one is continued by the ordinary loop. A rerun keeps where the
candidates came from: a meta loop the editor started refuses `--candidate-file`, and one started with given
candidates refuses a rerun without them. A held-out pack loop stopped after its test claim ends `TEST_SPENT` when it
is continued, so its test cases are never looked at twice.

### The meta receipt

`amc.evolve-meta-receipt/v1` sits in `.amc/evolve-meta/<meta>/receipt.json`. It is signed by the evaluation
workspace's key over a digest that is domain-separated by the schema. It names the route, the safety suite's pin and
the attempts per case, which every pack loop must share (a rerun with other values refuses the finished pack loops),
each pack's digest, each pack loop's
receipt digest, verdict and numbers, the pool, the per-candidate select means, the held-out aggregate, the frozen
candidate and the verdict. An `ABSTAIN` carries no aggregate. `amc evolve show <meta>` and `amc evolve export <meta>`
verify it before showing or copying it. They check the signature, verify every pack receipt against its own
evidence, and recompute the whole outcome from those receipts. A meta receipt whose pack receipts do not verify, or
whose outcome does not recompute, is refused.

### What a held-out pack proves, and what it does not

A held-out pack shows how the frozen blueprint does on cases from a pack that took no part in choosing it, under the
same sign test as a single loop. It does not show that the blueprint helps on packs unlike the held-out ones. It does
not show anything about a real model when the run used the stub route. It does not cover paraphrased cases, since the
overlap check matches exact content and prompts only. Only each held-out pack's test split is measured.

### Landing

A meta result lands nowhere by itself. Only a held-out pack loop with an `IMPROVED` receipt, from a meta loop whose
verdict is `IMPROVED`, can be proposed. It goes through the ordinary `amc evolve propose` with `--meta-receipt <file>`
(the file comes from `amc evolve export <meta>`), for one agent at a time and once per agent. The meta receipt must be
signed by a pinned evaluator key. Its held-out aggregate and verdict must recompute from the per-pack numbers it lists,
and it must list this receipt with its digest, verdict and numbers. Its frozen candidate must be this persona.
The meta receipt's digest goes into the proposal note, which the review content shows and the approval request
binds, and into the derived preset's description, which the version digest covers. A pack loop of a meta loop is
refused without `--meta-receipt`. Everything else about landing is unchanged, including the production base preset
check, the safety suite approval and version approval. Limit: the deployment workspace holds only this one pack loop's
bundle, so it takes the other packs' numbers from the signed meta receipt under the pinned key.

### Cost and limits

- Cost multiplies with the packs. The propose phase runs a full editor search on every search pack. The measure phase
  runs every pool candidate on TRAIN, safety and select of every search pack. Each held-out pack adds two safety runs
  and two test runs. Expect roughly the cost of one loop per search pack, twice, plus the held-out runs.
- 2 to 8 search packs, 1 to 8 held-out packs, at most 8 given candidates.
- Each held-out pack spends its test cases for good in this evaluation workspace, like any test claim.
- All packs share one safety suite, one baseline persona and one route.
- More than 1000 differing held-out families exceed the existing exact sign test, and the meta verdict is `ABSTAIN`.
- The same-user isolation limit of the single loop applies to every pack loop and to the meta receipt.

