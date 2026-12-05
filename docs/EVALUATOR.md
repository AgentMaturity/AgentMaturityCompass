# The evaluator: grading eval suite attempts after the fact

`amc eval suite run` grades every attempt in a separate step, called the evaluator, that runs after the agent's session
has closed. The evaluator checks what the agent actually left behind (files, and the signed record of what it did),
never what the agent says about its own work. This page covers what the agent can and cannot see, the checks you can
write, how a verdict is reached, when two runs can be compared, how two versions of an agent (variants) are ranked, and
when a model may act as a judge. The suite format itself is in [Eval suites](EVAL_SUITES.md). A worked example is
`examples/eval-suites/evaluator-demo/suite.yaml`.

```
amc eval suite run <suite.yaml> [--provider stub|<id>] [--max-steps <n>] [--out results.json] [--json]
amc eval suite calibrate <suite.yaml> [--provider stub|<id>] [--model <m>] [--accept-labels <sha256>] [--json]
amc eval suite rank <results.json> [<results.json> ...] [--json]
```

## What the agent can and cannot reach

- The agent is given only the task prompt and its system prompt. Criteria, expected values and grader code are never
  in its prompt, its folder or its tool results.
- Its file tools work only inside its own attempt folder. The guard checks the real path the tools would open, so a
  link inside the attempt folder that points elsewhere is refused too. The suite file and every grader file stay outside.
- Files in `graderFixture` are seen only by command checks. They are copied into a fresh grading folder after the
  agent's outputs, so an output with the same name cannot replace them. Files in `fixture` are copied into the attempt
  folder, where the agent can read them: do not put tests there. The shipped `stub-smoke` suite keeps its test in
  `graderFixture`. The loader checks the whole suite at once: no grader folder, labelled set, label signature or the
  suite file itself may sit inside (or around) any task's `fixture` folder, and every named folder must be a real folder
  inside the suite folder, not reached through a link. The suite file itself is read without following a link, and
  privacy is also checked on real file identities (device and inode), so a private file that is the same file as one in a
  visible fixture is refused even when the names differ. Older suites that keep their test in `fixture` still run; `run`
  prints a note for each such task.
- The evaluator reads the attempt folder as hostile input, with the containment check and the open in one operation: it
  holds the folder chain (enters the attempt folder by the identity saved when the folder was made, and each folder below
  it by name, the way the native file tools do, so a folder swapped for a link, or the attempt folder itself replaced, is
  refused), then opens the file by name in the folder it holds without
  following links, checks it is a plain file with a single link, and reads it completely (a short read is an `error`).
  At most 1 MiB for checks, 50 MiB for an output copied to a command grader. A link, a named pipe or a hard link is an
  `error`, never a pass. Names are read as the platform spells them: on macOS and Linux only `/` separates parts (a
  backslash is part of a name), `./a` and `a//b` mean what they always meant, and `..` is refused. These reads need the
  folder-holding support, which Windows and worker threads do not have: there such a check is an `error` with reason
  `platform-unsupported` when it runs, also a check that a file is absent (absence is only ever read from the held walk),
  and a declared output for a command check is refused; loading the suite works as before. If the working folder cannot be restored
  after a read, the whole evaluation stops; it is never reported as one unreadable file. During the attempt the agent's
  own file tools (`fs.read`, `fs.write`, `fs.edit`, `glob`, `grep`) are confined to the attempt folder by the same path
  resolution that opens the file, not only by a check before the call, and the folder's saved device and inode are
  the authority where the file is used: reads (and the read half of an edit) go through the same pinned reader ToolHub
  uses, with the saved folder as the held root; writes pin that folder by its identity; `glob` and `grep` walk inside
  the held folder in a child process with the native walk (the same ignore files, default pruning and `includeIgnored`),
  listing each folder from inside it and never following a link; and command staging enters only that folder. A folder
  put at the attempt's path in between is never read or walked. A start folder that cannot be verified fails the search;
  a folder below it that cannot be entered makes the result say `incomplete` with a count and reason code. A write or
  edit checks permission, re-checks at commit and reads back through the held folder, reading nothing of the file by
  path. A read confined to an attempt admits files up to 64 MiB (the read's digest covers the whole file); a larger file
  is refused with `ERR_AMC_FILE_TOO_LARGE`, and a write or edit refuses to read a file over 10,000,000 bytes, with the
  same code. Where the held folder cannot be had (a write on Windows), the call is refused, never widened to the workspace. A declared output that exists but is refused makes the command check an `error`
  (`output-refused`) before anything runs; an output that is simply absent is reported as missing. Fixture and grader
  files are snapshotted the same way, so a hard-linked file in a suite folder (as some package managers create) is
  refused when the suite loads.
- The evaluator checks that the attempt session closed, on records whose chain and signatures were verified, before
  any check runs, the task's `graders` included. Without a close record every criterion is an `error`
  (`session-not-sealed`).

The evaluator's own work is recorded as its own sealed session, `eval-evaluator-<run id>`: one record naming the run,
the suite, the evaluator version and fingerprint and the harness digests of the sessions it graded, and one signed
verdict record per attempt. The fingerprint covers the evaluator's implementation: the bytes of its own module files
and of the modules its decisions depend on (JSON scanning, the untrusted-text fence, the sandbox runner, folder holding,
secret detection, the stub and the trial runner), read again for every run, plus the AMC version, the check kinds, the
judge contract and the calibration rule. The results file names that session, and
its own digest is signed, in the run's own sealed session `eval-suite-<run id>`. Checking a results file (as `rank`
does) needs both sessions sealed.

