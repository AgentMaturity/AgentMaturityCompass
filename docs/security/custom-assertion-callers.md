# Who runs caller-supplied checks, and where

This page records which AMC code runs a check that someone other than AMC wrote (a suite author, a pack author, or a
script handed to AMC as text), which process it runs in, and what confines it.

## Summary

| Path | What runs | Process | Confinement |
| --- | --- | --- | --- |
| Eval suite `script` and `tests` graders and checks (`amc eval suite run`, `amc eval suite validate`, `amc evolve`) | the suite's `command` argv | a child process started through `SandboxRunner` in a fresh grading folder | writes only to the grading folder, network denied, `~/.ssh`, `~/.aws`, `~/.config/gcloud`, the workspace's `.amc` and the attempt folder unreadable, a process cap. Where no backend can enforce that policy (macOS, Windows, or Linux without Bubblewrap) the grader is refused unless the operator passes `--unsafe-unconfined-graders`; the result then records `confined: false`. |
| `amc pack test` | the pack's entry module and its `execute(context)` | a child process started through `SandboxRunner` in a fresh folder holding a copy of the pack, without any `.amc` folder, `.env`, `.env.*` or `.envrc` file, or AMC credential store | the same policy as the graders. Where it cannot be enforced the command refuses unless the operator passes `--unsafe-unconfined-pack`; the output then says the run was not confined. In both cases the child's environment is the runner's short allow list (`PATH`, `HOME`, and on Linux a fixed locale and temporary folder), never the CLI's. |
| Plugin executable extensions | the extension's declared export | a child process confined by Bubblewrap only | refused on every platform without Bubblewrap; no unconfined option exists. |
| `src/eval/customAssertionEngine.ts` | nothing | none | JavaScript and Python assertion text is refused when it is registered. No suite kind, pack, API route or console action ever supplied text to this module; it was reachable only from its own tests. |

## The custom assertion engine

The engine used to compile JavaScript assertion text with the `Function` constructor inside the calling process, and to
run Python assertion text in a child process that inherited the caller's whole environment, provider keys and AMC's own
secret variables included. Either path would have given the text everything the CLI can reach.

Both paths now refuse. `registerJs` and `registerPython` raise an error that names the supported way to run a check as
code: an eval suite's `script` or `tests` grader. No child process is started and no text is compiled. Because no
assertion can be registered any more, `createSet` refuses every set, and `runSet` on a set built by hand stops at its
first assertion as not registered; only an empty set, the named metrics and the markdown report still give a result.

The suite schema (`src/eval/suiteSchema.ts`) has no field that carries assertion code, and the eval importers read only
assertion results from other tools' files; they never run imported assertions.

## The static guard

`tests/noDynamicFunctionConstructor.test.ts` parses every source file under `src/` and fails on a direct call of the
`Function` identifier (`Function(...)` or `new Function(...)`) outside a short allow list. It reads code tokens, not
comments or detection strings, and it also parses programs embedded as template strings without substitutions. It does
not detect other ways to compile text, such as `eval`, the `vm` module, or reaching the constructor through a property
or another function's `constructor`; review covers those. The allow list holds one file:

- `src/codemode/workerBootstrap.ts`: Code Mode's worker program. `CodeModeRunner` runs it only inside the OS sandbox and
  refuses to run unconfined; the worker itself is a fault boundary, not a security boundary.

Dependencies are not scanned. Ajv, which compiles each suite's JSON Schema, generates code from schema keywords inside
its own package; that is not caller text compiled by AMC.

## What this does not cover

- `--unsafe-unconfined-graders` and `--unsafe-unconfined-pack` run the command or the pack with the operator's full
  file rights and the network. They are command-line options only; no suite, pack or workspace file can turn them on.
- On macOS, AMC's Seatbelt profile confines writes and the network but not reads, so it cannot keep the workspace's
  `.amc` folder unreadable. That is why graders and pack tests refuse there without the option.