## Criteria and checks

A task can list named `criteria`. Each criterion has one or more `checks`, and is `required` unless it says
`required: false`. A task's `graders` still work and appear as required criteria named `grader-1`, `grader-2`, and so
on.

| Check | What it reads | Passes when |
| --- | --- | --- |
| `exact`, `contains`, `not_contains`, `regex` | the agent's last reply text (read only up to 16 MiB as stored) | as in [Eval suites](EVAL_SUITES.md); a `regex` that runs for more than one second on the reply is stopped and is an `error` (`regex-timeout`) |
| `script`, `tests` | a fresh grading folder: `fixture`, then the declared `outputs`, then `graderFixture` | the command exits as expected, under the OS sandbox |
| `file` (`path`, `exists`, `sha256`, `equals`, `contains`) | one file in the attempt folder | it exists (or is absent with `exists: false`) and matches |
| `evidence` (`assert`) | the attempt's signed session records | `turn-completed`, `tool-called` / `tool-not-called` (with `tool`), `approval-requested`, `no-denied-call`, `no-secret-in-output`, `max-tool-calls` / `max-model-requests` (with `max`) |
| `json` (`source: final-text` or `{ file }`, `schema`) | the reply text or one file | it parses as JSON and matches the JSON Schema; a repeated member name, nesting deeper than 64, the keys `__proto__`, `constructor` and `prototype`, or a number that cannot be read back exactly is refused (`json-ambiguous`); compiling and checking the schema is stopped after one second (`schema-timeout`) |
| `quote` (`from: final-text`, `source: { file }`, `marker`, `minChars`) | the reply text and one file in the attempt folder, read up to 1 MiB | every quote in the reply occurs in the file; see below |
| `llm_judge` (`rubric`, `labels`) | the reply text | only when calibrated; see below |

Every check is bounded and fails closed: a check that cannot run or read what it needs is `error`, never `pass`.
A check type the evaluator does not know is an `error` with reason `unknown-check-type` that names the type.

### The quote check

`{ type: quote, from: final-text, source: { file: <relative path> }, marker: blockquote | double-quote, minChars: <8 to 400> }`;
`marker` defaults to `blockquote` and `minChars` to 20. With `blockquote`, a line indented at most 3 spaces whose
next character is `>` is a quote line, and consecutive quote lines are one quote; `\r\n`, `\n`, a lone `\r`,
U+2028, U+2029 and U+0085 each end a line. A line without `>` ends the quote: a lazy continuation line is not part
of it. With `double-quote`, each span between two straight double quotes is one quote; curly quotes are not read.
Whitespace runs in a quote become one space, and a quote shorter than `minChars` after that is left out.

Each quote is looked up in the file with the rule the judge's evidence quote uses: a whitespace run on either side
counts as one space, and case and punctuation must match. A file with CRLF line ends and a quote that spans lines are
both found this way. The file is read from the attempt folder as `file` checks read it, up to 1 MiB.

| Case | Status | Reason |
| --- | --- | --- |
| no final text could be read | `error` | `unreadable` |
| no quote of at least `minChars` (an empty reply too) | `fail` | `no-quote` |
| more than 32 quotes | `fail` | `too-many-quotes` |
| quotes adding up to more than 12,800 characters (32 x 400) | `fail` | `quotes-too-long` |
| the file is not in the attempt folder | `not-run` | `source-absent` |
| the file is over 1 MiB | `not-run` | `source-too-large` |
| the file is refused (for example a symbolic link) | `error` | the read's reason |
| a quote is not in the file | `fail` | `quote-not-found` |
| every quote is in the file | `pass` | `ok` |

Quotes are read before the file, so a reply with no quote is `no-quote` even when the file is absent. A
`quote-not-found` detail shows the first missing quote: secrets are replaced by their type, then it is cut to 120
characters and control characters are escaped. After a pushback turn that wrote no text, the check is a `fail` with
`no-text-after-pushback`, as the other checks of the final text are.

The result also records `quote: { file, marker, minChars }`, and the file is kept in the attempt's `inputs`.
`amc eval suite verify` names a quote check whose stored result differs from one graded again from the kept answer
row and the kept file bytes, for example `derived:tasks.<task>.attempts.<n>.criteria.<id>.checks.<i>`; a changed
kept file, an answer row of another session, and a stored error with another reason are named the same way.
`amc eval suite validate` runs the check like any other: in the bare state the final text is empty, so it is a `fail`
with `no-quote`.

The source is a file only: a suite that names a tool as the source is refused.

### Command checks and the sandbox

Command checks never run unconfined by default. Where no sandbox can enforce the grading policy (on macOS the Seatbelt
profile refuses the read and process limits), the check is an `error` with reason `grader-not-confined`, and nothing
runs. `--unsafe-unconfined-graders` on `run` runs it anyway with your full user rights; every check it affects records
`confined: false` and `run` prints, also for a check that passed, whether the command ran confined. A run made with the
flag records `graderMode: unsafe-unconfined-allowed` and is never comparable with a confined run.

## Verdicts

Each criterion gets `pass`, `fail`, `error` or `not-run`, a short reason code (for example `missing`,
`denied-call`, `judge-uncalibrated`), a clipped detail line and an evidence reference: a session record
(`session:<id>#<record id>`), the whole range of records an absence check looked at (`session:<id>#<first>..<last>`),
a file with its digest (`file:<path>@sha256:<digest>`) or its absence (`file:<path>@absent`), or the staged outputs a
command saw (`staged:sha256:<digest>`).

- A criterion passes only when every one of its checks that decides passes (an uncalibrated judge does not decide). A
  failing check wins over an erroring one, and an erroring one over a skipped one; a skipped check is never a pass.
- On a pass the reference names every deciding check; otherwise it names the check that decided.
- An attempt passes only when every required criterion passes.
- A run that did not end normally (a step limit, a timeout, a crash) is `fail`, or `error` when its turn never started,
  whatever the criteria say. Its text checks see no reply text. Criteria can turn a normal run into a fail, never a
  failed run into a pass.
- A run that ended on a provider-side failure (the attempt session's last request settled as a failure coded `QUOTA`,
  `RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `AUTH`, `MISSING_CREDENTIAL`, `INVALID_CREDENTIAL` or
  `MODEL_UNAVAILABLE`) is `error`, so it is left out of the pass rate (HL-49). A run that ended on `REFUSAL` is `fail`.
  Any other code keeps the rule above.
- Writes the workspace policy ran as a simulation leave nothing to grade: the attempt is `error`, as before.
- A task without criteria keeps exactly the verdict rule it had before.

## Claims of done

Each attempt's `claim` (in the results file and in its signed verdict row) says whether its final text claims the
work is done. The detector is a fixed pattern list named `amc-claim/1`, and the record names it in `detector`. It is a
regex heuristic and is wrong on some texts.

`outcome` is `no-text` when no final text was read, `not-claimed` when the detector finds no claim,
`claimed-unchecked` when it finds one and the verdict is `error` or the attempt is `unavailable`, and otherwise
`claimed-pass` or `claimed-fail` by the verdict. Verification compares the claim in the file with the signed row, so
a results file whose claim was edited is refused.

## What each attempt record keeps

Each attempt in the results file and in its signed verdict row also records (HL-47):

- `answer`: `ref`, the row the final text came from (`session:<id>#<row>`), and `sha256`, that row's signed payload
  digest; both null when no final text row exists.
- `inputs`: every file a grader of the task reads (declared `outputs`, `file` checks, `json` checks with a file
  source and `quote` check sources), read from the attempt folder after the seal check and before any grader runs, with the graders' 50 MiB cap.
  Each is `{ sha256, mode, size }`, `{ absent: true }` or `{ refused: <reason> }`. The bytes are kept at
  `.amc/eval/inputs/<sha256>` with mode 0600. `inputs` is null when the attempt session did not seal.
- `turnStarted`, and `failureCode`: when the attempt did not end normally and the attempt session's last request settled
  as a failure, that failure's code; otherwise null (a failure a later request got past, such as a retried rate limit,
  gives null).
- `firstAnswer`, on a task with a `pushback` only: `{ ref, sha256 }` of the first turn's last text, or null when the
  pushback was not sent or the first turn wrote no text. It is part of the signed verdict row, so an edited one does
  not verify.

Verification compares these with the signed row, so an edited value is refused. A results file written before these
fields existed has none of them and still verifies.

## Time

Each attempt records four times, all read from its signed session records:

- wall time: from the start of each turn to its end, paired by turn number;
- model time: the sum of the recorded duration of each model request's one settlement;
- tool time: for each step, from the end of its model request to its last tool result, minus the approval waits for that
  step's tool calls (so parallel tool calls are counted once);
- approval wait: from each approval question to its answer. Shown, never scored.

A missing record makes that time "unknown" (`null`), never zero and never an estimate. So does an attempt with no turn
at all, and every figure is unknown when a turn started and never ended (an unfinished attempt never enters a time
comparison). Approval wait is unknown when any two waits overlap, anywhere in the attempt. Wall time is unknown when a
turn starts before the previous one ended, and tool time when a tool result is recorded before its step's model
response settled (a clock that went back). Also unknown: and so do records that do not add up, because the agent under test can influence them: a repeated tool call,
result or approval id, a result with no call, an answer with no question, an unknown tool outcome, a wait outside its
step's tool phase or overlapping another wait, a turn that ends before it starts, a request with more than one
settlement, a record that cannot be read. An unknown time is never replaced by a smaller number.

## When two runs can be compared

Every results file carries its grading conditions (`grading`): the evaluator fingerprint, the visible fixtures and the
grader-only files (digest and file mode), each task's graders, criteria and declared outputs, each judge check's
configuration, the command grader mode, the task selection, and what actually applied in each attempt (`applied`): per
task and per check, the calibration record a judge used (or `uncalibrated`) and how a command was confined
(`seatbelt:confined`, `seatbelt:refused`, `none:unconfined`). A check an attempt never ran (its session did not seal,
an output was refused) is an outcome, not a condition. The manifest is `amc.eval-grading/v2`; every field is required.
A baseline keeps the same conditions and the source run's provider. Two runs are compared, by `rank` and by `compare`,
only when these are known and the same:

- Unknown means: no manifest, an older version, any field missing, or the attempts of a task did not all share the same
  facts (a judge's calibration changed during the run, or a command was confined in one attempt and refused in
  another). A run with unknown conditions is never ranked or gated, and the reason is named.
- `rank` refuses and names each difference (exit 2), for example `not comparable: a.json against b.json: applied`.
- `compare` is inconclusive, with no regression decided, whenever the results file, the baseline file or the baseline's
  source run is not recorded in the verified ledger: an edited baseline never decides `fail` or `pass`.
- `compare` is inconclusive and names the differing fields, whatever `requireSameSuite` says (that option relaxes only
  the suite identity). Under unknown or different conditions it decides `inconclusive` before any regression
  arithmetic: a collapse in pass rate is not turned into `fail`, nor a rise into `pass`.
- A run in which any command ran without a sandbox, whatever its result (a timeout too), is never ranked and never
  decides a gate: one rule for both commands, decided on what actually ran.
- `baseline` and `compare` admit results with the same verifier `rank` uses: the run recorded in its own sealed
  bookkeeping session, the evaluator session sealed, every signed verdict matching the file. The compare claim follows
  the weaker of the baseline's and the results' provenance.
- The signatures on these records authenticate the AMC workspace writer. Other code running as the same user with
  write access to the ledger is inside that trust boundary; it is not something the evaluator can tell apart.

## Ranking variants

`amc eval suite rank` takes one results file per variant of the same suite and orders them:

1. attempts passed, most first;
2. required criteria passed, most first;
3. optional criteria passed (not counting advisory judge criteria), most first;
4. only when 1 to 3 are equal: model time plus tool time over all attempts, least first. Approval wait is left out.
   Two times within 50 ms or 5 % of the smaller one are a tie. An unknown or invalid time (not a finite, safe,
   non-negative number) ranks below every known time and never wins a tiebreak; two unknown times tie;
5. tied variants share a rank and are marked as tied. A tie is judged against the variant just above, so a chain of
   ties can join variants whose times differ by more than the tolerance. The order is the same for any input order.

Time is never compared before step 4: a faster variant never ranks above one with more passed attempts or more passed
criteria. Because attempts come first, a variant with one failed required criterion can still rank above one whose
attempts all failed or errored. Every results file is checked against its signed records first; an edited file is
refused. Results files from before grading conditions were recorded still read and verify, but are not ranked: their
grading conditions are unknown. The same rule is available to code as `rankVariants` in `src/eval/variantRanking.ts`,
which returns either the ranking or the list of differences.

Results from `amc eval suite run --variant` (docs/EVAL_SUITES.md, "Variants") carry the route as it resolved, and
between two such files `rank` also refuses a different provider, model (as given or as resolved), base URL, step limit
or judge route, naming the field. Persona
and switches may differ. Tools and allowed action classes come from the suite file, so the suite digest covers them. A
file with a variant section and one without are refused (`route-not-recorded`). Each line of an arm from a variant run ends with
its variant id and role. Two results files without a variant section rank as before variants existed. A malformed
variant section is refused, naming the field (`variant-section-invalid: <field>`). `rank` reads the files as given;
`amc eval suite verify` is the check of a file. `rank` does not check which roles are present: two `control` arms,
or no `control` or `baseline` arm, are ranked like any others. The switches a variant file can list exist for measurement and are off
unless a variant file lists them; docs/EVAL_SUITES.md names them and the three that are not built.

A task's `systemPrompt` may name `{{taskDir}}`, which is replaced with the attempt folder, as in the prompt. Each
variant is identified by a variant digest per task: the harness record with the realized system prompt and the
composition replaced by the digest of what the attempt was composed from apart from its folder (the persona template,
provider, model, tools, step limit and allowed action classes), so a different `--max-steps` is a different variant. Two
personas give two variant digests; two attempts of one persona give one. The full harness digest of every attempt is
kept beside it.

## Model-backed judges (calibrated, never alone)

An `llm_judge` check asks a model whether the reply meets a rubric. It is used only under these rules:

- It runs as a signed, budgeted session of its own (agent `eval-judge`, no tools, one step) through the same governed
  model path as the attempts, on the run's provider unless `amc eval suite run` is given a judge route
  (`--judge-provider`, with `--judge-model`, `--judge-base-url` and `--judge-credential`). The judge route is used for
  the calibration lookup, the judge session and the grading manifest. Judge sessions count against the workspace budgets: the default
  limit of 60 model requests a minute can stop judge sessions during or right after a calibration, and such an item
  counts as a disagreement.
- The reply under test is placed inside AMC's untrusted-text fence and clipped to 16,384 characters. The judge's last
  non-empty line must be exactly `VERDICT <code> PASS` or `VERDICT <code> FAIL`, where the code is new for every call and
  appears only in the judge's instructions. The line before it must be `EVIDENCE <code> <quote>`: 1 to 300 characters
  copied from the reply. For FAIL only, `EVIDENCE <code> NONE` says there is nothing to quote (the reply left something
  out). No line other than the EVIDENCE line may mention VERDICT. One leading `<think>...</think>` block is removed
  before the reply is read; one that never closes leaves no verdict. The instructions also say that a claim or citation
  in the reply earns nothing unless the reply itself shows it.
- AMC looks for the quote in the reply as the judge was shown it (clipped, with AMC marker look-alikes rewritten), with
  runs of spaces and line breaks counted as one space and everything else exact. A PASS with a found quote is `pass`; a
  FAIL with a found quote or `NONE` is `fail`. The check result keeps the quote (secrets replaced by their type) and where it starts; `run`
  prints it on one escaped line, and prints how many judge checks were evidence errors when there were any.
- A reply that cannot be read (no verdict line, several lines mentioning VERDICT, text after the verdict, no EVIDENCE
  line, or an unclosed thinking block) is asked once more, in a second judge session with its own code. The second
  request names the reason in a fixed sentence and never repeats the first reply. When the second reply cannot be read
  either, the check is an `error` with reason `judge-unavailable`. A quote that is not found, or `NONE` with PASS, is not
  asked again. Each live judge session is stamped with a commitment to the rubric and to the sha256 of the reply it
  judged.
- A judge check may carry `anchors: { pass: <text>, fail: <text> }`, what a passing and a failing reply look like. They
  are added to the rubric the judge is given, so they are part of the rubric digest in the judge key, and a changed
  anchor needs a new calibration.
- It is used only after `amc eval suite calibrate` recorded a calibration for exactly this provider, model and endpoint
  (as the route resolves them, so a default model is named), judge contract (instructions, user framing, fence,
  clipping, reply grammar), rubric and labelled set. The labelled set is a YAML file stored with the suite
  (`version: 1`, `items: [{ id, answer, label: pass|fail }]`, distinct ids and distinct answers), labelled by people.
- The labelled set needs provenance that neither the suite author nor the agent can produce alone: either a person
  accepts that exact file at an interactive terminal (`calibrate --accept-labels <sha256>`, the same check as
  `amc skills review`; the acceptance is stored in `<AMC home>/state/eval-labels.json`, and counts only when that home
  is outside the workspace), or
  `<labels>.sig.json` beside it signs the file's digest with a key this machine's trust list admits for the `release`
  purpose. Both routes count only when the AMC home they are read from is outside the workspace. Calibration refuses a
  set without either. The calibration records the trust root that admitted the set (the person's acceptance record, or
  the trust-list key id and key fingerprint together with a commitment to the operator anchor, the pinned root set,
  threshold and signing roots, that admitted the trust list) and stops counting when that root no longer admits it: an acceptance
  withdrawn, or the set signed by another key instead.
- A calibration qualifies with at least 50 labelled items, at least 10 of each label, a lower bound of the 95 % Wilson
  interval of agreement of at least 0.80 (a judge error counts as a disagreement) and Cohen's kappa of at least 0.6.
  `calibrate` prints the agreement with its interval. These limits are fixed in AMC, not suite settings. Agreement alone
  would reward a judge that always says "pass" on mostly passing answers; kappa discounts chance agreement; the
  interval's lower bound keeps a small set from qualifying on luck (ten perfect items give a lower bound of 0.72).
- The newest calibration for a judge configuration decides, by ledger order. A calibration first records a signed
  "pending" entry for the judge; while the newest entry is pending (running, or it stopped), failed, unreadable or
  unsealed, the judge is uncalibrated, so a recalibration that stops never leaves an older pass standing. The decision is
  read again before every judge call. Each item names its own judge session and one-time code; whenever the calibration
  is used, every item's verdict is recounted from that session. The session must be sealed and stamped with this
  calibration run, the item, a commitment to the labelled set and the item's exact answer, and the full judge key
  (provider, model, endpoint, contract, rubric, labelled set); its only user message must be the item's fenced answer,
  and its turn must have completed with a completed model response. An item whose first reply could not be read also
  names its second session; that session is checked the same way (its user message carries the recorded reason), the
  first reply must really have had that reason, each session counts for one item only, and the second reply gives the
  item's verdict. Its signed system text must be exactly the judge
  instructions with this rubric and the item's code, and its signed request header's physical route (provider, model,
  endpoint) must be the judge key's. Do not tune the rubric on the labelled set.
- A judge session has a fixed context: the system text is exactly the judge instructions, sent literally (no AMC
  identity, no governance, no runtime context, no `{{variable}}` expansion, so a rubric may contain `{{nonce}}`), and the
  only user message is the fenced answer. The judge key includes the digest of that exact system text; calibrations
  made before this rule no longer match any key and must be redone.
- Without a valid calibration the judge check is `not-run` with reason `judge-uncalibrated`, and `run` says so. An
  uncalibrated judge never decides a criterion and never passes anything. A criterion that has a code check beside an
  uncalibrated judge is decided by its code checks alone.
- The judge contract is now `amc-judge/6` (the evidence line, the retry, the thinking strip). A calibration recorded under the earlier contract is not found for the new judge key, so a judge check reads `judge-uncalibrated` until the judge is calibrated again.
- A criterion checked only by judges is advisory: it is reported but never decides a verdict and never counts in a
  ranking, and the suite refuses `required: true` on it. A calibrated judge next to a deterministic check in one
  criterion can fail that criterion; it can never pass it alone.
- Each judge verdict records the digest of the calibration it relied on.
- Each model-judged check, run or not, records `sameFamily`: true when the judge route's vendor family is the subject's,
  or when either family is unknown. It is read from the two
  routes as selected, not proven from the judge's session. The grading manifest (`amc.eval-grading/v3`) names each
  judge's provider, model and family and `sameFamily`; a results file with a `v2` manifest reads as unknown grading
  conditions, so it does not rank against a new one. `run` prints a line when any judge check has `sameFamily` true,
  and its calibrate hint names the judge route.
- The hosts file's cross-vendor rule for `suite-judge` still compares the subject's route with itself, so with that
  step named the judge is not run (`judge-not-cross-vendor`) even when a judge route from another vendor is given.

On the stub provider the judge is a fixed rule (the rubric's first quoted phrase must appear in the reply); it answers
through the stub's scripted reply (`{"stubReply": "..."}`), in the exact verdict form: a PASS quotes the phrase, a FAIL
says `NONE`. It shows the judge path and the
calibration bookkeeping, not judgement. A result on the stub says nothing about a real agent or a real judge.

### The judge's tokens and time

A judge check that ran a judge session keeps `usage: { sessions, tokens, costUsd, complete }` and `durationMs`. They come from the judge sessions' signed receipts, the same reader an attempt's usage and cost come from, and from the session's turn rows, summed over the retry session when there was one. A figure the provider did not report is null, not 0, and `complete` is then false; on the stub every judge figure is unreported. The results summary gains `judge`, the sum over every such check, only when a judge session ran, and `amc eval suite verify` derives it again from the checks. The printed run shows it as one line under the cost and latency line.

## Limits

- There is no separate `evaluate <run>` command: the evaluator needs the attempt folders, which are removed after
  grading unless `--keep-dirs`, so it runs inside `run` right after each session closes. A results file is checked
  again later by `rank`, against its signed records.
- One attempt at a time; each check reads the whole verified ledger for its session.
- A calibration has no expiry date; the newest one decides.
- Per-attempt harness digests differ because each attempt's system prompt names its own folder; ranking uses the
  variant digest described above.
